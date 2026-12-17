import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSavedQueuesRouter } from "./saved-queues.js";
import pino from "pino";
import request from "supertest";
import { createRoomRouter } from "./room.js";
import { getDefaultConfig } from "../../data/config.js";
import { createDatabase, SHARED_QUEUE_OWNER, type BotDatabase } from "../../data/database.js";
import { DEFAULT_ROOM_SETTINGS, readRoomSettings } from "../../data/room-settings.js";
import { ListeningSession } from "../../bot/listening.js";
import type { BotManager } from "../../bot/manager.js";
import type { Song } from "../../music/provider.js";

const song: Song = { id: "a", name: "dawn", album: "demo", artist: "Azure", platform: "netease", duration: 40, coverUrl: "" };
const rule = { from: "history", playlistId: "", artist: "", platform: "", excludeHours: 0, limit: 10 };
let db: BotDatabase;
let app: express.Express;
let config = getDefaultConfig();
const recent = (id: string, botId = "r") => db.addPlayHistory({
  botId, songId: id, songName: song.name, artist: song.artist, album: song.album, platform: song.platform, coverUrl: "",
});
const bot = {
  updateRoomSettings: vi.fn(), testTone: vi.fn(async () => "sent"), listening: new ListeningSession(),
  getStatus: () => ({ connected: true, playing: true, paused: false, volume: 75, queueSize: 1, currentSong: { url: "private-url" } }),
  getProviderFor: vi.fn(() => ({ getPlaylistSongs: async () => [{ ...song, platform: "subsonic", id: "library" }] })),
};

beforeEach(() => {
  vi.clearAllMocks();
  db = createDatabase(":memory:");
  for (const id of ["r", "s"]) {
    db.saveBotInstance({ id, name: id, nickname: "private-name", serverAddress: "private-host", serverPort: 9987,
      defaultChannel: "", channelId: "", channelPassword: "", serverPassword: "", serverProtocol: "", ts6ApiKey: "", autoStart: false });
    db.db.prepare("INSERT INTO users (id,username,passwordHash,createdAt,updatedAt,role) VALUES (?,?,?,0,0,'member')").run(id, id, "unused");
  }
  config = getDefaultConfig();
  bot.listening = new ListeningSession();
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = req.headers.member ? { id: String(req.headers.member), username: "private-name", role: "member", bots: new Set(["r"]) }
      : req.headers.guest ? { id: "guest", username: "guest", role: "guest", bots: new Set(["r"]) }
      : { id: "r", username: "private-name", role: "admin" };
    next();
  });
  const manager = { getBot: (id: string) => ["r", "s"].includes(id) ? bot : undefined } as unknown as BotManager;
  app.use(createRoomRouter(manager, db, config));
  app.use("/saved", createSavedQueuesRouter(db, manager, () => true, pino({level:"silent"})));
});
afterEach(() => db.close());

