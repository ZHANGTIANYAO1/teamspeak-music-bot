import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import pino from "pino";
import { AxiosError } from "axios";
import { existsSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MusicProvider, SearchResult } from "../../music/provider.js";
import { SubsonicProvider } from "../../music/subsonic.js";
import { getDefaultConfig, loadConfig, type BotConfig } from "../../data/config.js";
import { createDatabase, type BotDatabase } from "../../data/database.js";
import { createUserStore, GUEST_USER_ID } from "../../data/users.js";
import { createSessionStore } from "../../data/sessions.js";
import { createPermissionStore } from "../../data/permissions.js";
import { createRequireAuth } from "../middleware/requireAuth.js";
import { SESSION_COOKIE_NAME } from "../auth/validateSession.js";
import { createMusicRouter, createLocalUploadBody } from "./music.js";

const empty: SearchResult = { songs: [], albums: [], playlists: [] };

function fakeProvider(platform: MusicProvider["platform"]): MusicProvider {
  return {
    platform,
    search: vi.fn().mockResolvedValue(empty),
  } as unknown as MusicProvider;
}

describe("music router GET /search offset pagination", () => {
  let app: express.Express;
  let netease: MusicProvider;

  beforeEach(() => {
    netease = fakeProvider("netease");
    const router = createMusicRouter(
      netease,
      fakeProvider("qq"),
      fakeProvider("bilibili"),
      pino({ level: "silent" })
    );
    app = express();
    app.use("/api/music", router);
  });

  it("parses offset and passes it as the 3rd arg to provider.search", async () => {
    const res = await request(app).get("/api/music/search?q=hello&limit=20&offset=20");
    expect(res.status).toBe(200);
    expect(netease.search).toHaveBeenCalledWith("hello", 20, 20);
  });

  it("defaults a missing offset to 0", async () => {
    const res = await request(app).get("/api/music/search?q=hello&limit=20");
    expect(res.status).toBe(200);
    expect(netease.search).toHaveBeenCalledWith("hello", 20, 0);
  });

  it("clamps a negative offset to 0", async () => {
    const res = await request(app).get("/api/music/search?q=hello&limit=20&offset=-5");
    expect(res.status).toBe(200);
    expect(netease.search).toHaveBeenCalledWith("hello", 20, 0);
  });

  it("keeps provider request credentials out of search errors", async () => {
    const logger = pino({ level: "silent" });
    const logError = vi.spyOn(logger, "error");
    const privateCookie = "MUSIC_U=test-private-session";
    vi.mocked(netease.search).mockRejectedValueOnce(new AxiosError(`Provider request failed: ${privateCookie}`));
    const route = express();
    route.use("/api/music", createMusicRouter(netease, fakeProvider("qq"), fakeProvider("bilibili"), logger));
    const res = await request(route).get("/api/music/search?q=test").expect(500);
    expect(res.text).not.toContain(privateCookie);
    expect(JSON.stringify(logError.mock.calls)).not.toContain(privateCookie);
  });
});

