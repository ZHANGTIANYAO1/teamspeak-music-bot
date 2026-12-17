import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { BotInstance } from "./instance.js";
import { AudioPlayer } from "../audio/player.js";
import { PlayQueue } from "../audio/queue.js";
import type { Platform, SongUrlRequestOptions } from "../music/provider.js";
import { BiliBiliProvider } from "../music/bilibili.js";
import { ManagedVoiceClientRegistry } from "./managed-voice-clients.js";
import { SHARED_QUEUE_OWNER } from "../data/database.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function flush() {
  await new Promise<void>(resolve => setImmediate(resolve));
}

function makeBot() {
  const queue = new PlayQueue();
  queue.add({ id: "BV1example", name: "Long", artist: "A", album: "", coverUrl: "", platform: "bilibili", duration: 10_000, url: "old" });
  queue.playAt(0);
  const player = new EventEmitter() as any;
  player.state = "idle";
  player.sessionId = 1;
  player.elapsed = 1000;
  player.getState = AudioPlayer.prototype.getState;
  player.getPlaybackSessionId = AudioPlayer.prototype.getPlaybackSessionId;
  player.getElapsed = () => player.elapsed;
  player.getVolume = () => 50;
  player.pause = AudioPlayer.prototype.pause;
  player.resume = AudioPlayer.prototype.resume;
  // The real pause()/resume() drive the de-click transport ramp
  // (a0f0b49..6f165b5). A stub player must expose it too, or the prototype
  // methods throw "setTransportRamp is not a function".
  player.setTransportRamp = vi.fn();
  player.play = vi.fn((_url: string, position: number) => { player.sessionId++; player.elapsed = position; player.state = "playing"; });
  player.stop = vi.fn(() => { player.sessionId++; player.state = "idle"; });
  const provider = { getSongUrl: vi.fn(async (): Promise<{ url: string } | null> => ({ url: "fresh" })) };
  const tsClient = new EventEmitter() as any;
  tsClient.getClientsInChannel = vi.fn(async () => [{ id: 1 }, { id: 2 }]);
  tsClient.getClientId = () => 1;
  tsClient.getChannelId = () => 3n;
  tsClient.sendVoiceData = vi.fn();
  tsClient.connect = vi.fn(async () => { tsClient.emit("connected"); });
  tsClient.disconnect = vi.fn(() => { tsClient.emit("disconnected"); });
  tsClient.getResolvedVoiceEndpoint = () => null;
  const spotifyController = new EventEmitter() as any;
  spotifyController.stop = vi.fn();
  const bot = Object.assign(Object.create(BotInstance.prototype), {
    id: "bot", name: "Bot", queue, player, tsClient, provider, spotifyController,
    connected: true, disconnectEmitted: false, effectiveDuration: 10_000,
    streamRecovery: null, lifecycleGeneration: 0, occupancyRequest: 0,
    config: { autoPauseOnEmpty: true, idleTimeoutMinutes: 1 }, autoPaused: false,
    idleTimer: null, snapshotTimer: null, currentSourceIsSpotify: false,
    localProvider: {}, voiceDucking: { reset: vi.fn(), removeSpeaker: vi.fn() },
    managedVoiceClients: new ManagedVoiceClientRegistry(),
    configuredVoiceServerScope: { host: "localhost", voicePort: 9987 },
    profileManager: { onConnect: vi.fn(), onChannelMoved: vi.fn(async () => {}) },
    unregisterManagedVoiceClient: vi.fn(), registerManagedVoiceClient: vi.fn(),
    restoreQueueFromSnapshot: vi.fn(async () => {}), _startJellyfinReportPoller: vi.fn(),
    logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
    emit: vi.fn(), getProviderFor: () => provider,
    playNext: vi.fn(async () => { const next = queue.next(); if (!next) queue.clear(); return !!next; }),
  }) as any;
  bot.setupPlayerEvents();
  bot.setupTsEvents();
  return bot;
}

function cancel(bot: any, action: string) {
  if (action === "disconnect") bot.disconnect();
  else if (action === "stop") { bot.queue.clear(); bot.player.stop(); }
  else if (action === "skip") { if (!bot.queue.next()) bot.queue.clear(); bot.player.stop(); }
  else if (action === "replace") {
    bot.queue.clear();
    bot.queue.add({ id: "other", name: "Other", artist: "A", album: "", coverUrl: "", platform: "bilibili", duration: 10_000 });
    bot.queue.playAt(0);
    bot.player.play("replacement", 0);
  } else { bot.player.sessionId++; bot.player.state = "idle"; }
}

function makeMusicBot(platform: Platform = "netease") {
  const bot = makeBot();
  bot.queue.clear();
  bot.queue.add({
    id: "music", name: "Music", artist: "A", album: "", coverUrl: "",
    platform, duration: 240, url: "https://cdn.test/old.wav",
  });
  bot.queue.playAt(0);
  bot.player.elapsed = 60.28;
  bot.effectiveDuration = 240;
  bot.provider.getSongUrl.mockResolvedValue({ url: "https://cdn.test/new.wav" });
  return bot;
}

