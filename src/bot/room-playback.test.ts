import { expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { ClientType } from "@honeybbq/teamspeak";
import pino from "pino";
import { getFfmpegCommand } from "../audio/player.js";
import { createDatabase, SHARED_QUEUE_OWNER } from "../data/database.js";
import { getDefaultConfig } from "../data/config.js";
import { saveRoomSettings } from "../data/room-settings.js";
import type { MusicProvider } from "../music/provider.js";
import { BotInstance, type BotInstanceOptions } from "./instance.js";

it("flushes normalized finite HTTP audio on EOF, advances once and honors stop", async () => {
  // No byte ranges: reconnect_at_eof would restart this finite file forever.
  const wave = spawnSync(getFfmpegCommand(), [
    "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1.2",
    "-ac", "2", "-ar", "48000", "-f", "wav", "pipe:1",
  ], { timeout: 5000 });
  expect(wave.status, wave.stderr?.toString()).toBe(0);
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Length": wave.stdout.length, "Content-Type": "audio/wav" });
    res.end(wave.stdout);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", resolve);
  });
  const db = createDatabase(":memory:");
  let bot: BotInstance | undefined;
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing local test server");
    const url = "http://127.0.0.1:" + address.port + "/sample";
    const getSongUrl = vi.fn(async (_id: string) => ({ url }));
    const provider = { platform: "netease", getSongUrl } as unknown as MusicProvider;
    const song = { platform: "netease" as const, id: "one", name: "Test", artist: "", album: "", coverUrl: "", duration: 1.2 };
    const config = { ...getDefaultConfig(), savedQueuesEnabled: true };
    db.saveBotInstance({ id: "bot", name: "Test", nickname: "Test", serverAddress: "localhost", serverPort: 9987,
      defaultChannel: "", channelId: "", channelPassword: "", serverPassword: "", serverProtocol: "", ts6ApiKey: "", autoStart: false });
    const playlist = db.saveQueue(SHARED_QUEUE_OWNER, "mix", [{ ...song, id: "two" }]);
    saveRoomSettings(db, "bot", { fairQueue: true, loudnessNormalization: true, autoplayQueueId: playlist.id }, true);
    bot = new BotInstance({
      id: "bot", name: "Test", database: db, config, logger: pino({ level: "silent" }),
      tsOptions: { host: "localhost", port: 9987, nickname: "Test" } as BotInstanceOptions["tsOptions"],
      avatarStore: { read: () => null } as unknown as BotInstanceOptions["avatarStore"],
      neteaseProvider: provider, qqProvider: provider, youtubeProvider: provider, bilibiliProvider: provider,
    });
    // Only the TeamSpeak connection and profile are simulated. Exercise the real
    // FFmpeg process, Opus encoder, event chain and persisted opt-in settings.
    Object.assign(bot["tsClient"], {
      sendVoiceData: () => "accepted", getChannelId: () => 13n, getClientId: () => 1,
      getClientsInChannel: async () => [1, 2].map(id => ({ id, type: ClientType.Voice })),
      disconnect: () => {},
    });
    bot["connected"] = true;
    bot.getProfileManager().onSongChange = async () => {};
    expect(await bot.playSingleSong(song, "tester")).toBe(true);
    expect(await bot.testTone()).toBe("busy");
    await vi.waitFor(() => expect(bot!.listening.recap()).toHaveLength(2), { timeout: 8000 });
    const [first, next] = bot.listening.recap();
    expect(first).toMatchObject({ id: "one", outcome: "finished" });
    expect(first.playedMs).toBeGreaterThanOrEqual(1100);
    expect(next).toMatchObject({ id: "two", outcome: "playing" });
    await bot.executeCommand({ name: "stop", args: "", rawArgs: "", flags: new Set() });
    expect(bot.getQueue()).toEqual([]);
    expect(bot.listening.recap().at(-1)?.outcome).toBe("stopped");
    expect(getSongUrl.mock.calls.map(([id]) => id)).toEqual(["one", "two"]);
  } finally {
    bot?.disconnect();
    server.closeAllConnections();
    server.close();
    db.close();
  }
}, 15000);