describe("music router provider gating (enabledProviders) + jellyfin endpoints", () => {
  function jellyfinFake(): MusicProvider {
    return {
      platform: "jellyfin",
      search: vi.fn().mockResolvedValue(empty),
      getQuality: vi.fn().mockReturnValue("direct"),
      getLatestAlbums: vi
        .fn()
        .mockResolvedValue([{ id: "a1", name: "Album", platform: "jellyfin" }]),
      getFavoriteSongs: vi.fn().mockResolvedValue([]),
    } as unknown as MusicProvider;
  }

  function mount(config: BotConfig) {
    const netease = fakeProvider("netease");
    const jellyfin = jellyfinFake();
    const router = createMusicRouter(
      netease,
      fakeProvider("qq"),
      fakeProvider("bilibili"),
      pino({ level: "silent" }),
      undefined,
      config,
      fakeProvider("kugou"),
      fakeProvider("spotify"),
      jellyfin,
    );
    const app = express();
    app.use("/api/music", router);
    return { app, netease, jellyfin };
  }

  it("routes a platform-less /search to the default platform (netease)", async () => {
    const { app, netease, jellyfin } = mount(getDefaultConfig());
    const res = await request(app).get("/api/music/search?q=hello");
    expect(res.status).toBe(200);
    expect(netease.search).toHaveBeenCalledWith("hello", 20, 0);
    expect(jellyfin.search).not.toHaveBeenCalled();
  });

  it("rejects a disabled platform with 400 without calling its provider", async () => {
    // Default config leaves jellyfin (opt-in) disabled.
    const { app, jellyfin } = mount(getDefaultConfig());
    const res = await request(app).get("/api/music/search?q=hello&platform=jellyfin");
    expect(res.status).toBe(400);
    expect(jellyfin.search).not.toHaveBeenCalled();
  });

  it("allows an explicitly enabled jellyfin platform", async () => {
    const config = getDefaultConfig();
    config.enabledProviders = [...config.enabledProviders, "jellyfin"];
    const { app, jellyfin } = mount(config);
    const res = await request(app).get("/api/music/search?q=hello&platform=jellyfin");
    expect(res.status).toBe(200);
    expect(jellyfin.search).toHaveBeenCalledWith("hello", 20, 0);
  });

  it("GET /providers reports enabled sources and the default platform", async () => {
    const { app } = mount(getDefaultConfig());
    const res = await request(app).get("/api/music/providers");
    expect(res.status).toBe(200);
    expect(res.body.default).toBe("netease");
    expect(res.body.enabled).toContain("netease");
    expect(res.body.enabled).toContain("local"); // localAudioEnabled defaults on
    expect(res.body.enabled).not.toContain("jellyfin"); // opt-in, off by default
    expect(res.body.enabled).not.toContain("spotify"); // spotify.enabled defaults off
  });

  it("GET /providers reports a configured defaultPlatform override (#126)", async () => {
    const config = getDefaultConfig();
    config.defaultPlatform = "qq"; // operator prefers QQ over the priority order
    const { app } = mount(config);
    const res = await request(app).get("/api/music/providers");
    expect(res.status).toBe(200);
    expect(res.body.default).toBe("qq");
  });

  it("routes a platform-less /search to the configured defaultPlatform (#126)", async () => {
    const config = getDefaultConfig();
    config.defaultPlatform = "bilibili";
    const { app, netease } = mount(config);
    const res = await request(app).get("/api/music/search?q=hello");
    expect(res.status).toBe(200);
    // Default is now bilibili, so the netease provider must NOT be hit.
    expect(netease.search).not.toHaveBeenCalled();
  });

  /** Default config plus the opt-in jellyfin source enabled. */
  function configWithJellyfin() {
    const config = getDefaultConfig();
    config.enabledProviders = [...config.enabledProviders, "jellyfin"];
    return config;
  }

  it("GET /jellyfin/latest-albums returns provider data", async () => {
    const { app, jellyfin } = mount(configWithJellyfin());
    const res = await request(app).get("/api/music/jellyfin/latest-albums?limit=5");
    expect(res.status).toBe(200);
    expect(
      (jellyfin as unknown as { getLatestAlbums: ReturnType<typeof vi.fn> }).getLatestAlbums,
    ).toHaveBeenCalledWith(5);
    expect(res.body.albums).toHaveLength(1);
  });

  it("GET /jellyfin/latest-albums is 400 when jellyfin is disabled (the default)", async () => {
    const { app } = mount(getDefaultConfig());
    const res = await request(app).get("/api/music/jellyfin/latest-albums");
    expect(res.status).toBe(400);
  });

  it("GET /jellyfin/favorites denies unauthenticated/guest access", async () => {
    const { app } = mount(configWithJellyfin());
    const res = await request(app).get("/api/music/jellyfin/favorites");
    expect(res.status).toBe(401);
  });
});

