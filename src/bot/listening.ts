import type { TS3VoiceSendResult } from "../ts-protocol/client.js";
import type { Song, PlayFailureCode } from "../music/provider.js";
import { GATEABLE_PROVIDERS } from "../data/config.js";
import { createOpusEncoder, PCM_FRAME_BYTES } from "../audio/encoder.js";

type Outcome = "playing" | "finished" | "skipped" | "stopped" | "failed";
type RecapEntry = Pick<Song, "id" | "name" | "artist" | "platform"> & {
  startedAt: number;
  playedMs: number;
  outcome: Outcome;
};
type SourceStatus = "unchecked" | "resolving" | "ready" | "disabled" | PlayFailureCode;

// A bounded, private in-memory record for one room. Never retain transport URLs,
// credentials, account names or queue metadata in reports.
export class ListeningSession {
  private entries: RecapEntry[] = [];
  private pending?: Song;
  private active?: RecapEntry;
  private ended = false;
  private source: { platform: string; status: SourceStatus } = { platform: "", status: "unchecked" };
  private frames = new Map<number, { decoded: number; accepted: number; padding: number; retrying: number; failed: number; unavailable: number }>();
  private decodeFailed = false;
  private toneActive = false;
  private generation = 0;

  sourceResult(platform: string, status: SourceStatus) {
    if (status === "resolving") this.generation++;
    const known = [...GATEABLE_PROVIDERS, "local", "spotify"].includes(platform);
    this.source = { platform: known ? platform : "", status };
  }

  endLookup() {
    if (this.source.status === "resolving") this.source = { platform: "", status: "unchecked" };
  }

  start(song: Song) {
    this.finish("skipped");
    this.sourceResult(song.platform, "ready");
    this.pending = song;
    this.frames.clear();
    this.decodeFailed = false;
    this.generation++;
  }

  frame(result: TS3VoiceSendResult, ms = 0) {
    const second = Math.floor(Date.now() / 1000);
    let counts = this.frames.get(second);
    if (!counts) {
      for (const k of this.frames.keys()) if (k <= second - 10 || k > second) this.frames.delete(k);
      counts = { decoded: 0, accepted: 0, padding: 0, retrying: 0, failed: 0, unavailable: 0 };
      this.frames.set(second, counts);
    }
    if (ms > 0) counts.decoded++;
    else counts.padding++;
    if (result !== "accepted") { counts[result]++; return; }
    if (!(ms > 0)) return;
    counts.accepted++;
    if (this.pending) {
      const { id, name, artist, platform } = this.pending;
      this.pending = undefined;
      if (this.ended) this.clearRecap();
      this.ended = false;
      this.active = { id, name, artist, platform, startedAt: Date.now(), playedMs: 0, outcome: "playing" };
      this.entries.push(this.active);
      if (this.entries.length > 200) this.entries.shift();
    }
    if (this.active) this.active.playedMs += ms;
  }

  finish(outcome: Exclude<Outcome, "playing">) {
    if (outcome === "failed") this.decodeFailed = true;
    if (this.active) this.active.outcome = outcome;
    this.pending = this.active = undefined;
    if (outcome === "stopped") {
      this.endLookup();
      this.ended = true;
      this.generation++;
    }
  }

  clearRecap() {
    this.entries = [];
    this.active = this.pending = undefined;
  }

  recap() {
    return this.entries.map(entry => ({ ...entry }));
  }

  snapshot() {
    const second = Math.floor(Date.now() / 1000);
    const totals = { decoded: 0, accepted: 0, padding: 0, retrying: 0, failed: 0, unavailable: 0 };
    for (const [ts, step] of this.frames) {
      if (ts <= second - 10 || ts > second) continue;
      for (const key of Object.keys(totals) as Array<keyof typeof totals>) totals[key] += step[key];
    }
    return { source: this.source, decodeFailed: this.decodeFailed, last10s: totals, toneActive: this.toneActive };
  }

  // Separate encoder keeps the player, queue, playback counters and scrobbles untouched.
  async testTone(idle: () => boolean, send: (frame: Buffer) => TS3VoiceSendResult) {
    if (this.toneActive || this.source.status === "resolving" || !idle()) return "busy";
    this.toneActive = true;
    const generation = this.generation;
    try {
      const encoder = createOpusEncoder();
      const pcm = Buffer.alloc(PCM_FRAME_BYTES);
      for (let i = 0; i < 150; i++) {
        if (generation !== this.generation || !idle()) return "interrupted";
        // Stereo 440 Hz at about -30 dBFS, faded at both ends.
        for (let j = 0; j < pcm.length / 4; j++) {
          const sample = i * 960 + j;
          const fade = Math.min(1, sample / 2400, (144000 - sample) / 2400);
          const level = Math.round(1000 * fade * Math.sin(sample * 2 * Math.PI * 440 / 48000));
          pcm.writeInt16LE(level, j * 4);
          pcm.writeInt16LE(level, j * 4 + 2);
        }
        if (send(encoder.encode(pcm)) !== "accepted") return "failed";
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return "sent";
    } catch {
      return "failed";
    } finally {
      this.toneActive = false;
    }
  }
}