describe("room playback options", () => {
  it("upgrades without opting rooms into new behavior or losing history", () => {
    const dir = mkdtempSync(join(tmpdir(), "room-upgrade-"));
    const path = join(dir, "upgrade.db");
    let disk = createDatabase(path);
    try {
      disk.saveBotInstance(db.getBotInstances().find(b => b.id === "r")!);
      const entry = { botId: "r", songId: "17", songName: "Keep", album: "", artist: "Singer", coverUrl: "", platform: "qq" as const };
      disk.addPlayHistory(entry);
      disk.db.exec("DROP TABLE room_settings; DROP TABLE smart_playlists; DROP TABLE temporary_dj_grants; ALTER TABLE play_history DROP COLUMN duration");
      disk.close();
      disk = createDatabase(path);
      expect(readRoomSettings(disk, "r")).toEqual(DEFAULT_ROOM_SETTINGS);
      expect(disk.getPlayHistory("r", 1)[0]).toMatchObject({ songName: "Keep", duration: 0 });
      disk.addPlayHistory({ ...entry, duration: 180 });
      disk.addPlayHistory(entry);
      expect(disk.getPlayHistory("r", 1)[0].duration).toBe(180);
    } finally {
      if (disk.db.open) disk.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("keeps existing and new rooms opt-in, isolates settings, handles deleted playlists", async () => {
    const shared = db.saveQueue(SHARED_QUEUE_OWNER, "mix", [song]);
    const privateQ = db.saveQueue("r", "private", [song]);
    const room = { fairQueue: true, loudnessNormalization: true, autoplayQueueId: shared.id };
    expect((await request(app).get("/r/room")).body.settings).toEqual(DEFAULT_ROOM_SETTINGS);
    await request(app).put("/r/room").send(room).expect(400);
    config.savedQueuesEnabled = true;
    await request(app).put("/r/room").send({ ...room, autoplayQueueId: privateQ.id }).expect(400);
    await request(app).put("/r/room").send({ ...room, fairQueue: "true" }).expect(400);
    await request(app).put("/r/room").set("member","r").send(room).expect(403);
    await request(app).put("/r/room").send(room).expect(200);
    expect(bot.updateRoomSettings).toHaveBeenCalledWith(room);
    expect(readRoomSettings(db,"r")).toEqual(room);
    expect(readRoomSettings(db,"s")).toEqual(DEFAULT_ROOM_SETTINGS);
    await request(app).delete("/saved/" + shared.id).expect(200);
    expect(bot.updateRoomSettings).toHaveBeenLastCalledWith({ ...room, autoplayQueueId: null });
    expect(readRoomSettings(db,"r").autoplayQueueId).toBeNull();
    await request(app).put("/r/room").send(DEFAULT_ROOM_SETTINGS).expect(200);
    expect(readRoomSettings(db,"r")).toEqual(DEFAULT_ROOM_SETTINGS);
  });

  it("permits explicit administrator tests only, never returns raw status or track metadata", async () => {
    bot.listening.start({ ...song, name: "private-title" });
    bot.listening.frame("accepted", 20);
    await request(app).get("/r/room/diagnostics").set("member", "r").expect(403);
    await request(app).post("/r/room/test-tone").set("member", "r").send({ confirmed: true }).expect(403);
    await request(app).post("/r/room/test-tone").send({}).expect(400);
    expect(bot.testTone).not.toHaveBeenCalled();
    await request(app).post("/r/room/test-tone").send({ confirmed: true }).expect(200);
    const res = await request(app).get("/r/room/diagnostics").expect(200);
    expect(res.text).not.toContain("private-");
    expect(res.body.last10s).toMatchObject({ accepted: 1, decoded: 1 });
    await request(app).get("/s/room/recap").set("member", "r").expect(403);
    expect((await request(app).get("/r/room/recap")).body.entries).toHaveLength(1);
  });
});

describe("smart playlists", () => {
  it("saves an editable private rule, isolated by room and user, never a snapshot", async () => {
    const create = await request(app).put("/r/room/smart").send({ name: "week", rule }).expect(200);
    const { id } = create.body.rules[0];
    expect((await request(app).get("/s/room/smart")).body.rules).toEqual([]);
    expect((await request(app).get("/r/room/smart").set("member","s")).body.rules).toEqual([]);
    await request(app).delete("/r/room/smart/" + id).set("member","s").expect(404);
    await request(app).get("/r/room/smart").set("guest","1").expect(403);
    await request(app).post("/s/room/smart/preview").set("member","r").send({ rule }).expect(403);
    await request(app).put("/r/room/smart").send({ name: "week", rule: { ...rule, limit: 51 } }).expect(400);
    await request(app).delete("/r/room/smart/" + id).expect(204);
  });
  it("re-evaluates played time, artist, platform, enabled sources and limits in the selected room", async () => {
    const preview = (extra: object) => request(app).post("/r/room/smart/preview").send({ rule: { ...rule, ...extra } });
    recent("1"); recent("2"); recent("3","s");
    expect((await preview({ artist: "AZU", limit: 1 })).body.songs.map((s: Song) => s.id)).toEqual(["2"]);
    expect((await preview({ artist: "Other" })).body.songs).toHaveLength(0);
    expect((await preview({ platform: "qq" })).body.songs).toHaveLength(0);
    expect((await preview({ excludeHours: 24 })).body.songs).toHaveLength(0);
    db.db.exec("UPDATE play_history SET playedAt=datetime('now', '-2 days') WHERE songId='1'");
    expect((await preview({ excludeHours: 24 })).body.songs).toHaveLength(1);
    config.enabledProviders = [];
    expect((await preview({})).body.songs).toHaveLength(0);
    const library = { from: "subsonic", playlistId: "7" };
    await preview(library).expect(409);
    expect(bot.getProviderFor).not.toHaveBeenCalled();
    config.enabledProviders = ["subsonic"];
    expect((await preview(library)).body.songs[0].id).toBe("library");
    await preview(library).expect(200);
    expect(bot.getProviderFor).toHaveBeenCalledTimes(2);
  });
  it("excludes private queues, local uploads, duplicates and custom metadata", async () => {
    config.savedQueuesEnabled = true;
    const shared = db.saveQueue(SHARED_QUEUE_OWNER, "mix", [{ ...song, requestedBy: "private-requester" }, song, { ...song, id: "file", platform: "local" }]);
    const own = db.saveQueue("r", "own", [song]);
    const preview = (id: number) => request(app).post("/r/room/smart/preview").send({ rule: { ...rule, from: "shared", playlistId: String(id) } });
    await preview(own.id).expect(409);
    expect((await preview(shared.id)).body.songs).toEqual([song]);
    config.savedQueuesEnabled = false;
    await preview(shared.id).expect(409);
  });
});