it("exposes Subsonic search, artists, covers and recent albums only when enabled", async () => {
  const config = getDefaultConfig();
  const artist = { id: "artist/一", name: "Artist", platform: "subsonic", avatarUrl: "" };
  const song = { id: "track-1", platform: "subsonic", coverUrl: "/api/music/subsonic/cover?id=track-1" };
  const album = { id: "album/1", name: "Album", artist: "Artist", songCount: 1, platform: "subsonic", coverUrl: song.coverUrl };
  const latestAlbums = "/api/music/subsonic/latest-albums";
  const subsonic = Object.assign(fakeProvider("subsonic"), {
    getCover: vi.fn().mockResolvedValue({ data: Buffer.from("cover"), contentType: "image/png" }),
    getArtistDetail: vi.fn().mockResolvedValue(artist),
    getArtistSongs: vi.fn().mockResolvedValue([song]),
    getArtistAlbums: vi.fn().mockResolvedValue([]),
    getLatestAlbums: vi.fn().mockResolvedValue([album]),
  });
  vi.mocked(subsonic.search).mockResolvedValue({ ...empty, songs: [song], artists: [artist] } as SearchResult);
  const app = express();
  app.use("/api/music", createMusicRouter(
    fakeProvider("netease"), fakeProvider("qq"), fakeProvider("bilibili"), pino({ level: "silent" }),
    undefined, config, undefined, undefined, undefined, undefined, undefined, subsonic,
  ));

  const disabled = await request(app).get("/api/music/providers").expect(200);
  expect(disabled.body.enabled).not.toContain("subsonic");
  await request(app).get("/api/music/search?q=hello&platform=subsonic").expect(400);
  const artistUrl = `/api/music/artist/${encodeURIComponent(artist.id)}?platform=subsonic`;
  await request(app).get(artistUrl).expect(400);
  await request(app).get(song.coverUrl).expect(400);
  await request(app).get(latestAlbums).expect(400);
  await request(app).get("/api/music/search/all?q=hello").expect(200);
  expect(subsonic.search).not.toHaveBeenCalled();
  expect(subsonic.getArtistDetail).not.toHaveBeenCalled();
  expect(subsonic.getCover).not.toHaveBeenCalled();
  expect(subsonic.getLatestAlbums).not.toHaveBeenCalled();

  config.enabledProviders = ["subsonic"];
  await request(app).get("/api/music/providers").expect(200, { enabled: ["subsonic", "local"], default: "subsonic" });
  const search = await request(app).get("/api/music/search/all?q=hello").expect(200);
  expect(search.body).toMatchObject({ songs: [song], albums: [], playlists: [], artists: [artist] });
  expect(search.body.sources).toEqual([{
    platform: "subsonic", status: "success", elapsedMs: expect.any(Number),
    counts: { songs: 1, albums: 0, playlists: 0, artists: 1 },
  }]);
  await request(app).get(artistUrl).expect(200, { artist, songs: [song], albums: [] });
  expect(subsonic.getArtistDetail).toHaveBeenCalledWith(artist.id);
  await request(app).get(song.coverUrl).expect("Content-Type", /image\/png/).expect(200);
  expect(subsonic.getCover).toHaveBeenCalledWith("track-1");
  await request(app).get(`${latestAlbums}?limit=5`).expect(200, { albums: [album] });
  expect(subsonic.getLatestAlbums).toHaveBeenLastCalledWith(5);
  await request(app).get(`${latestAlbums}?limit=-5`).expect(200, { albums: [album] });
  expect(subsonic.getLatestAlbums).toHaveBeenLastCalledWith(undefined);
});