function makeSubsonicBot(duration = 240) {
  const bot = makeMusicBot("subsonic");
  const song = bot.queue.current();
  song.duration = duration;
  delete song.url;
  bot.config.enabledProviders = ["subsonic"];
  bot.profileManager.onSongChange = vi.fn(async () => {});
  bot.voteSkipUsers = new Set();
  bot.database = { addPlayHistory: vi.fn() };
  const report = vi.fn<(submission: boolean) => Promise<void>>().mockResolvedValue(undefined);
  bot.subsonicProvider = { createScrobble: vi.fn(() => report) };
  bot.tsClient.sendVoiceData.mockReturnValue("accepted");
  const frame = Buffer.from("opus");
  return {
    bot, song, report, frame,
    async start() {
      const playback = bot.resolveAndPlay(song);
      await vi.advanceTimersByTimeAsync(120);
      expect(await playback).toBe(true);
    },
    sendFrames(count: number) {
      for (let i = 0; i < count; i++) bot.player.emit("frame", frame, 20);
    },
  };
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe("shared saved queue autoplay", () => {
  function fixture() {
    const bot = makeMusicBot();
    bot.config.savedQueuesEnabled = true;
    bot.config.enabledProviders = ["netease", "qq"];
    bot.roomSettings = { fairQueue: false, autoplayQueueId: 2, loudnessNormalization: false };
    bot.voteSkipUsers = new Set();
    bot.sweepLocalAudio = vi.fn();
    bot.player.resetFailures = vi.fn();
    bot.profileManager.onSongChange = vi.fn(async () => {});
    bot.voiceServerScope = { host: "localhost", voicePort: 9987 };
    bot.tsClient.getClientsInChannel.mockResolvedValue([{ id: 1, type: 0 }, { id: 2, type: 0 }]);
    const { url: _, ...song } = bot.queue.current();
    const station = {
      ownerId: SHARED_QUEUE_OWNER, updatedAt: "now",
      songs: [{ ...song, id: "first" }, { ...song, id: "second" }],
    };
    bot.database = { addPlayHistory: vi.fn(), getSavedQueue: vi.fn(() => station) };
    bot.playNext = BotInstance.prototype.playNext.bind(bot);
    function ended(reason?: "clean-eof", elapsed = 240) {
      bot.player.elapsed = elapsed;
      bot.player.state = "idle";
      bot.player.emit("trackEnd", reason);
    }
    return { bot, song, station, ended };
  }

  it("only fills after natural completion, in order and with a bounded queue", async () => {
    const { bot, ended } = fixture();
    ended("clean-eof");
    await flush();
    expect(bot.queue.current()?.id).toBe("first");
    expect(bot.database.getSavedQueue).toHaveBeenLastCalledWith(2);
    ended("clean-eof");
    await flush();
    expect(bot.queue.current()?.id).toBe("second");
    ended("clean-eof");
    await flush();
    expect(bot.queue.current()?.id).toBe("first");
    expect(bot.queue.size()).toBe(2);
  });

  it("plays a queued manual request before using the fallback", async () => {
    const { bot, song, ended } = fixture();
    bot.queue.add({ ...song, id: "manual" });
    ended("clean-eof");
    await flush();
    expect(bot.queue.current()?.id).toBe("manual");
    expect(bot.database.getSavedQueue).not.toHaveBeenCalled();
    ended("clean-eof");
    await flush();
    expect(bot.queue.current()?.id).toBe("first");
  });

  it("does not count ServerQuery clients or other managed bots as listeners", async () => {
    const { bot, ended } = fixture();
    bot.managedVoiceClients.register(bot.voiceServerScope, 2, Symbol());
    bot.managedVoiceClients.register({ host: "other-endpoint", voicePort: 9987 }, 4, Symbol(), "managed-uid");
    bot.tsClient.getClientsInChannel.mockResolvedValue([
      { id: 1, type: 0 }, { id: 2, type: 0 }, { id: 3, type: 1 }, { id: 4, type: 0, uid: "managed-uid" },
    ]);
    ended("clean-eof");
    await flush();
    expect(bot.provider.getSongUrl).not.toHaveBeenCalled();
    expect(bot.player.play).not.toHaveBeenCalled();
  });

  it.each(["skip", "unclean", "early", "empty", "unknown-occupancy", "disabled", "private"])(
    "does not start fallback for %s", async scenario => {
      const { bot, station, ended } = fixture();
      if (scenario === "empty" || scenario === "unknown-occupancy") {
        bot.tsClient.getClientsInChannel.mockResolvedValue(scenario === "empty" ? [{ id: 1 }] : []);
      }
      if (scenario === "disabled") bot.roomSettings.autoplayQueueId = null;
      if (scenario === "private") station.ownerId = "private-owner";
      if (scenario === "early") bot.resumeInterruptedStream = vi.fn(async () => false);
      if (scenario === "skip") await bot.playNext();
      else ended(scenario === "unclean" ? undefined : "clean-eof", scenario === "early" ? 60 : 240);
      await flush();
      expect(bot.player.play).not.toHaveBeenCalled();
      expect(bot.queue.current()?.id).toBe("music");
    },
  );

  it("bounds consecutive automatic failures and skips disabled sources", async () => {
    const { bot, station, song, ended } = fixture();
    station.songs = [
      { ...song, platform: "youtube", id: "disabled" },
      ...Array.from({ length: 8 }, (_, index) => ({ ...song, id: String(index) })),
    ];
    bot.provider.getSongUrl.mockResolvedValue(null);
    ended("clean-eof");
    await flush();
    expect(bot.provider.getSongUrl.mock.calls.map(([id]: [string]) => id)).toEqual(["0", "1", "2", "3"]);
    expect(bot.player.play).not.toHaveBeenCalled();
  });

  it("starts the next shared track when the first is from a disabled source", async () => {
    const { bot, station, ended } = fixture();
    station.songs[0].platform = "youtube";
    ended("clean-eof");
    await flush();
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(1);
    expect(bot.queue.current()?.id).toBe("second");
    expect(bot.player.getState()).toBe("playing");
  });

  it.each(["manual", "pause", "stop", "empty", "disconnect", "settings", "source"])(
    "cancels a pending fallback lookup on %s", async action => {
      const { bot, song, ended } = fixture();
      const lookup = deferred<{ url: string }>();
      bot.provider.getSongUrl.mockReturnValueOnce(lookup.promise);
      ended("clean-eof");
      await flush();
      expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(1);

      if (action === "manual") {
        const manual = { ...song, id: "manual" };
        bot.queue.add(manual);
        bot.queue.playAt(1);
        await bot.resolveAndPlay(manual);
      } else if (action === "pause") bot.cmdPause();
      else if (action === "stop") {
        bot.player.stopWithFade = bot.player.stop;
        bot.cmdStop();
      } else if (action === "empty") bot.handleOccupancy(0);
      else if (action === "disconnect") bot.connected = false;
      else if (action === "settings") {
        bot.roomSettings.autoplayQueueId = 8;
        bot.applyQueuePolicy();
      } else {
        bot.config.enabledProviders = [];
        bot.applyQueuePolicy();
      }
      lookup.resolve({ url: "https://cdn.test/autoplay.mp3" });
      await flush();
      expect(bot.player.play.mock.calls.some(([url]: [string]) => url.includes("autoplay"))).toBe(false);
      expect(bot.queue.list().map((track: { id: string }) => track.id)).not.toContain("first");
      if (action === "manual") expect(bot.queue.current()?.id).toBe("manual");
    },
  );

  it.each(["listener leaves", "listener moves", "bot moves", "bot disconnects", "another listener stays"])(
    "validates the live audience during an automatic lookup when %s", async action => {
      const { bot, ended } = fixture();
      const url = deferred<{ url: string }>();
      bot.provider.getSongUrl.mockReturnValueOnce(url.promise);
      const roster = [{ id: 1, type: 0 }, { id: 2, type: 0 }];
      if (action === "another listener stays") roster.push({ id: 3, type: 0 });
      bot.tsClient.getClientsInChannel.mockResolvedValue(roster);
      ended("clean-eof");
      await flush();
      expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(1);

      if (action === "bot moves") bot.tsClient.emit("clientMoved", { id: 1, targetChannelID: 4n });
      else if (action === "listener moves") bot.tsClient.emit("clientMoved", { id: 2, fromChannelID: 3n, targetChannelID: 4n });
      else if (action === "bot disconnects") bot.tsClient.emit("disconnected");
      else bot.tsClient.emit("clientLeave", { id: 2, fromChannelID: 3n });
      url.resolve({ url: "https://cdn.test/autoplay.mp3" });
      await flush();
      expect(bot.player.play).toHaveBeenCalledTimes(action === "another listener stays" ? 1 : 0);
    },
  );

  it("discards a stale initial roster when the listener leaves before it returns", async () => {
    const { bot, ended } = fixture();
    const audience = deferred<{ id: number; type: number }[]>();
    bot.tsClient.getClientsInChannel.mockReturnValueOnce(audience.promise);
    ended("clean-eof");
    await flush();
    bot.tsClient.emit("clientLeave", { id: 2, fromChannelID: 3n });
    audience.resolve([{ id: 1, type: 0 }, { id: 2, type: 0 }]);
    await flush();
    expect(bot.provider.getSongUrl).not.toHaveBeenCalled();
  });

  it.each([null, 2])("does not resume a saved automatic track with playlist setting %s", async autoplayQueueId => {
    const { bot, song } = fixture();
    bot.roomSettings.autoplayQueueId = autoplayQueueId;
    bot.queue.playAutoplay({ ...song, id: "auto" });
    bot.queue.add({ ...song, id: "manual-next" });
    const snapshot = bot.queue.snapshot();
    bot.queue.clear();
    bot.tsClient.getClientsInChannel.mockResolvedValue([{ id: 1, type: 0 }]);
    bot.database.getQueueState = vi.fn(() => ({ ...snapshot, isFmMode: false }));
    await BotInstance.prototype["restoreQueueFromSnapshot"].call(bot);
    expect(bot.provider.getSongUrl).not.toHaveBeenCalled();
    expect(bot.queue.list().map((track: { id: string }) => track.id)).toEqual(["music", "manual-next"]);
    expect(bot.queue.next()?.id).toBe("manual-next");
  });
});

describe("finite music CDN recovery", () => {
  it("does not expose -u or allow a stale search or saved entry until explicitly enabled", async () => {
    const { bot, song } = makeSubsonicBot();
    bot.subsonicProvider.getSongUrl = bot.provider.getSongUrl;
    bot.getProviderFor = BotInstance.prototype.getProviderFor;
    bot.config.commandPrefix = "!";
    bot.config.spotify = { enabled: false };
    bot.config.enabledProviders = ["netease"];
    expect(bot.cmdHelp()).not.toContain("-u=subsonic");
    expect(() => bot.getProvider(new Set(["u"]))).toThrow(/未启用/);
    expect(await bot.resolveAndPlay(song)).toBe(false);
    expect(bot.subsonicProvider.getSongUrl).not.toHaveBeenCalled();
    bot.config.enabledProviders.push("subsonic");
    expect(bot.getProvider(new Set(["u"]))).toBe(bot.subsonicProvider);
    expect(bot.cmdHelp()).toContain("-u=subsonic");
    bot.lastSearchResults = [song];
    bot.invalidateSubsonicPlayback();
    expect(bot.lastSearchResults).toEqual([]);
  });

  it("stops a disabled Subsonic stream without dropping the queue or reporting more plays", async () => {
    const { bot, song, start, sendFrames, report } = makeSubsonicBot();
    await start();
    bot.config.enabledProviders = [];
    bot.invalidateSubsonicPlayback();
    expect(bot.player.getState()).toBe("idle");
    expect(bot.queue.current()).toBe(song);
    expect(bot.currentStream).toBeUndefined();
    sendFrames(1);
    expect(report).not.toHaveBeenCalled();
    expect(await bot.resumeInterruptedStream()).toBe(false);
  });

  it("discards a pending stream URL when the operator disables or replaces the library", async () => {
    const { bot, song } = makeSubsonicBot();
    const result = deferred<{ url: string }>();
    bot.provider.getSongUrl.mockReturnValue(result.promise);
    const pending = bot.resolveAndPlay(song);
    bot.invalidateSubsonicPlayback();
    result.resolve({ url: "https://music.example/old" });
    await vi.advanceTimersByTimeAsync(120);
    expect(await pending).toBe(false);
    expect(bot.player.play).not.toHaveBeenCalled();
  });

  it("keeps Subsonic credentials outside queue state and renews the selected quality", async () => {
    const { bot, song, report, frame, start, sendFrames } = makeSubsonicBot();
    const httpHeaders = { userAgent: "tsmusicbot/1.0", accept: "application/json, */*" };
    bot.provider.getSongUrl.mockResolvedValueOnce({ url: "https://server.test/rest/stream.view?t=first&s=salt", httpHeaders, quality: "higher" });
    await start();
    expect(bot.player.play).toHaveBeenLastCalledWith("https://server.test/rest/stream.view?t=first&s=salt", 0, 240, httpHeaders);
    expect(song.url).toBeUndefined();
    expect(report).not.toHaveBeenCalled();
    bot.tsClient.sendVoiceData.mockReturnValueOnce("accepted").mockReturnValueOnce("retrying");
    bot.player.emit("frame", frame);
    sendFrames(1);
    expect(report).not.toHaveBeenCalled();
    sendFrames(3_000);
    expect(report.mock.calls).toEqual([[false]]);

    bot.provider.getSongUrl.mockResolvedValueOnce({ url: "https://server.test/rest/stream.view?t=second&s=next", httpHeaders });
    bot.player.state = "idle";
    bot.player.elapsed = 60.28;
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.provider.getSongUrl).toHaveBeenLastCalledWith(song.id, "higher", { refresh: true });
    expect(bot.player.play).toHaveBeenLastCalledWith("https://server.test/rest/stream.view?t=second&s=next", 60.28, 240, httpHeaders);
    expect(bot.queue.current().url).toBeUndefined();
    // A seek changes the playhead, while the report counts only delivered audio.
    bot.player.elapsed = 190;
    sendFrames(2_999);
    await flush();
    expect(report.mock.calls).toEqual([[false]]);
    sendFrames(1);
    await flush();
    sendFrames(5);
    expect(bot.subsonicProvider.createScrobble).toHaveBeenCalledExactlyOnceWith(song.id);
    expect(report.mock.calls).toEqual([[false], [true]]);
  });

  it.each([45, 0])("uses the 30-second floor for a duration of %s seconds", async (duration) => {
    const { bot, report, start, sendFrames } = makeSubsonicBot(duration);
    await start();
    sendFrames(1_499);
    bot.player.state = "paused";
    sendFrames(3);
    await flush();
    expect(report.mock.calls).toEqual([[false]]);
    bot.player.state = "playing";
    sendFrames(1);
    await flush();
    expect(report.mock.calls).toEqual([[false], [true]]);
  });

  it("counts a 20-minute Subsonic track after four minutes of listening", async () => {
    const { report, start, sendFrames } = makeSubsonicBot(20 * 60);
    await start();
    sendFrames(11_999);
    await flush();
    expect(report.mock.calls).toEqual([[false]]);

    sendFrames(1);
    await flush();
    sendFrames(5);
    expect(report.mock.calls).toEqual([[false], [true]]);
  });

  it("starts a new report and listening clock when a track is replayed after an early skip", async () => {
    const { report, start, sendFrames } = makeSubsonicBot(45);
    await start();
    sendFrames(100);
    await start();
    sendFrames(1_499);
    await flush();
    expect(report.mock.calls).toEqual([[false], [false]]);
    sendFrames(1);
    await flush();
    expect(report.mock.calls).toEqual([[false], [false], [true]]);
  });

  it.each([
    [100, "clean-eof", false],
    [980, undefined, false],
    [980, "clean-eof", true],
  ] as const)("counts a short track only after near-complete listening and a clean EOF (%s frames, %s)", async (frames, reason, counted) => {
    const { bot, report, start, sendFrames } = makeSubsonicBot(20);
    await start();
    sendFrames(frames);
    bot.player.elapsed = 20;
    bot.player.state = "idle";
    bot.player.emit("trackEnd", reason);
    await flush();
    expect(report.mock.calls).toEqual(counted ? [[false], [true]] : [[false]]);
  });

  it.each(["netease", "qq", "kugou"] as const)("resumes %s at the real playback position", async platform => {
    const bot = makeMusicBot(platform);
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.player.play).toHaveBeenCalledWith("https://cdn.test/new.wav", 60.28, 240);
    expect(bot.playNext).not.toHaveBeenCalled();
  });

  it.each([
    ["netease", "higher"],
    ["qq", "320"],
  ] as const)("renews %s with its successful %s quality only for that song", async (platform, fallback) => {
    const bot = makeMusicBot(platform);
    const song = bot.queue.current();
    bot.voteSkipUsers = new Set();
    bot.database = { addPlayHistory: vi.fn() };
    bot.provider.getFallbackQualities = () => [fallback];
    bot.provider.getSongUrl.mockImplementation(async (id: string, quality?: string, options?: SongUrlRequestOptions) => {
      if (id === song.id && quality !== fallback) return null;
      return { url: options?.refresh ? "https://cdn.test/renewed.wav" : "https://cdn.test/initial.wav" };
    });

    const initial = bot.resolveAndPlay(song);
    await vi.advanceTimersByTimeAsync(120);
    await expect(initial).resolves.toBe(true);

    bot.player.state = "idle";
    bot.player.elapsed = 60.28;
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.provider.getSongUrl).toHaveBeenLastCalledWith(song.id, fallback, { refresh: true });
    expect(bot.player.play).toHaveBeenLastCalledWith("https://cdn.test/renewed.wav", 60.28, 240);
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(3);

    bot.player.state = "idle";
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.provider.getSongUrl).toHaveBeenLastCalledWith(song.id, fallback, { refresh: true });
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(4);

    // A different queue entry may carry a cached URL, but it has no prior
    // quality evidence even when the URL happens to match.
    const next = { ...song, id: "another" };
    bot.queue.add(next);
    bot.queue.playAt(1);
    bot.player.state = "idle";
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.provider.getSongUrl).toHaveBeenLastCalledWith(next.id, undefined, { refresh: true });
  });

  it.each(["preview", "zero progress", "infinite duration", "local URL"])("does not recover %s streams", async condition => {
    const bot = makeMusicBot();
    if (condition === "preview") {
      const song = bot.queue.current();
      bot.currentStream = { song, url: song.url, isTrial: true };
    }
    if (condition === "zero progress") bot.player.elapsed = 0;
    if (condition === "infinite duration") bot.effectiveDuration = Infinity;
    if (condition === "local URL") bot.queue.current().url = "file:///example.wav";
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.provider.getSongUrl).not.toHaveBeenCalled();
    expect(bot.playNext).toHaveBeenCalledTimes(1);
  });

  it("does not resume a full track into a preview URL", async () => {
    const bot = makeMusicBot("qq");
    bot.provider.getSongUrl.mockResolvedValue({ url: "https://cdn.test/preview.wav", trialDuration: 30 });
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(1);
    expect(bot.player.play).not.toHaveBeenCalled();
    expect(bot.playNext).toHaveBeenCalledTimes(1);
  });

  it("advances after exhausting the resume budget at the same position", async () => {
    const bot = makeMusicBot("qq");
    for (let i = 0; i < 4; i++) {
      bot.player.state = "idle";
      bot.player.emit("trackEnd");
      await flush();
    }
    expect(bot.player.play).toHaveBeenCalledTimes(3);
    expect(bot.playNext).toHaveBeenCalledTimes(1);
  });

  it.each(["stop", "disconnect"])("does not use a fresh URL after %s", async action => {
    const bot = makeMusicBot("kugou");
    const lookup = deferred<{ url: string }>();
    bot.provider.getSongUrl.mockReturnValueOnce(lookup.promise);
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(1);
    cancel(bot, action);
    lookup.resolve({ url: "https://cdn.test/stale.wav" });
    await flush();
    expect(bot.player.play).not.toHaveBeenCalled();
    expect(bot.playNext).not.toHaveBeenCalled();
  });
});

