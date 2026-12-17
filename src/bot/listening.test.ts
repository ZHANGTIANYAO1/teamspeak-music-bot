import { it, expect, vi, afterEach } from "vitest";
import { ListeningSession } from "./listening.js";
import { BotInstance } from "./instance.js";
import { createOpusEncoder } from "../audio/encoder.js";

const song = { name: "Echo", id: "1", album: "", platform: "qq" as const, artist: "Sol", duration: 1, coverUrl: "" };
afterEach(() => { vi.useRealTimers(); });

it("stops a tone on channel change and never sends during lookup", async () => {
  vi.useFakeTimers();
  const listening = new ListeningSession();
  let channel = 12n;
  const sendVoiceData = vi.fn(() => "accepted");
  const bot = Object.assign(Object.create(BotInstance.prototype), {
    connected: true, listening, player: { getState: () => "idle" },
    tsClient: { getChannelId: () => channel, sendVoiceData },
  }) as BotInstance;
  const test = bot.testTone();
  channel = 44n;
  await vi.runAllTimersAsync();
  expect(await test).toBe("interrupted");
  expect(sendVoiceData).toHaveBeenCalledTimes(1);
  listening.sourceResult("qq", "resolving");
  expect(await bot.testTone()).toBe("busy");
  listening.finish("stopped");
  expect(listening.snapshot().source.status).toBe("unchecked");
  const next = bot.testTone();
  listening.sourceResult("qq", "resolving");
  await vi.runAllTimersAsync();
  expect(await next).toBe("interrupted");
  expect(sendVoiceData).toHaveBeenCalledTimes(2);
});

it("records only actual accepted music, preserving repeats, outcomes and elapsed time", () => {
  const s = new ListeningSession();
  s.start(song);
  s.frame("accepted");
  s.frame("retrying", 20);
  expect(s.recap()).toEqual([]);
  s.frame("accepted", 20);
  s.frame("accepted", 20);
  s.finish("finished");
  s.start(song);
  s.frame("accepted", 20);
  s.start(song);
  s.frame("accepted", 20);
  s.finish("stopped");
  expect(s.recap().map(e => [e.outcome, e.playedMs])).toEqual([["finished",40],["skipped",20],["stopped",20]]);
  s.start(song);
  s.frame("accepted",20);
  expect(s.recap()).toHaveLength(1);
  s.clearRecap();
  expect(s.recap()).toHaveLength(0);
});

it("keeps a rolling 10 second window without disclosing untrusted platform strings", () => {
  vi.useFakeTimers();
  const s = new ListeningSession();
  s.sourceResult("private-token", "unknown");
  s.frame("failed",20);
  s.frame("unavailable");
  expect(s.snapshot().source.platform).toBe("");
  expect(s.snapshot().last10s).toMatchObject({ decoded: 1, padding: 1, failed: 1, unavailable: 1 });
  vi.advanceTimersByTime(10000);
  expect(s.snapshot().last10s.failed).toBe(0);
});

it("sends 150 real Opus packets once, rejects overlap and cancels on music start", async () => {
  vi.useFakeTimers();
  const s = new ListeningSession();
  const decoder = createOpusEncoder();
  const send = vi.fn((_frame: Buffer) => "accepted" as const);
  expect(await s.testTone(() => false, send)).toBe("busy");
  const playing = s.testTone(() => true, send);
  expect(await s.testTone(() => true, send)).toBe("busy");
  await vi.runAllTimersAsync();
  expect(await playing).toBe("sent");
  expect(send).toHaveBeenCalledTimes(150);
  expect(decoder.decode(send.mock.calls[30][0]).some(v => v !== 0)).toBe(true);
  expect(s.recap()).toEqual([]);
  expect(s.snapshot().last10s.decoded).toBe(0);
  const interrupted = s.testTone(() => true, send);
  s.start(song);
  await vi.runAllTimersAsync();
  expect(await interrupted).toBe("interrupted");
  expect(send).toHaveBeenCalledTimes(151);
  expect(await s.testTone(() => true, () => "failed")).toBe("failed");
});