describe("music router POST /quality — persistence (#125)", () => {
  let tmpDir: string;
  let configPath: string;
  let config: BotConfig;
  let botDb: BotDatabase;
  let app: express.Express;
  let cookie: string;
  let providers: Record<string, MusicProvider>;
  let subsonic: SubsonicProvider;

  /** A provider whose in-memory quality is settable and readable, like the real
   *  ones. */
  function qualityProvider(platform: MusicProvider["platform"], initial: string): MusicProvider {
    let q = initial;
    return {
      platform,
      search: vi.fn().mockResolvedValue(empty),
      getQuality: vi.fn(() => q),
      setQuality: vi.fn((v: string) => { q = v; }),
    } as unknown as MusicProvider;
  }

  /** Jellyfin only accepts its own tiers (mirrors the real provider), so a
   *  broadcast of a foreign value is ignored — proving the snapshot captures each
   *  provider's ACTUAL post-apply state, not just the request value. */
  function jellyfinQualityProvider(): MusicProvider {
    let q = "direct";
    const tiers = new Set(["direct", "320", "192", "128"]);
    return {
      platform: "jellyfin",
      search: vi.fn().mockResolvedValue(empty),
      getQuality: vi.fn(() => q),
      setQuality: vi.fn((v: string) => { if (tiers.has(v)) q = v; }),
    } as unknown as MusicProvider;
  }

  beforeEach(async () => {
    botDb = createDatabase(":memory:");
    const users = createUserStore(botDb.db);
    const sessions = createSessionStore(botDb.db);
    const admin = await users.createUser("admin", "pw-admin", "admin");
    cookie = `${SESSION_COOKIE_NAME}=${sessions.createSession(admin.id).token}`;

    tmpDir = mkdtempSync(join(tmpdir(), "musicquality-"));
    configPath = join(tmpDir, "config.json");
    config = getDefaultConfig();
    subsonic = new SubsonicProvider(config.subsonic);

    providers = {
      netease: qualityProvider("netease", "exhigh"),
      qq: qualityProvider("qq", "exhigh"),
      bilibili: qualityProvider("bilibili", "high"),
      kugou: qualityProvider("kugou", "128"),
      jellyfin: jellyfinQualityProvider(),
    };

    app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api", createRequireAuth(sessions, createPermissionStore(botDb.db), () => getDefaultConfig().guestMode));
    app.use(
      "/api/music",
      createMusicRouter(
        providers.netease, providers.qq, providers.bilibili, pino({ level: "silent" }),
        undefined, config, providers.kugou, undefined, providers.jellyfin, configPath,
        undefined, subsonic,
      ),
    );
  });

  afterEach(() => {
    botDb.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("persists a platform-specific quality change to config.json", async () => {
    const res = await request(app)
      .post("/api/music/quality")
      .set("Cookie", cookie)
      .send({ platform: "netease", quality: "lossless" });
    expect(res.status).toBe(200);
    expect(providers.netease.setQuality).toHaveBeenCalledWith("lossless");
    // in-memory config mutated
    expect(config.audioQuality.netease).toBe("lossless");
    // written to disk + reload reflects it (survives a restart)
    const onDisk = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(onDisk.audioQuality.netease).toBe("lossless");
    expect(loadConfig(configPath).audioQuality.netease).toBe("lossless");
  });

  it("rejects an invalid Subsonic quality without applying or persisting it", async () => {
    config.enabledProviders.push("subsonic");
    const previous = { ...config.audioQuality };
    await request(app)
      .post("/api/music/quality")
      .set("Cookie", cookie)
      .send({ platform: "subsonic", quality: "128" })
      .expect(400, { error: "无效的 Subsonic 音质选项" });
    for (const provider of Object.values(providers)) expect(provider.setQuality).not.toHaveBeenCalled();
    expect(config.audioQuality).toEqual(previous);
    expect(existsSync(configPath)).toBe(false);
  });

  it("sets, persists and reads the Subsonic-specific quality", async () => {
    await request(app).post("/api/music/quality").set("Cookie", cookie)
      .send({ platform: "subsonic", quality: "higher" }).expect(400);
    expect(subsonic.getQuality()).toBe("direct");
    config.enabledProviders.push("subsonic");
    await request(app).post("/api/music/quality").set("Cookie", cookie)
      .send({ platform: "subsonic", quality: "higher" }).expect(200, { success: true, quality: "higher" });
    expect(subsonic.getQuality()).toBe("higher");
    expect(loadConfig(configPath).audioQuality.subsonic).toBe("higher");
    const response = await request(app).get("/api/music/quality").set("Cookie", cookie).expect(200);
    expect(response.body.subsonic).toBe("higher");
    for (const provider of Object.values(providers)) expect(provider.setQuality).not.toHaveBeenCalled();
  });

  it("snapshots each provider's post-apply quality on a broadcast change", async () => {
    const res = await request(app)
      .post("/api/music/quality")
      .set("Cookie", cookie)
      .send({ quality: "320" });
    expect(res.status).toBe(200);
    // Broadcast reached every provider…
    expect(providers.netease.setQuality).toHaveBeenCalledWith("320");
    expect(providers.jellyfin.setQuality).toHaveBeenCalledWith("320");
    // …and the snapshot reflects what each one actually accepted. Jellyfin's
    // "320" is a valid tier here, so it takes; a foreign value would be ignored.
    expect(config.audioQuality).toEqual({
      netease: "320",
      qq: "320",
      bilibili: "320",
      kugou: "320",
      jellyfin: "320",
      subsonic: "direct",
    });
  });

  it("preserves private library quality when changing online source quality", async () => {
    config.enabledProviders.push("subsonic");
    const res = await request(app)
      .post("/api/music/quality")
      .set("Cookie", cookie)
      .send({ quality: "lossless" });
    expect(res.status).toBe(200);
    // jellyfin rejects the NetEase-style value → stays at its default tier.
    expect(config.audioQuality.jellyfin).toBe("direct");
    expect(config.audioQuality.netease).toBe("lossless");
    expect(config.audioQuality.subsonic).toBe("direct");
    expect(subsonic.getQuality()).toBe("direct");
  });
});

// #149: video containers must survive the transport layer. Before this the
// express.raw type filter only matched audio/*, video/webm and
// application/octet-stream, so a browser-sent video/mp4 body was never parsed
// and the handler answered 400 "raw audio body is required".
describe("music router POST /local/upload — content types and size cap (#149)", () => {
  let app: express.Express;
  let config: BotConfig;
  let botDb: BotDatabase;
  let cookie: string;
  let uploadAudio: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    botDb = createDatabase(":memory:");
    const users = createUserStore(botDb.db);
    const sessions = createSessionStore(botDb.db);
    const admin = await users.createUser("admin", "pw-admin", "admin");
    cookie = `${SESSION_COOKIE_NAME}=${sessions.createSession(admin.id).token}`;

    uploadAudio = vi.fn(async (input: { originalName: string }) => ({
      id: "local-1", name: input.originalName, artist: "本地上传", album: "本地音乐",
      duration: 1, coverUrl: "", platform: "local",
    }));
    const local = { platform: "local", search: vi.fn().mockResolvedValue(empty), uploadAudio } as unknown as MusicProvider;

    config = getDefaultConfig();
    app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api", createRequireAuth(sessions, createPermissionStore(botDb.db), () => config.guestMode));
    app.use("/api/music", createMusicRouter(
      fakeProvider("netease"), fakeProvider("qq"), fakeProvider("bilibili"),
      pino({ level: "silent" }), local, config,
    ));
  });

  afterEach(() => botDb.close());

  const post = (contentType: string, body: Buffer, name = "clip.mp4") =>
    request(app)
      .post("/api/music/local/upload")
      .set("Cookie", cookie)
      .set("Content-Type", contentType)
      .set("X-Filename", encodeURIComponent(name))
      .send(body);

  it.each([
    { addToQueue: true, uploadLocalAudio: false, status: 403 },
    { addToQueue: false, uploadLocalAudio: false, status: 403 },
    { addToQueue: false, uploadLocalAudio: true, status: 200 },
    { addToQueue: true, uploadLocalAudio: true, status: 200 },
  ])("guest audio and video uploads with %o", async ({ addToQueue, uploadLocalAudio, status }) => {
    config.guestMode.enabled = true;
    Object.assign(config.guestMode.permissions, { addToQueue, uploadLocalAudio });
    cookie = `${SESSION_COOKIE_NAME}=${createSessionStore(botDb.db).createSession(GUEST_USER_ID).token}`;
    await post("audio/mpeg", Buffer.from("audio"), "song.mp3").expect(status);
    await post("video/mp4", Buffer.from("video")).expect(status);
    expect(uploadAudio).toHaveBeenCalledTimes(status === 200 ? 2 : 0);

    if (!uploadLocalAudio) {
      // The raw parser rejects unknown encodings with 415 if it runs before authorization.
      await post("audio/mpeg", Buffer.from("audio")).set("Content-Encoding", "invalid").expect(403);
    }
  });

  it("reports a disabled local source to guests and blocks even permitted uploads", async () => {
    config.guestMode.enabled = true;
    config.guestMode.permissions.uploadLocalAudio = true;
    config.localAudioEnabled = false;
    cookie = `${SESSION_COOKIE_NAME}=${createSessionStore(botDb.db).createSession(GUEST_USER_ID).token}`;
    const providers = await request(app).get("/api/music/providers").set("Cookie", cookie).expect(200);
    expect(providers.body.enabled).not.toContain("local");
    await post("video/mp4", Buffer.from("video")).set("Content-Encoding", "invalid").expect(403);
    expect(uploadAudio).not.toHaveBeenCalled();
  });

  it("still requires player.queue for members", async () => {
    const member = await createUserStore(botDb.db).createUser("user", "pw-member", "member");
    cookie = `${SESSION_COOKIE_NAME}=${createSessionStore(botDb.db).createSession(member.id).token}`;
    const permissions = createPermissionStore(botDb.db);
    permissions.setPermissions(member.id, { capabilities: ["player.control"], bots: "all" });
    await post("audio/mpeg", Buffer.from("audio")).expect(403);
    permissions.setPermissions(member.id, { capabilities: ["player.queue"], bots: "all" });
    await post("audio/mpeg", Buffer.from("audio")).expect(200);
    expect(uploadAudio).toHaveBeenCalledOnce();
  });

  it("accepts the video MIME types browsers actually send", async () => {
    // These are what Chrome/Firefox put on a File for .mp4/.mov/.avi/.mkv.
    for (const ct of ["video/mp4", "video/quicktime", "video/x-msvideo", "video/x-matroska", "video/webm"]) {
      uploadAudio.mockClear();
      const res = await post(ct, Buffer.from("fake video bytes"));
      expect(res.status, `content-type ${ct}`).toBe(200);
      expect(uploadAudio).toHaveBeenCalledOnce();
      expect(res.body.song.platform).toBe("local");
    }
  });

  it("still accepts audio and octet-stream bodies", async () => {
    for (const ct of ["audio/mpeg", "audio/flac", "application/octet-stream"]) {
      uploadAudio.mockClear();
      const res = await post(ct, Buffer.from("fake audio"), "tune.mp3");
      expect(res.status, `content-type ${ct}`).toBe(200);
      expect(uploadAudio).toHaveBeenCalledOnce();
    }
  });

  it("passes the decoded filename and the content type through to the provider", async () => {
    await post("video/mp4", Buffer.from("bytes"), "我的 视频.mp4");
    expect(uploadAudio).toHaveBeenCalledWith(
      expect.objectContaining({ originalName: "我的 视频.mp4", mimeType: "video/mp4" }),
    );
  });

  it("surfaces a provider rejection as a 400 with its message", async () => {
    uploadAudio.mockRejectedValueOnce(new Error("这个视频里没有音轨，无法播放"));
    const res = await post("video/mp4", Buffer.from("bytes"));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("这个视频里没有音轨，无法播放");
  });

  it("requires authentication", async () => {
    const res = await request(app)
      .post("/api/music/local/upload")
      .set("Content-Type", "video/mp4")
      .send(Buffer.from("bytes"));
    expect(res.status).toBe(401);
  });

  it("rejects an oversize body as JSON, not an HTML stack trace", async () => {
    // Same middleware the route mounts, built with a small limit so the test
    // does not have to allocate half a gigabyte to reach the cap.
    const tiny = express();
    const reached = vi.fn();
    tiny.post("/u", createLocalUploadBody("1kb"), (_req, res) => { reached(); res.json({ ok: true }); });

    const res = await request(tiny)
      .post("/u")
      .set("Content-Type", "video/mp4")
      .send(Buffer.alloc(4096, 1));

    expect(res.status).toBe(413);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body.error).toContain("文件太大");
    // The HTML default handler leaked absolute server paths and a stack.
    expect(res.text).not.toMatch(/node_modules|<\/pre>|at read/);
    expect(reached).not.toHaveBeenCalled();
  });

  it("lets a body under the cap through the same middleware", async () => {
    const tiny = express();
    tiny.post("/u", createLocalUploadBody("1kb"), (req, res) => {
      res.json({ bytes: (req.body as Buffer).length });
    });
    const res = await request(tiny)
      .post("/u")
      .set("Content-Type", "video/mp4")
      .send(Buffer.alloc(512, 1));
    expect(res.status).toBe(200);
    expect(res.body.bytes).toBe(512);
  });

  it("rejects local uploads when the feature is switched off", async () => {
    const off = getDefaultConfig();
    off.localAudioEnabled = false;
    const users = createUserStore(botDb.db);
    const sessions = createSessionStore(botDb.db);
    const a2 = await users.createUser("admin2", "pw-admin2", "admin");
    const c2 = `${SESSION_COOKIE_NAME}=${sessions.createSession(a2.id).token}`;
    const app2 = express();
    app2.use(cookieParser());
    app2.use("/api", createRequireAuth(sessions, createPermissionStore(botDb.db), () => getDefaultConfig().guestMode));
    app2.use("/api/music", createMusicRouter(
      fakeProvider("netease"), fakeProvider("qq"), fakeProvider("bilibili"),
      pino({ level: "silent" }),
      { platform: "local", search: vi.fn(), uploadAudio } as unknown as MusicProvider, off,
    ));
    const res = await request(app2)
      .post("/api/music/local/upload")
      .set("Cookie", c2)
      .set("Content-Type", "video/mp4")
      .send(Buffer.from("bytes"));
    expect(res.status).toBe(403);
    expect(uploadAudio).not.toHaveBeenCalled();
  });
});