describe("Bilibili recovery retries transient URL failures", () => {
  it("rotates to untried CDN hosts after a long stream ends repeatedly at the same point", async () => {
    const bot = makeBot();
    const song = bot.queue.current();
    song.url = "https://upos-primary.bilivideo.com/audio.m4s?deadline=1";
    bot.player.elapsed = 2220;
    bot.effectiveDuration = 4020;
    song.duration = 4020;
    const primary = "https://upos-primary.bilivideo.com/audio.m4s?deadline=2";
    const backup = "https://upos-backup.bilivideo.com/audio.m4s?deadline=2";
    const edge = "https://fixture.szbdyd.com/audio.m4s?deadline=2";
    const provider = new BiliBiliProvider() as any;
    provider.cidCache.set(song.id, 42);
    provider.api = {
      get: vi.fn(async () => ({
        data: { data: { dash: { audio: [{ bandwidth: 192000, baseUrl: primary, backupUrl: [edge, backup] }] } } },
      })),
    };
    bot.getProviderFor = () => provider;

    bot.player.emit("trackEnd");
    await flush();
    expect(bot.player.play).toHaveBeenLastCalledWith(backup, 2220, 4020);

    bot.player.state = "idle";
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.player.play).toHaveBeenLastCalledWith(edge, 2220, 4020);

    // Once playback advances, a previously failed host can be used again.
    bot.player.elapsed += 31;
    bot.player.state = "idle";
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.player.play).toHaveBeenLastCalledWith(primary, 2251, 4020);
    expect(bot.queue.current()).toBe(song);
    expect(bot.playNext).not.toHaveBeenCalled();
  });

  it("keeps the same queue and seek through a null lookup, then resumes after one second", async () => {
    const bot = makeBot();
    const song = bot.queue.current();
    bot.provider.getSongUrl.mockResolvedValueOnce(null).mockResolvedValue({ url: "fresh" });
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.queue.current()).toBe(song);
    expect(bot.playNext).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(999);
    expect(bot.player.play).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(bot.player.play).toHaveBeenCalledWith("fresh", 1000, 10_000);
    expect(bot.queue.current()).toBe(song);
    expect(bot.provider.getSongUrl.mock.calls.map((args: unknown[]) => args[0])).toEqual(["BV1example", "BV1example"]);
    expect(bot.streamRecovery.attempts).toBe(1);
  });

  it("retries a throw and null at one and two seconds without logging the sensitive exception", async () => {
    const bot = makeBot();
    const secret = "SYNTHETIC_SIGNED_URL_AND_COOKIE";
    bot.provider.getSongUrl.mockRejectedValueOnce(new Error(`https://cdn.invalid/?token=${secret}`))
      .mockResolvedValueOnce(null).mockResolvedValue({ url: "fresh" });
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.playNext).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(bot.player.play).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1999);
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(bot.player.play).toHaveBeenCalledWith("fresh", 1000, 10_000);
    const logs = JSON.stringify(bot.logger.warn.mock.calls, (_key, value) => value instanceof Error ? { message: value.message, stack: value.stack } : value);
    expect(logs).not.toContain(secret);
    expect(bot.logger.warn.mock.calls.map((args: any[]) => args[0])).toContainEqual(expect.objectContaining({
      platform: "bilibili", sessionId: 1, lookupAttempt: 1, reason: "lookup-error",
    }));
    expect(bot.playNext).not.toHaveBeenCalled();
  });

  it.each(["null", "throw"])("advances only after three exhausted %s lookups", async failure => {
    const bot = makeBot();
    if (failure === "null") bot.provider.getSongUrl.mockResolvedValue(null);
    else bot.provider.getSongUrl.mockRejectedValue(new Error("temporary"));
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.playNext).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2999);
    expect(bot.playNext).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(3);
    expect(bot.player.play).not.toHaveBeenCalled();
    expect(bot.playNext).toHaveBeenCalledTimes(1);
    expect(bot.queue.current()).toBeNull();
  });

  it.each(["skip", "stop", "replace", "restart", "disconnect"])("does not retry or advance after %s during backoff", async action => {
    const bot = makeBot();
    bot.provider.getSongUrl.mockResolvedValueOnce(null).mockResolvedValue({ url: "fresh" });
    bot.player.emit("trackEnd");
    await flush();
    cancel(bot, action);
    bot.player.play.mockClear();
    await vi.advanceTimersByTimeAsync(3000);
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(1);
    expect(bot.player.play).not.toHaveBeenCalled();
    expect(bot.playNext).not.toHaveBeenCalled();
  });

  it.each(["skip", "stop", "replace", "restart", "disconnect"])("does not write a late retry result after %s", async action => {
    const bot = makeBot();
    const retry = deferred<{ url: string }>();
    bot.provider.getSongUrl.mockResolvedValueOnce(null).mockReturnValueOnce(retry.promise);
    bot.player.emit("trackEnd");
    await flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(2);
    cancel(bot, action);
    bot.player.play.mockClear();
    retry.resolve({ url: "stale" });
    await flush();
    expect(bot.player.play).not.toHaveBeenCalled();
    expect(bot.playNext).not.toHaveBeenCalled();
  });

  it("cancels a backoff when a new connection lifecycle begins", async () => {
    const bot = makeBot();
    bot.provider.getSongUrl.mockResolvedValueOnce(null).mockResolvedValue({ url: "stale" });
    bot.player.emit("trackEnd");
    await flush();
    await bot.connect();
    await vi.advanceTimersByTimeAsync(3000);
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(1);
    expect(bot.player.play).not.toHaveBeenCalled();
    expect(bot.playNext).not.toHaveBeenCalled();
  });

  it("shows pause intent in the snapshot during backoff and pauses the recovered stream", async () => {
    const bot = makeBot();
    bot.provider.getSongUrl.mockResolvedValueOnce(null).mockResolvedValue({ url: "fresh" });
    bot.player.emit("trackEnd");
    await flush();
    bot.cmdPause();
    expect(bot.getStatus().paused).toBe(true);
    expect(bot.player.getState()).toBe("idle");
    await vi.advanceTimersByTimeAsync(1000);
    expect(bot.player.getState()).toBe("paused");
    expect(bot.playNext).not.toHaveBeenCalled();
    bot.cmdResume();
    expect(bot.getStatus().paused).toBe(false);
    expect(bot.player.getState()).toBe("playing");
    expect(bot.player.play).toHaveBeenCalledTimes(1);
  });

  it("retains a paused exhausted recovery until explicit resume retries", async () => {
    const bot = makeBot();
    bot.provider.getSongUrl.mockResolvedValue(null);
    bot.player.emit("trackEnd");
    bot.cmdPause();
    await vi.advanceTimersByTimeAsync(3000);
    expect(bot.playNext).not.toHaveBeenCalled();
    expect(bot.getStatus().paused).toBe(true);
    bot.provider.getSongUrl.mockResolvedValue({ url: "fresh" });
    bot.cmdResume();
    await flush();
    expect(bot.player.getState()).toBe("playing");
    expect(bot.player.play).toHaveBeenCalledWith("fresh", 1000, 10_000);
    expect(bot.playNext).not.toHaveBeenCalled();
  });

  it("coalesces duplicate ends throughout a lookup and its backoff", async () => {
    const bot = makeBot();
    const lookup = deferred<{ url: string } | null>();
    bot.provider.getSongUrl.mockReturnValueOnce(lookup.promise).mockResolvedValue({ url: "fresh" });
    bot.player.emit("trackEnd");
    bot.player.emit("trackEnd");
    lookup.resolve(null);
    await flush();
    bot.player.emit("trackEnd");
    await vi.advanceTimersByTimeAsync(1000);
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(2);
    expect(bot.player.play).toHaveBeenCalledTimes(1);
    expect(bot.streamRecovery.attempts).toBe(1);
    expect(bot.playNext).not.toHaveBeenCalled();
  });

  it("an exhausted end cannot advance over an explicit paused-recovery retry already started", async () => {
    const bot = makeBot();
    const song = bot.queue.current();
    const retry = deferred<{ url: string }>();
    bot.provider.getSongUrl.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null).mockReturnValueOnce(retry.promise);
    const recover = bot.resumeInterruptedStream.bind(bot);
    let first = true;
    bot.resumeInterruptedStream = () => {
      const result = recover();
      if (first) { first = false; result.then(() => bot.cmdResume()); }
      return result;
    };
    bot.player.emit("trackEnd");
    bot.cmdPause();
    await vi.advanceTimersByTimeAsync(3000);
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(4);
    expect(bot.queue.current()).toBe(song);
    expect(bot.playNext).not.toHaveBeenCalled();
    retry.resolve({ url: "fresh" });
    await flush();
    expect(bot.player.getState()).toBe("playing");
  });

  it("lookup retries do not consume the three actual decoder resume attempts", async () => {
    const bot = makeBot();
    for (let attempt = 0; attempt < 3; attempt++) {
      bot.provider.getSongUrl.mockResolvedValueOnce(null).mockResolvedValueOnce({ url: `fresh-${attempt}` });
      bot.player.state = "idle";
      bot.player.emit("trackEnd");
      await vi.advanceTimersByTimeAsync(1000);
      expect(bot.queue.current()?.id).toBe("BV1example");
    }
    bot.player.state = "idle";
    bot.player.emit("trackEnd");
    await flush();
    expect(bot.player.play).toHaveBeenCalledTimes(3);
    expect(bot.provider.getSongUrl).toHaveBeenCalledTimes(6);
    expect(bot.playNext).toHaveBeenCalledTimes(1);
  });
});

