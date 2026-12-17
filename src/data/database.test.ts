import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createDatabase, SHARED_QUEUE_OWNER, type BotDatabase, type BotInstance, type PlayHistoryEntry } from "./database.js";
import { createUserStore, GUEST_USER_ID } from "./users.js";

describe("database", () => {
  let botDb: BotDatabase;

  beforeEach(() => {
    botDb = createDatabase(":memory:");
  });

  afterEach(() => {
    botDb.close();
  });

  it("creates tables on init", () => {
    const tables = botDb.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
      )
      .all() as Array<{ name: string }>;
    const names = tables.map((t) => t.name);
    expect(names).toContain("play_history");
    expect(names).toContain("bot_instances");
  });

  it("creates users and sessions tables on init", () => {
    const tables = botDb.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as Array<{ name: string }>;
    const names = tables.map((t) => t.name);
    expect(names).toContain("users");
    expect(names).toContain("sessions");

    const userCols = botDb.db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
    const userColNames = userCols.map((c) => c.name).sort();
    expect(userColNames).toEqual(["accentColor", "createdAt", "id", "passwordHash", "role", "updatedAt", "username"]);

    const sessionCols = botDb.db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>;
    const sessionColNames = sessionCols.map((c) => c.name).sort();
    expect(sessionColNames).toEqual(["createdAt", "expiresAt", "id", "lastSeenAt", "userId"]);
  });

  it("migrates existing accounts and preserves their accent across database reopen", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tsmb-accent-'));
    const path = join(dir, 'test.db');
    let db = createDatabase(path);
    try {
      const user = await createUserStore(db.db).createUser('alice', 'test-password', 'member');
      db.db.exec('ALTER TABLE users DROP COLUMN accentColor');
      db.close();
      db = createDatabase(path);
      const users = createUserStore(db.db);
      expect(users.getAccentColor(user.id)).toBe('#335eea');
      users.setAccentColor(user.id, '#0891b2');
      db.close();
      db = createDatabase(path);
      expect(createUserStore(db.db).getAccentColor(user.id)).toBe('#0891b2');
      expect(createUserStore(db.db).findById(user.id)?.username).toBe('alice');
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("creates user_audit table on init", () => {
    const tables = botDb.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toContain("user_audit");
  });

  it("records and retrieves play history", () => {
    botDb.addPlayHistory({
      botId: "bot1",
      songId: "song1",
      songName: "Test Song",
      artist: "Test Artist",
      album: "Test Album",
      platform: "netease",
      coverUrl: "https://example.com/cover.jpg",
      requestedBy: "alice",
    });

    botDb.addPlayHistory({
      botId: "bot1",
      songId: "song2",
      songName: "Another Song",
      artist: "Another Artist",
      album: "Another Album",
      platform: "qq",
      coverUrl: "https://example.com/cover2.jpg",
    });

    const history = botDb.getPlayHistory("bot1", 10);
    expect(history).toHaveLength(2);
    expect(history[0].songName).toBe("Another Song");
    expect(history[1].songName).toBe("Test Song");
    expect(history[1].requestedBy).toBe("alice");
  });

  it("keeps one history row per song when the same track replays", () => {
    const entry: PlayHistoryEntry = {
      botId: "bot1",
      songId: "song1",
      songName: "Loop Song",
      artist: "Loop Artist",
      album: "Loop Album",
      platform: "netease",
      coverUrl: "https://example.com/loop.jpg",
      requestedBy: "alice",
    };
    botDb.addPlayHistory(entry);
    const firstId = botDb.getPlayHistory("bot1", 10)[0].id;

    // Ten plays of the same track must still leave exactly one row behind.
    for (let i = 0; i < 9; i += 1) {
      botDb.addPlayHistory({ ...entry, requestedBy: `user${i}` });
    }

    const history = botDb.getPlayHistory("bot1", 10);
    expect(history).toHaveLength(1);
    expect(history[0].id).toBe(firstId);
    expect(history[0].requestedBy).toBe("user8");
  });

  it("keeps id-less tracks apart without returning synthetic provider IDs", () => {
    // QQ and YouTube can both omit the id when a metadata field is missing.
    const base: PlayHistoryEntry = {
      botId: "bot1",
      songId: "",
      songName: "First",
      artist: "Unknown",
      album: "",
      platform: "youtube",
      coverUrl: "",
    };

    botDb.addPlayHistory(base);
    botDb.addPlayHistory({ ...base, songName: "Second" });
    botDb.addPlayHistory({ ...base, songId: "title:First|Unknown", songName: "Real provider ID" });
    botDb.addPlayHistory(base);

    const history = botDb.getPlayHistory("bot1", 10);
    expect(history.map(({ songName, songId }) => [songName, songId])).toEqual([
      ["First", ""], ["Real provider ID", "title:First|Unknown"], ["Second", ""],
    ]);
  });

  it("keeps same-name id-less songs from different albums and equivocal tracks separate", () => {
    const base: PlayHistoryEntry = {
      botId: "bot1", songId: "", songName: "Same title", artist: "Artist",
      album: "Studio", platform: "youtube", coverUrl: "",
    };
    botDb.addPlayHistory(base);
    botDb.addPlayHistory({ ...base, album: "Live" });
    botDb.addPlayHistory({ ...base, songName: "", artist: "", album: "" });
    botDb.addPlayHistory({ ...base, songName: "", artist: "", album: "" });
    expect(botDb.getPlayHistory("bot1", 10).map(row => row.album)).toEqual(["", "", "Live", "Studio"]);
  });

  it("keeps the original requester when a replay has no requester", async () => {
    const entry: PlayHistoryEntry = {
      botId: "bot1",
      songId: "auto",
      songName: "Auto Song",
      artist: "",
      album: "",
      platform: "netease",
      coverUrl: "",
      requestedBy: "alice",
    };
    botDb.addPlayHistory(entry);
    await new Promise((r) => setTimeout(r, 15));
    // Auto-advance replays carry no requester; it must not wipe alice.
    botDb.addPlayHistory({ ...entry, requestedBy: undefined });
    expect(botDb.getPlayHistory("bot1", 10)[0].requestedBy).toBe("alice");

    await new Promise((r) => setTimeout(r, 15));
    botDb.addPlayHistory({ ...entry, requestedBy: "bob" });
    expect(botDb.getPlayHistory("bot1", 10)[0].requestedBy).toBe("bob");
  });

  it("does not blank out metadata when a replay carries a stub song", async () => {
    // qq.ts returns an empty name/artist when its detail endpoints fail, so a
    // play-by-id replay can arrive with no metadata at all.
    const full: PlayHistoryEntry = {
      botId: "bot1",
      songId: "stub",
      songName: "Real Title",
      artist: "Real Artist",
      album: "Real Album",
      platform: "qq",
      coverUrl: "https://example.com/cover.jpg",
    };
    botDb.addPlayHistory(full);
    await new Promise((r) => setTimeout(r, 15));
    botDb.addPlayHistory({ ...full, songName: "", artist: "", album: "", coverUrl: "" });

    let row = botDb.getPlayHistory("bot1", 10)[0];
    expect(row.songName).toBe("Real Title");
    expect(row.artist).toBe("Real Artist");
    expect(row.album).toBe("Real Album");
    expect(row.coverUrl).toBe("https://example.com/cover.jpg");

    // A later play with real metadata still refreshes the row.
    await new Promise((r) => setTimeout(r, 15));
    botDb.addPlayHistory({ ...full, songName: "Renamed Title" });
    row = botDb.getPlayHistory("bot1", 10)[0];
    expect(row.songName).toBe("Renamed Title");
  });

  it("moves a replayed song back to the top even with identical timestamps", () => {
    const songA: PlayHistoryEntry = {
      botId: "bot1",
      songId: "a",
      songName: "Song A",
      artist: "",
      album: "",
      platform: "netease",
      coverUrl: "",
    };
    const songB: PlayHistoryEntry = { ...songA, songId: "b", songName: "Song B" };

    botDb.addPlayHistory(songA);
    botDb.addPlayHistory(songB);
    expect(botDb.getPlayHistory("bot1", 10)[0].songName).toBe("Song B");
    botDb.addPlayHistory(songA);
    botDb.db.exec("UPDATE play_history SET playedAt = '2026-12-17 12:45:00.000'");

    const history = botDb.getPlayHistory("bot1", 10);
    expect(history).toHaveLength(2);
    expect(history[0].songName).toBe("Song A");
  });

  it("preserves existing play records on reopen and deletes all of a selected song's rows together", () => {
    const dir = mkdtempSync(join(tmpdir(), "tsbot-history-"));
    const file = join(dir, "bot.db");
    try {
      // Seed a pre-fix database: same song inserted four times, no unique index.
      const seeded = new Database(file);
      seeded.exec(`CREATE TABLE play_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, botId TEXT NOT NULL, songId TEXT NOT NULL,
        songName TEXT NOT NULL, artist TEXT NOT NULL, album TEXT NOT NULL, platform TEXT NOT NULL,
        coverUrl TEXT NOT NULL, requestedBy TEXT NOT NULL DEFAULT '',
        playedAt TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
      const insert = seeded.prepare(
        "INSERT INTO play_history (botId, songId, songName, artist, album, platform, coverUrl, requestedBy) VALUES (?, ?, ?, '', '', ?, '', ?)"
      );
      insert.run("bot1", "legacy", "Known title", "netease", "alice");
      insert.run("bot1", "legacy", "", "netease", "");
      insert.run("bot1", "legacy", "Different provider", "qq", "bob");
      insert.run("bot2", "legacy", "Different bot", "netease", "bob");
      const totalRows = "SELECT count(*) AS count FROM play_history";
      const legacyRows = "SELECT id, songName, requestedBy, playedAt FROM play_history ORDER BY id";
      const before = seeded.prepare(legacyRows).all();
      seeded.close();

      const reopened = createDatabase(file);
      try {
        const rows = reopened.getPlayHistory("bot1", 10);
        expect(rows).toHaveLength(2);
        const latest = rows.find(row => row.platform === "netease")!;
        expect(latest).toMatchObject({ id: 2, songName: "Known title", requestedBy: "alice" });
        expect(reopened.db.prepare(legacyRows).all()).toEqual(before);

        const otherConnection = createDatabase(file);
        try {
          otherConnection.addPlayHistory({ ...latest, requestedBy: "carol" });
          expect(reopened.getPlayHistory("bot1", 10)[0]).toMatchObject({ id: 2, requestedBy: "carol" });
          expect(otherConnection.db.prepare(totalRows).get()).toEqual({ count: 4 });
        } finally {
          otherConnection.close();
        }

        expect(reopened.deletePlayHistory("bot1", [latest.id, 1, 4])).toBe(1);
        expect(reopened.getPlayHistory("bot1", 10).map(row => row.platform)).toEqual(["qq"]);
        expect(reopened.db.prepare(totalRows).get()).toEqual({ count: 2 });
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not replace known Kugou metadata with detail placeholders", () => {
    const entry: PlayHistoryEntry = {
      botId: "bot1", songId: "hash|42|1", songName: "Known title", artist: "Known artist",
      album: "Known album", platform: "kugou", coverUrl: "https://example.com/cover.jpg",
    };
    botDb.addPlayHistory(entry);
    botDb.addPlayHistory({ ...entry, songName: "未知歌曲", artist: "未知歌手", album: " ", coverUrl: "" });
    expect(botDb.getPlayHistory("bot1", 10)[0]).toMatchObject(entry);
  });

  it("saves and loads bot instances", () => {
    const instance: BotInstance = {
      id: "bot1",
      name: "Music Bot",
      serverAddress: "localhost",
      serverPort: 9987,
      nickname: "MusicBot",
      defaultChannel: "Music",
      channelId: "",
      channelPassword: "",
      autoStart: true,
      serverProtocol: "",
      ts6ApiKey: "",
      serverPassword: "",
    };

    botDb.saveBotInstance(instance);
    const instances = botDb.getBotInstances();
    expect(instances).toHaveLength(1);
    expect(instances[0]).toMatchObject(instance);
    expect(instances[0].autoStart).toBe(true);

    // Test upsert
    botDb.saveBotInstance({ ...instance, nickname: "UpdatedBot", autoStart: false });
    const updated = botDb.getBotInstances();
    expect(updated).toHaveLength(1);
    expect(updated[0].nickname).toBe("UpdatedBot");
    expect(updated[0].autoStart).toBe(false);
  });

  it("deletes bot instance", () => {
    botDb.saveBotInstance({
      id: "bot1",
      name: "Music Bot",
      serverAddress: "localhost",
      serverPort: 9987,
      nickname: "MusicBot",
      defaultChannel: "Music",
      channelId: "",
      channelPassword: "",
      autoStart: false,
      serverProtocol: "",
      ts6ApiKey: "",
      serverPassword: "",
    });

    expect(botDb.deleteBotInstance("bot1")).toBe(true);
    expect(botDb.getBotInstances()).toHaveLength(0);
    expect(botDb.deleteBotInstance("nonexistent")).toBe(false);
  });

  it("persists and restores per-bot player settings (volume + play mode) (#125)", () => {
    const inst = {
      id: "bot-ps",
      name: "B",
      serverAddress: "x",
      serverPort: 9987,
      nickname: "n",
      defaultChannel: "",
      channelId: "",
      channelPassword: "",
      autoStart: false,
      serverProtocol: "",
      ts6ApiKey: "",
      serverPassword: "",
    };
    botDb.saveBotInstance(inst);

    // Fresh row → in-memory defaults.
    expect(botDb.getPlayerSettings("bot-ps")).toEqual({ volume: 75, playMode: "seq" });

    // Volume and play mode persist independently.
    botDb.saveVolume("bot-ps", 42);
    expect(botDb.getPlayerSettings("bot-ps")).toEqual({ volume: 42, playMode: "seq" });
    botDb.savePlayMode("bot-ps", "rloop");
    expect(botDb.getPlayerSettings("bot-ps")).toEqual({ volume: 42, playMode: "rloop" });

    // A later saveBotInstance upsert (e.g. autoStart toggle) must NOT reset them.
    botDb.saveBotInstance({ ...inst, autoStart: true });
    expect(botDb.getPlayerSettings("bot-ps")).toEqual({ volume: 42, playMode: "rloop" });
  });

  it("defaults player settings for an unknown bot and validates inputs (#125)", () => {
    // No row → defaults.
    expect(botDb.getPlayerSettings("does-not-exist")).toEqual({ volume: 75, playMode: "seq" });

    botDb.saveBotInstance({
      id: "bot-v",
      name: "B",
      serverAddress: "x",
      serverPort: 9987,
      nickname: "n",
      defaultChannel: "",
      channelId: "",
      channelPassword: "",
      autoStart: false,
      serverProtocol: "",
      ts6ApiKey: "",
      serverPassword: "",
    });
    // Out-of-range volume is clamped; an unknown play mode is ignored (not stored).
    botDb.saveVolume("bot-v", 250);
    expect(botDb.getPlayerSettings("bot-v").volume).toBe(100);
    botDb.saveVolume("bot-v", -10);
    expect(botDb.getPlayerSettings("bot-v").volume).toBe(0);
    botDb.savePlayMode("bot-v", "bogus");
    expect(botDb.getPlayerSettings("bot-v").playMode).toBe("seq");
  });

  it("migrates volume + play_mode columns onto a legacy bot_instances table (#125)", () => {
    const dir = mkdtempSync(join(tmpdir(), "tsmb-mig-"));
    const p = join(dir, "legacy.db");
    // Build a minimal pre-#125 bot_instances table (no volume/play_mode columns).
    const legacy = createDatabase(p);
    legacy.db.exec("DROP TABLE bot_instances");
    legacy.db.exec(`CREATE TABLE bot_instances (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, serverAddress TEXT NOT NULL,
      serverPort INTEGER NOT NULL, nickname TEXT NOT NULL, defaultChannel TEXT NOT NULL,
      channelId TEXT NOT NULL DEFAULT '', channelPassword TEXT NOT NULL,
      autoStart INTEGER NOT NULL DEFAULT 0, serverProtocol TEXT NOT NULL DEFAULT '',
      ts6ApiKey TEXT NOT NULL DEFAULT '', serverPassword TEXT NOT NULL DEFAULT '', identity TEXT
    )`);
    legacy.db
      .prepare("INSERT INTO bot_instances (id, name, serverAddress, serverPort, nickname, defaultChannel, channelPassword) VALUES (?, 'B', 'x', 9987, 'n', '', '')")
      .run("legacy-bot");
    legacy.close();

    // Reopen → migrateSchema adds the columns; the old row gets the defaults.
    const reopened = createDatabase(p);
    const cols = (reopened.db.prepare("PRAGMA table_info(bot_instances)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain("volume");
    expect(cols).toContain("play_mode");
    expect(reopened.getPlayerSettings("legacy-bot")).toEqual({ volume: 75, playMode: "seq" });
    reopened.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("persists and clears customAvatarPath on a bot instance", () => {
    const inst = {
      id: "bot-1",
      name: "B",
      serverAddress: "x",
      serverPort: 9987,
      nickname: "n",
      defaultChannel: "",
      channelId: "",
      channelPassword: "",
      autoStart: false,
      serverProtocol: "",
      ts6ApiKey: "",
      serverPassword: "",
    };
    botDb.saveBotInstance(inst);
    expect(botDb.getCustomAvatarPath("bot-1")).toBeNull();
    botDb.setCustomAvatarPath("bot-1", "avatars/bot-1.png");
    expect(botDb.getCustomAvatarPath("bot-1")).toBe("avatars/bot-1.png");
    botDb.setCustomAvatarPath("bot-1", null);
    expect(botDb.getCustomAvatarPath("bot-1")).toBeNull();
  });

  const sq = (id: string) => ({
    id,
    name: id,
    artist: "",
    album: "",
    platform: "netease" as const,
    coverUrl: "",
    duration: 1,
  });

  describe("saved_queues", () => {
    it("upserts by (ownerId, name) and returns songs", () => {
      botDb.saveQueue("u1", "night", [sq("a"), sq("b")]);
      const again = botDb.saveQueue("u1", "night", [sq("c")]); // overwrite
      expect(again.songCount).toBe(1);
      expect(botDb.listSavedQueues("u1", false)).toHaveLength(1);
      const full = botDb.getSavedQueue(again.id)!;
      expect(full.songs.map((s) => s.id)).toEqual(["c"]);
    });

    it("strips url before persisting", () => {
      const saved = botDb.saveQueue("u1", "x", [
        { ...sq("a"), url: "http://example.com/a.mp3" } as never,
      ]);
      const full = botDb.getSavedQueue(saved.id)!;
      expect((full.songs[0] as { url?: string }).url).toBeUndefined();
    });

    it("lists own + shared when includeShared, own-only otherwise", () => {
      botDb.saveQueue("u1", "mine", [sq("a")]);
      botDb.saveQueue(SHARED_QUEUE_OWNER, "party", [sq("b")]);
      expect(botDb.listSavedQueues("u1", false).map((q) => q.name)).toEqual(["mine"]);
      expect(
        botDb.listSavedQueues("u1", true).map((q) => q.name).sort(),
      ).toEqual(["mine", "party"]);
    });

    it("caps songs at 1000 and queues at 50", () => {
      expect(() =>
        botDb.saveQueue("u1", "big", Array.from({ length: 1001 }, (_, i) => sq("s" + i))),
      ).toThrow(/1000/);
      for (let i = 0; i < 50; i++) botDb.saveQueue("u1", "q" + i, [sq("a")]);
      expect(() => botDb.saveQueue("u1", "q50", [sq("a")])).toThrow(/50/);
      // Overwriting an existing name is always allowed despite the cap.
      expect(() => botDb.saveQueue("u1", "q0", [sq("z")])).not.toThrow();
    });

    it("deletes and degrades a corrupt blob to empty", () => {
      const q = botDb.saveQueue("u1", "x", [sq("a")]);
      botDb.db.prepare("UPDATE saved_queues SET songs='not json' WHERE id=?").run(q.id);
      expect(botDb.getSavedQueue(q.id)!.songs).toEqual([]);
      expect(botDb.deleteSavedQueue(q.id)).toBe(true);
      expect(botDb.getSavedQueue(q.id)).toBeNull();
      expect(botDb.deleteSavedQueue(q.id)).toBe(false); // already gone
    });
  });

  describe("queue_state", () => {
    it("upserts, reads back, and clears per bot", () => {
      botDb.saveQueueState({ botId: "b1", songs: [sq("a")], currentIndex: 0, mode: "loop", isFmMode: true, fmPlatform: "netease" });
      botDb.saveQueueState({ botId: "b1", songs: [sq("a"), sq("b")], currentIndex: 1, mode: "seq", isFmMode: false, fmPlatform: "" });
      const st = botDb.getQueueState("b1")!;
      expect(st.songs.map((s) => s.id)).toEqual(["a", "b"]);
      expect(st.currentIndex).toBe(1);
      expect(st.mode).toBe("seq");
      expect(st.isFmMode).toBe(false);
      botDb.clearQueueState("b1");
      expect(botDb.getQueueState("b1")).toBeNull();
    });

    it("round-trips FM flags and degrades a corrupt blob", () => {
      botDb.saveQueueState({ botId: "b2", songs: [sq("a")], currentIndex: 0, mode: "random", isFmMode: true, fmPlatform: "qq" });
      const st = botDb.getQueueState("b2")!;
      expect(st.isFmMode).toBe(true);
      expect(st.fmPlatform).toBe("qq");
      botDb.db.prepare("UPDATE queue_state SET songs='{' WHERE botId=?").run("b2");
      expect(botDb.getQueueState("b2")!.songs).toEqual([]);
    });
  });
});

describe("guest principal migration", () => {
  it("creates exactly one reserved guest row, idempotently", () => {
    const dir = mkdtempSync(join(tmpdir(), "tsmb-db-"));
    const p = join(dir, "t.db");
    const a = createDatabase(p); a.db.close();
    const b = createDatabase(p); // run again — must not duplicate
    const row = b.db.prepare("SELECT id, role FROM users WHERE id = ?").get(GUEST_USER_ID) as { id: string; role: string } | undefined;
    expect(row?.role).toBe("guest");
    const n = (b.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role='guest'").get() as { n: number }).n;
    expect(n).toBe(1);
    b.db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("guest row does not break first-run detection (countUsers excludes it)", () => {
    const dir = mkdtempSync(join(tmpdir(), "tsmb-db2-"));
    const p = join(dir, "t.db");
    const d = createDatabase(p);
    const users = createUserStore(d.db);
    expect(users.countUsers()).toBe(0); // guest excluded → still needs setup
    d.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("user music cookies (#164)", () => {
  let botDb: BotDatabase;
  const addUser = (id: string) =>
    botDb.db
      .prepare("INSERT INTO users (id, username, passwordHash, createdAt, updatedAt, role) VALUES (?,?,?,?,?,?)")
      .run(id, id, "x", 0, 0, "member");

  beforeEach(() => {
    botDb = createDatabase(":memory:");
    addUser("u1");
    addUser("u2");
  });
  afterEach(() => botDb.close());

  it("stores, overwrites and deletes a cookie per user and platform", () => {
    expect(botDb.getUserMusicCookie("u1", "netease")).toBeNull();
    botDb.setUserMusicCookie("u1", "netease", "MUSIC_U=a");
    botDb.setUserMusicCookie("u1", "netease", "MUSIC_U=b");
    expect(botDb.getUserMusicCookie("u1", "netease")).toBe("MUSIC_U=b");
    expect(botDb.getUserMusicCookie("u2", "netease")).toBeNull();
    expect(botDb.getUserMusicCookie("u1", "qq")).toBeNull();
    expect(botDb.deleteUserMusicCookie("u1", "netease")).toBe(true);
    expect(botDb.deleteUserMusicCookie("u1", "netease")).toBe(false);
    expect(botDb.getUserMusicCookie("u1", "netease")).toBeNull();
  });

  it("drops a user's cookies when the user is deleted", () => {
    botDb.setUserMusicCookie("u1", "netease", "MUSIC_U=a");
    botDb.db.prepare("DELETE FROM users WHERE id = ?").run("u1");
    expect(botDb.getUserMusicCookie("u1", "netease")).toBeNull();
  });
});