describe("music router GET /bilibili/parts", () => {
  it("returns 400 when bvid is missing", async () => {
    const router = createMusicRouter(
      fakeProvider("netease"),
      fakeProvider("qq"),
      fakeProvider("bilibili"),
      pino({ level: "silent" })
    );
    const app = express();
    app.use("/api/music", router);

    const res = await request(app).get("/api/music/bilibili/parts");
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("bvid is required");
  });

  it("returns parts from bilibili provider when available", async () => {
    const mockBilibili = {
      platform: "bilibili" as const,
      search: vi.fn(),
      getVideoParts: vi.fn().mockResolvedValue({
        bvid: "BV1test",
        title: "多P视频测试",
        parts: [
          { part: 1, cid: 101, title: "P1", duration: 100 },
          { part: 2, cid: 102, title: "P2", duration: 200 },
        ],
      }),
    };
    const router = createMusicRouter(
      fakeProvider("netease"),
      fakeProvider("qq"),
      mockBilibili as unknown as MusicProvider,
      pino({ level: "silent" })
    );
    const app = express();
    app.use("/api/music", router);

    const res = await request(app).get("/api/music/bilibili/parts?bvid=BV1test");
    expect(res.status).toBe(200);
    expect(res.body.bvid).toBe("BV1test");
    expect(res.body.parts).toHaveLength(2);
    expect(mockBilibili.getVideoParts).toHaveBeenCalledWith("BV1test");
  });

  it("returns 404 when getVideoParts returns null", async () => {
    const mockBilibili = {
      platform: "bilibili" as const,
      search: vi.fn(),
      getVideoParts: vi.fn().mockResolvedValue(null),
    };
    const router = createMusicRouter(
      fakeProvider("netease"),
      fakeProvider("qq"),
      mockBilibili as unknown as MusicProvider,
      pino({ level: "silent" })
    );
    const app = express();
    app.use("/api/music", router);

    const res = await request(app).get("/api/music/bilibili/parts?bvid=BV1notfound");
    expect(res.status).toBe(404);
  });
});