describe("occupancy responses belong to the current request and connection", () => {
  it("ignores an older alone response after a newer occupied response", async () => {
    const bot = makeBot();
    bot.player.state = "playing";
    const older = deferred<any[]>(), newer = deferred<any[]>();
    bot.tsClient.getClientsInChannel.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const first = bot.refreshOccupancy(), second = bot.refreshOccupancy();
    newer.resolve([{ id: 1 }, { id: 2 }]);
    await second;
    older.resolve([{ id: 1 }]);
    await first;
    expect(bot.player.getState()).toBe("playing");
    expect(bot.autoPaused).toBe(false);
    expect(bot.idleTimer).toBeNull();
  });

  it.each(["clientEnter", "clientLeave", "clientMoved"])("a newer %s event invalidates a pending response even if its new query fails", async event => {
    const bot = makeBot();
    bot.player.state = "playing";
    const older = deferred<any[]>();
    bot.tsClient.getClientsInChannel.mockReturnValueOnce(older.promise).mockResolvedValueOnce([]);
    const first = bot.refreshOccupancy();
    bot.tsClient.emit(event, { id: 2, channelID: 3n, targetChannelID: 3n });
    await flush();
    older.resolve([{ id: 1 }]);
    await first;
    expect(bot.player.getState()).toBe("playing");
    expect(bot.autoPaused).toBe(false);
    expect(bot.idleTimer).toBeNull();
  });

  it("does not resume for a client entering another channel", async () => {
    const bot = makeBot();
    bot.player.state = "paused";
    bot.autoPaused = true;
    bot.tsClient.getClientsInChannel.mockResolvedValue([]);
    bot.tsClient.emit("clientEnter", { id: 2, channelID: 4n });
    await flush();
    expect(bot.player.getState()).toBe("paused");
    expect(bot.autoPaused).toBe(true);
  });

  it("resumes when a listener moves into the channel and the occupancy query fails", async () => {
    const bot = makeBot();
    bot.player.state = "paused";
    bot.autoPaused = true;
    bot.tsClient.getClientsInChannel.mockResolvedValue([]);
    bot.tsClient.emit("clientMoved", { id: 2, targetChannelID: 3n });
    await flush();
    expect(bot.player.getState()).toBe("playing");
    expect(bot.autoPaused).toBe(false);
  });

  it("a listener's return cannot be undone by an earlier alone response", async () => {
    const bot = makeBot();
    bot.player.state = "paused";
    bot.autoPaused = true;
    const older = deferred<any[]>(), newer = deferred<any[]>();
    bot.tsClient.getClientsInChannel.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const first = bot.refreshOccupancy();
    bot.tsClient.emit("clientEnter", { id: 2, channelID: 3n });
    expect(bot.player.getState()).toBe("playing");
    older.resolve([{ id: 1 }]);
    await first;
    expect(bot.player.getState()).toBe("playing");
    expect(bot.autoPaused).toBe(false);
    newer.resolve([]);
    await flush();
  });

  it.each([false, true])("ignores a response from before disconnect (reconnected=%s)", async reconnect => {
    const bot = makeBot();
    const older = deferred<any[]>();
    bot.tsClient.getClientsInChannel.mockReturnValueOnce(older.promise);
    const first = bot.refreshOccupancy();
    bot.disconnect();
    if (reconnect) { await bot.connect(); bot.player.state = "playing"; }
    older.resolve([{ id: 1 }]);
    await first;
    expect(bot.idleTimer).toBeNull();
    expect(bot.autoPaused).toBe(false);
    expect(bot.player.getState()).toBe(reconnect ? "playing" : "idle");
  });

  it("does not let an old lifecycle's poll timer query after reconnect", async () => {
    const bot = makeBot();
    bot._startIdlePoller();
    bot.disconnect();
    await bot.connect();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(bot.tsClient.getClientsInChannel).toHaveBeenCalledTimes(1);
  });

  it("does not apply or reschedule an old pending poll after reconnect", async () => {
    const bot = makeBot();
    const oldPoll = deferred<any[]>();
    bot.tsClient.getClientsInChannel.mockReturnValueOnce(oldPoll.promise);
    bot._startIdlePoller();
    await vi.advanceTimersByTimeAsync(30_000);
    bot.disconnect();
    await bot.connect();
    bot.player.state = "playing";
    oldPoll.resolve([{ id: 1 }]);
    await flush();
    expect(bot.player.getState()).toBe("playing");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(bot.tsClient.getClientsInChannel).toHaveBeenCalledTimes(2);
  });

  it("does not disconnect a new connection when an old idle deadline expires", async () => {
    const bot = makeBot();
    bot.player.state = "playing";
    bot.tsClient.getClientsInChannel.mockResolvedValueOnce([{ id: 1 }]).mockResolvedValue([]);
    await bot.refreshOccupancy();
    bot.tsClient.emit("disconnected");
    await bot.connect();
    bot.player.state = "playing";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bot.connected).toBe(true);
    expect(bot.tsClient.disconnect).not.toHaveBeenCalled();
  });

  it("cancels an old idle deadline before awaiting a new handshake", async () => {
    const bot = makeBot();
    const handshake = deferred<void>();
    bot.tsClient.getClientsInChannel.mockResolvedValue([{ id: 1 }]);
    await bot.refreshOccupancy();
    bot.tsClient.connect.mockReturnValue(handshake.promise);
    const connecting = bot.connect();
    await vi.advanceTimersByTimeAsync(60_000);
    handshake.resolve(undefined);
    await expect(connecting).resolves.toBeUndefined();
    expect(bot.connected).toBe(true);
    expect(bot.tsClient.disconnect).not.toHaveBeenCalled();
  });

  it("still pauses for a fresh authoritative alone response and ignores unknown occupancy", async () => {
    const bot = makeBot();
    bot.player.state = "playing";
    bot.tsClient.getClientsInChannel.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 1 }]);
    await bot.refreshOccupancy();
    expect(bot.player.getState()).toBe("playing");
    await bot.refreshOccupancy();
    expect(bot.player.getState()).toBe("paused");
    expect(bot.autoPaused).toBe(true);
    expect(bot.idleTimer).not.toBeNull();
  });
});