describe("music router GET /artist/:id", () => {
  function artistProvider(overrides: Record<string, unknown> = {}): MusicProvider {
    return {
      platform: "netease",
      search: vi.fn().mockResolvedValue(empty),
      getArtistDetail: vi.fn().mockResolvedValue({
        id: "6452",
        name: "Adele",
        avatarUrl: "http://p/1.jpg",
        platform: "netease",
        description: "English singer",
      }),
      getArtistSongs: vi.fn().mockResolvedValue([
        { id: "1", name: "Hello", artist: "Adele", album: "25", duration: 295, coverUrl: "c", platform: "netease" },
      ]),
      getArtistAlbums: vi.fn().mockResolvedValue([
        { id: "a1", name: "25", artist: "Adele", coverUrl: "c", songCount: 11, platform: "netease" },
      ]),
      ...overrides,
    } as unknown as MusicProvider;
  }

  function mount(netease: MusicProvider, qq: MusicProvider = fakeProvider("qq")) {
    const app = express();
    app.use("/api/music", createMusicRouter(netease, qq, fakeProvider("bilibili"), pino({ level: "silent" })));
    return app;
  }

  it("returns artist detail, hot songs and albums for the requested platform", async () => {
    const netease = artistProvider();
    const res = await request(mount(netease)).get("/api/music/artist/6452?platform=netease");

    expect(res.status).toBe(200);
    expect(res.body.artist).toMatchObject({ id: "6452", name: "Adele", description: "English singer" });
    expect(res.body.songs).toHaveLength(1);
    expect(res.body.albums).toHaveLength(1);
    expect(netease.getArtistDetail).toHaveBeenCalledWith("6452");
    expect(netease.getArtistSongs).toHaveBeenCalledWith("6452");
    expect(netease.getArtistAlbums).toHaveBeenCalledWith("6452");
  });

  it("routes to the QQ provider when platform=qq", async () => {
    const qq = artistProvider({ platform: "qq" });
    const res = await request(mount(fakeProvider("netease"), qq)).get("/api/music/artist/abc?platform=qq");

    expect(res.status).toBe(200);
    expect(qq.getArtistDetail).toHaveBeenCalledWith("abc");
  });

  it("404s when the provider has no such artist", async () => {
    const netease = artistProvider({ getArtistDetail: vi.fn().mockResolvedValue(null) });
    const res = await request(mount(netease)).get("/api/music/artist/999");
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Artist not found");
  });

  it("501s when the provider does not support artists at all", async () => {
    const res = await request(mount(fakeProvider("netease"))).get("/api/music/artist/1");
    expect(res.status).toBe(501);
    expect(res.body.error).toBe("Not supported by this provider");
  });

  it("degrades each leg independently — a failing songs/albums call still returns the hero", async () => {
    const netease = artistProvider({
      getArtistSongs: vi.fn().mockRejectedValue(new Error("boom")),
      getArtistAlbums: vi.fn().mockRejectedValue(new Error("boom")),
    });
    const res = await request(mount(netease)).get("/api/music/artist/6452");

    expect(res.status).toBe(200);
    expect(res.body.artist.name).toBe("Adele");
    expect(res.body.songs).toEqual([]);
    expect(res.body.albums).toEqual([]);
  });

  it("tolerates a provider that only implements getArtistDetail", async () => {
    const netease = artistProvider({ getArtistSongs: undefined, getArtistAlbums: undefined });
    const res = await request(mount(netease)).get("/api/music/artist/6452");

    expect(res.status).toBe(200);
    expect(res.body.songs).toEqual([]);
    expect(res.body.albums).toEqual([]);
  });
});

describe("music router GET /search/all artist aggregation", () => {
  function searchProvider(platform: MusicProvider["platform"], artists: unknown[]): MusicProvider {
    return {
      platform,
      search: vi.fn().mockResolvedValue({ ...empty, artists }),
    } as unknown as MusicProvider;
  }

  it("merges artists from netease and qq and ignores sources without artists", async () => {
    const app = express();
    app.use(
      "/api/music",
      createMusicRouter(
        searchProvider("netease", [{ id: "1", name: "N", avatarUrl: "", platform: "netease" }]),
        searchProvider("qq", [{ id: "2", name: "Q", avatarUrl: "", platform: "qq" }]),
        fakeProvider("bilibili"),
        pino({ level: "silent" })
      )
    );

    const res = await request(app).get("/api/music/search/all?q=adele");
    expect(res.status).toBe(200);
    expect(res.body.artists).toEqual([
      { id: "1", name: "N", avatarUrl: "", platform: "netease" },
      { id: "2", name: "Q", avatarUrl: "", platform: "qq" },
    ]);
  });
});

describe("music router GET /search/all source outcomes", () => {
  function mount({ localAudioEnabled = false } = {}) {
    const netease = fakeProvider("netease");
    const qq = fakeProvider("qq");
    const bilibili = fakeProvider("bilibili");
    const local = fakeProvider("local");
    const config = getDefaultConfig();
    config.enabledProviders = ["netease", "qq"];
    config.localAudioEnabled = localAudioEnabled;
    const app = express();
    app.use("/api/music", createMusicRouter(netease, qq, bilibili, pino({ level: "silent" }), local, config));
    return { app, netease, qq, bilibili, local };
  }

  it("returns the legacy arrays and distinguishes an empty result from a failed source", async () => {
    const { app, qq, bilibili, local } = mount();
    const secret = "provider-private-cookie";
    vi.mocked(qq.search).mockRejectedValueOnce(new Error(secret));
    const res = await request(app).get("/api/music/search/all?q=hello").expect(200);
    const counts = { songs: 0, albums: 0, playlists: 0, artists: 0 };
    expect(res.body).toEqual({
      ...empty, artists: [], sources: [
        { platform: "netease", status: "success", elapsedMs: expect.any(Number), counts },
        { platform: "qq", status: "error", elapsedMs: expect.any(Number), counts },
      ],
    });
    expect(res.text).not.toContain(secret);
    expect(bilibili.search).not.toHaveBeenCalled();
    expect(local.search).not.toHaveBeenCalled();
  });

  it("runs only the specified enabled sources on retry", async () => {
    const { app, netease, qq, bilibili, local } = mount({ localAudioEnabled: true });
    const res = await request(app).get("/api/music/search/all?q=hello&sources=qq,bilibili,qq").expect(200);
    expect(res.body.sources.map((source: { platform: string }) => source.platform)).toEqual(["qq"]);
    expect(qq.search).toHaveBeenCalledTimes(1);
    expect(netease.search).not.toHaveBeenCalled();
    expect(bilibili.search).not.toHaveBeenCalled();
    expect(local.search).not.toHaveBeenCalled();
    await request(app).get("/api/music/search/all?q=hello&sources=spotify").expect(400);
    expect(qq.search).toHaveBeenCalledTimes(1);
  });

  it("returns settled results when another provider exceeds its deadline", async () => {
    const { app, netease, qq } = mount();
    const song = { id: "1", name: "Song", artist: "Artist", album: "", coverUrl: "", duration: 42, platform: "netease" } as const;
    vi.mocked(netease.search).mockResolvedValueOnce({ ...empty, songs: [song] });
    vi.mocked(qq.search).mockReturnValueOnce(new Promise(() => {}));
    const res = await request(app).get("/api/music/search/all?q=hello").expect(200);
    expect(res.body.songs).toEqual([song]);
    expect(res.body.sources).toMatchObject([
      { platform: "netease", status: "success", counts: { songs: 1 } },
      { platform: "qq", status: "timeout", counts: { songs: 0 } },
    ]);
    expect(res.body.sources[1].elapsedMs).toBeGreaterThan(res.body.sources[0].elapsedMs);
  }, 10_000);
});
