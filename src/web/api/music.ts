import express, { Router, type Request, type Response } from "express";
import type { MusicProvider, Song, Album, SearchResult } from "../../music/provider.js";
import { musicRequestError } from "../../music/request-error.js";
import { YouTubeProvider } from "../../music/youtube.js";
import { isSubsonicQuality, type SubsonicProvider } from "../../music/subsonic.js";
import type { Logger } from "../../logger.js";
import { isProviderEnabled, defaultPlatform, saveConfig, type BotConfig } from "../../data/config.js";
import type { BotDatabase } from "../../data/database.js";
import { requirePermission } from "../middleware/requirePermission.js";
import { requireNotGuest } from "../middleware/requireNotGuest.js";
import { authorize } from "../middleware/authorize.js";
import { resolveProviderForRequest } from "./provider-scope.js";

/**
 * Body cap for a local upload. express.raw buffers the whole body in memory,
 * so this is also the peak RAM one upload can cost — raised from 200mb for
 * video (#149), which is far bigger than audio for the same song, but kept
 * well short of "any video file at all" for that reason. Only the audio track
 * survives to disk.
 */
export const LOCAL_UPLOAD_LIMIT = "500mb";

/**
 * Body parser for the local-upload route.
 *
 * `type` includes "video/*" (#149): the browser sends the File's own MIME
 * type, so an .mp4 arrives as video/mp4 and used to be rejected by this
 * filter before ever reaching the provider. Only the audio track is kept —
 * uploadAudio remuxes it out on the way in.
 *
 * express.raw hands an oversize body to the default error handler, which
 * answers with an HTML page carrying a stack trace and absolute server paths
 * (unless NODE_ENV=production, which this project never sets). Video makes
 * hitting the cap far more likely than audio did, so that one case is
 * translated into the same JSON shape the rest of this route returns. Any
 * other body-parser error is passed on untouched.
 *
 * Exported as a factory so tests can drive the identical path with a small
 * limit instead of allocating half a gigabyte.
 */
export function createLocalUploadBody(limit: string): express.RequestHandler {
  const raw = express.raw({
    type: ["audio/*", "video/*", "application/octet-stream"],
    limit,
  });
  return (req, res, next) => {
    raw(req, res, (err?: unknown) => {
      if (!err) {
        next();
        return;
      }
      const e = err as { type?: string; status?: number };
      if (e?.type === "entity.too.large" || e?.status === 413) {
        res.status(413).json({ error: `文件太大，单个文件上限 ${limit}` });
        return;
      }
      next(err);
    });
  };
}

const localUploadBody = createLocalUploadBody(LOCAL_UPLOAD_LIMIT);

export function createMusicRouter(
  neteaseProvider: MusicProvider,
  qqProvider: MusicProvider,
  bilibiliProvider: MusicProvider,
  logger: Logger,
  localProvider?: MusicProvider,
  config?: BotConfig,
  kugouProvider?: MusicProvider,
  spotifyProvider?: MusicProvider,
  jellyfinProvider?: MusicProvider,
  // When set (alongside config), a quality change is persisted to config.json so
  // it survives a restart (#125). Omitted by unit-test routers → no persistence.
  configPath?: string,
  // Per-user music accounts (#164 follow-up): when config.perUserMusicAccounts
  // is on, a request carrying a linked account reads through that account
  // instead of the bot's shared login. Omitted by unit-test routers → shared.
  database?: BotDatabase,
  subsonicProvider?: MusicProvider & Pick<SubsonicProvider, "getCover" | "getLatestAlbums">,
): Router {
  const router = Router();
  const youtubeProvider: MusicProvider = new YouTubeProvider();

  function isLocalAudioEnabled(): boolean {
    return config?.localAudioEnabled !== false;
  }

  function getProvider(platform?: string): MusicProvider {
    if (platform === "bilibili") return bilibiliProvider;
    if (platform === "youtube") return youtubeProvider;
    if (platform === "local" && localProvider) return localProvider;
    if (platform === "kugou" && kugouProvider) return kugouProvider;
    if (platform === "spotify" && spotifyProvider) return spotifyProvider;
    if (platform === "jellyfin" && jellyfinProvider) return jellyfinProvider;
    if (platform === "subsonic" && subsonicProvider) return subsonicProvider;
    return platform === "qq" ? qqProvider : neteaseProvider;
  }

  /**
   * Provider gating for user-supplied platform params. No platform → the
   * configured default (see defaultPlatform(); netease in the default config).
   * A disabled platform gets a friendly 400 and null back — the handler must
   * return immediately. Without a config (unit-test routers), everything
   * stays enabled.
   */
  function resolveProvider(
    platform: unknown,
    res: Response,
    req?: Request,
  ): MusicProvider | null {
    const requested = typeof platform === "string" && platform ? platform : undefined;
    const target = requested ?? (config ? defaultPlatform(config) : "netease");
    if (config ? !isProviderEnabled(config, target) : target === "subsonic") {
      res.status(400).json({ error: `音源未启用：${target} (provider disabled)` });
      return null;
    }
    if (target === "subsonic" && !subsonicProvider) {
      res.status(501).json({ error: "Subsonic 音源未配置" });
      return null;
    }
    // Per-user accounts: with the feature on, a user who linked their own
    // account reads search/playlists/lyrics/artists through THAT
    // login instead of the bot's shared one, so members stop seeing the
    // admin's library. Everyone else keeps the shared provider unchanged.
    return resolveProviderForRequest(req, target, getProvider(target), {
      database,
      config,
    });
  }

  router.post(
    "/local/upload",
    authorize({ capability: "player.queue", guestFlag: "addToQueue" }),
    (_req, res, next) => {
      if (!isLocalAudioEnabled()) {
        res.status(403).json({ error: "本地音频播放已关闭" });
        return;
      }
      next();
    },
    localUploadBody,
    async (req, res) => {
      try {
        if (!localProvider) {
          res.status(501).json({ error: "Local upload is not configured" });
          return;
        }
        const uploadCapable = localProvider as MusicProvider & {
          uploadAudio?: (input: { buffer: Buffer; originalName: string; mimeType?: string }) => Promise<unknown>;
        };
        if (typeof uploadCapable.uploadAudio !== "function") {
          res.status(501).json({ error: "Local upload is not supported" });
          return;
        }
        if (!Buffer.isBuffer(req.body)) {
          res.status(400).json({ error: "raw audio body is required" });
          return;
        }
        const headerName = req.header("x-filename") || req.header("x-file-name") || "audio";
        let originalName = headerName;
        try {
          originalName = decodeURIComponent(headerName);
        } catch {
          // Keep the raw header value if it is not URI encoded.
        }
        const song = await uploadCapable.uploadAudio({
          buffer: req.body,
          originalName,
          mimeType: req.header("content-type") || undefined,
        });
        res.json({ song });
      } catch (err) {
        logger.warn({ err }, "Local audio upload failed");
        res.status(400).json({ error: (err as Error).message });
      }
    },
  );

  router.get("/search", async (req, res) => {
    try {
      const { q, platform, limit, offset } = req.query;
      if (!q) {
        res.status(400).json({ error: "q (query) is required" });
        return;
      }
      if (platform === "local" && !isLocalAudioEnabled()) {
        res.json({ songs: [], playlists: [], albums: [] });
        return;
      }
      const provider = resolveProvider(platform, res, req);
      if (!provider) return;
      // Server-side pagination: offset lets the web load past the first page.
      // Clamp to >= 0 so a bad/negative value falls back to the first page.
      const parsedOffset = Math.max(0, parseInt(offset as string) || 0);
      const result = await provider.search(
        q as string,
        parseInt(limit as string) || 20,
        parsedOffset
      );
      res.json(result);
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Search failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/search/all", async (req, res) => {
    try {
      const { q, limit } = req.query;
      if (!q) {
        res.status(400).json({ error: "q (query) is required" });
        return;
      }
      const parsedLimit = parseInt(limit as string) || 20;
      // Spotify is intentionally EXCLUDED from unified /search/all in Stage 1:
      // its tracks are metadata-only (not yet playable) until the librespot audio
      // backend lands (Stage 2/3), so surfacing them in the default all-sources
      // view would only yield results that get skipped. Spotify search remains
      // available from its own tab via /search?platform=spotify.
      // Provider gating (#enabledProviders): disabled sources are skipped, not
      // searched. Jellyfin (an opt-in source) leads the merged results when
      // enabled — a self-hosted library match is almost always the wanted one.
      const enabled = (p: string) => config ? isProviderEnabled(config, p) : p !== "subsonic";
      const none: SearchResult = { songs: [], albums: [], playlists: [] };
      // Unified search hits every source at once, so each one has to be scoped
      // individually — otherwise a member with their own linked account would
      // still get the admin's results merged in from the other platforms.
      // Local audio and Jellyfin have no per-account login, so they stay shared.
      const scope = { database, config };
      const nProvider = resolveProviderForRequest(req, "netease", neteaseProvider, scope);
      const qProvider = resolveProviderForRequest(req, "qq", qqProvider, scope);
      const bProvider = resolveProviderForRequest(req, "bilibili", bilibiliProvider, scope);
      const kProvider = kugouProvider
        ? resolveProviderForRequest(req, "kugou", kugouProvider, scope)
        : kugouProvider;
      const [jellyfinResult, subsonicResult, neteaseResult, qqResult, bilibiliResult, localResult, kugouResult] = await Promise.allSettled([
        jellyfinProvider && enabled("jellyfin") ? jellyfinProvider.search(q as string, parsedLimit) : Promise.resolve(none),
        subsonicProvider && enabled("subsonic") ? subsonicProvider.search(q as string, parsedLimit) : Promise.resolve(none),
        enabled("netease") ? nProvider.search(q as string, parsedLimit) : Promise.resolve(none),
        enabled("qq") ? qProvider.search(q as string, parsedLimit) : Promise.resolve(none),
        enabled("bilibili") ? bProvider.search(q as string, parsedLimit) : Promise.resolve(none),
        localProvider && isLocalAudioEnabled() ? localProvider.search(q as string, parsedLimit) : Promise.resolve(none),
        kProvider && enabled("kugou") ? kProvider.search(q as string, parsedLimit) : Promise.resolve(none),
      ]);

      const songs = [
        ...(jellyfinResult.status === "fulfilled" ? jellyfinResult.value.songs : []),
        ...(subsonicResult.status === "fulfilled" ? subsonicResult.value.songs : []),
        ...(neteaseResult.status === "fulfilled" ? neteaseResult.value.songs : []),
        ...(qqResult.status === "fulfilled" ? qqResult.value.songs : []),
        ...(bilibiliResult.status === "fulfilled" ? bilibiliResult.value.songs : []),
        ...(localResult.status === "fulfilled" ? localResult.value.songs : []),
        ...(kugouResult.status === "fulfilled" ? kugouResult.value.songs : []),
      ];
      const albums = [
        ...(jellyfinResult.status === "fulfilled" ? jellyfinResult.value.albums : []),
        ...(subsonicResult.status === "fulfilled" ? subsonicResult.value.albums : []),
        ...(neteaseResult.status === "fulfilled" ? neteaseResult.value.albums : []),
        ...(qqResult.status === "fulfilled" ? qqResult.value.albums : []),
      ];
      const playlists = [
        ...(jellyfinResult.status === "fulfilled" ? jellyfinResult.value.playlists : []),
        ...(subsonicResult.status === "fulfilled" ? subsonicResult.value.playlists : []),
        ...(neteaseResult.status === "fulfilled" ? neteaseResult.value.playlists : []),
        ...(qqResult.status === "fulfilled" ? qqResult.value.playlists : []),
      ];
      const artists = [
        ...(subsonicResult.status === "fulfilled" ? subsonicResult.value.artists ?? [] : []),
        ...(neteaseResult.status === "fulfilled" ? neteaseResult.value.artists ?? [] : []),
        ...(qqResult.status === "fulfilled" ? qqResult.value.artists ?? [] : []),
      ];

      res.json({ songs, albums, playlists, artists });
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Unified search failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/song/:id", async (req, res) => {
    try {
      if (req.query.platform === "local" && !isLocalAudioEnabled()) {
        res.status(403).json({ error: "本地音频播放已关闭" });
        return;
      }
      const provider = resolveProvider(req.query.platform, res, req);
      if (!provider) return;
      const song = await provider.getSongDetail(req.params.id);
      if (!song) {
        res.status(404).json({ error: "Song not found" });
        return;
      }
      res.json(song);
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/playlist/:id", async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res, req);
      if (!provider) return;
      const songs = await provider.getPlaylistSongs(req.params.id);
      res.json({ songs });
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/recommend/playlists", async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res, req);
      if (!provider) return;
      const playlists = await provider.getRecommendPlaylists();
      res.json({ playlists });
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/album/:id", async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res, req);
      if (!provider) return;
      const songs = await provider.getAlbumSongs(req.params.id);
      res.json({ songs });
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/lyrics/:id", async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res, req);
      if (!provider) return;
      const lyrics = await provider.getLyrics(req.params.id);
      res.json({ lyrics });
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/artist/:id", async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res, req);
      if (!provider) return;
      if (!provider.getArtistDetail) {
        res.status(501).json({ error: "Not supported by this provider" });
        return;
      }
      // Each piece degrades independently: a source that cannot list albums (or
      // a transient upstream failure) must not take the hero or the songs down
      // with it, so every call falls back to an empty value.
      const [artist, songs, albums] = await Promise.all([
        provider.getArtistDetail(req.params.id).catch(() => null),
        provider.getArtistSongs
          ? provider.getArtistSongs(req.params.id).catch(() => [] as Song[])
          : Promise.resolve([] as Song[]),
        provider.getArtistAlbums
          ? provider.getArtistAlbums(req.params.id).catch(() => [] as Album[])
          : Promise.resolve([] as Album[]),
      ]);
      if (!artist) {
        res.status(404).json({ error: "Artist not found" });
        return;
      }
      res.json({ artist, songs, albums });
    } catch (err) {
      res.status(500).json({ error: musicRequestError(err).message });
    }
  });

  router.get("/recommend/songs", requireNotGuest, async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res, req);
      if (!provider) return;
      if (!provider.getDailyRecommendSongs) {
        res.status(501).json({ error: "Not supported by this provider" });
        return;
      }
      const songs = await provider.getDailyRecommendSongs();
      res.json({ songs });
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Get daily recommend songs failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/personal/fm", requireNotGuest, async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res, req);
      if (!provider) return;
      if (!provider.getPersonalFm) {
        res.status(501).json({ error: "Not supported by this provider" });
        return;
      }
      const songs = await provider.getPersonalFm();
      res.json({ songs });
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Get personal FM failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/user/playlists", requireNotGuest, async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res, req);
      if (!provider) return;
      if (!provider.getUserPlaylists) {
        res.status(501).json({ error: "Not supported by this provider" });
        return;
      }
      const playlists = await provider.getUserPlaylists();
      res.json({ playlists });
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Get user playlists failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.get("/playlist/:id/detail", async (req, res) => {
    try {
      const provider = resolveProvider(req.query.platform, res, req);
      if (!provider) return;
      if (!provider.getPlaylistDetail) {
        res.status(501).json({ error: "Not supported by this provider" });
        return;
      }
      const detail = await provider.getPlaylistDetail(req.params.id);
      if (!detail) {
        res.status(404).json({ error: "Playlist not found" });
        return;
      }
      res.json({ playlist: detail });
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Get playlist detail failed");
      res.status(500).json({ error: error.message });
    }
  });

  // B站热门视频
  router.get("/bilibili/popular", async (req, res) => {
    try {
      const provider = bilibiliProvider as any;
      if (provider.getPopularVideos) {
        const limit = parseInt(req.query.limit as string) || 20;
        const songs = await provider.getPopularVideos(limit);
        res.json({ songs });
      } else {
        res.json({ songs: [] });
      }
    } catch (err) {
      logger.error({ err }, "Get bilibili popular failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // B站分P列表查询
  router.get("/bilibili/parts", async (req, res) => {
    try {
      const bvid = (req.query.bvid as string)?.trim();
      if (!bvid) {
        res.status(400).json({ error: "bvid is required" });
        return;
      }
      const provider = bilibiliProvider as any;
      if (typeof provider.getVideoParts === "function") {
        const result = await provider.getVideoParts(bvid);
        if (!result) {
          res.status(404).json({ error: "Video not found" });
          return;
        }
        res.json(result);
      } else {
        res.status(501).json({ error: "Not supported" });
      }
    } catch (err) {
      logger.error({ err }, "Get bilibili parts failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Enabled sources + default platform, for the web UI (source tabs, default
  // search/playback source). Without a config (unit-test routers) everything
  // reports enabled with the legacy netease default.
  router.get("/providers", (_req, res) => {
    const ALL_PLATFORMS = [
      "jellyfin",
      "subsonic",
      "netease",
      "qq",
      "bilibili",
      "youtube",
      "kugou",
      "spotify",
      "local",
    ];
    res.json({
      enabled: ALL_PLATFORMS.filter((p) => (p !== "subsonic" || (subsonicProvider && config)) && (!config || isProviderEnabled(config, p))),
      default: config ? defaultPlatform(config) : "netease",
    });
  });

  router.get("/subsonic/latest-albums", async (req, res) => {
    if (!resolveProvider("subsonic", res, req) || !subsonicProvider) return;
    const requested = typeof req.query.limit === "string" ? Number(req.query.limit) : NaN;
    const limit = Number.isSafeInteger(requested) && requested > 0 ? requested : undefined;
    try {
      res.json({ albums: await subsonicProvider.getLatestAlbums(limit) });
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Subsonic latest albums failed");
      res.status(502).json({ error: error.message });
    }
  });

  router.get("/subsonic/cover", async (req, res) => {
    if (!resolveProvider("subsonic", res, req) || !subsonicProvider) return;
    if (typeof req.query.id !== "string") {
      res.sendStatus(400);
      return;
    }
    try {
      const cover = await subsonicProvider.getCover(req.query.id);
      if (!cover) {
        res.sendStatus(404);
        return;
      }
      res.set("Cache-Control", "private, max-age=300").type(cover.contentType).send(cover.data);
    } catch {
      res.sendStatus(502);
    }
  });

  // ─── Jellyfin home-page data ───────────────────────────────────────────
  // The concrete JellyfinProvider surface these endpoints consume; the router
  // only knows the MusicProvider interface, so narrow structurally (same
  // pattern as localProvider.uploadAudio above).
  type JellyfinHomeProvider = MusicProvider & {
    getLatestAlbums?: (limit?: number) => Promise<Album[]>;
    getMostPlayed?: (limit?: number) => Promise<Song[]>;
    getFavoriteSongs?: (limit?: number) => Promise<Song[]>;
    getGenres?: (limit?: number) => Promise<{ id: string; name: string }[]>;
    getGenreSongs?: (genreId: string, limit?: number) => Promise<Song[]>;
  };
  const jellyfinHome = jellyfinProvider as JellyfinHomeProvider | undefined;

  /** 501 when no provider is wired, 400 when the source is disabled. */
  function jellyfinOrReject(res: Response): JellyfinHomeProvider | null {
    if (!jellyfinHome) {
      res.status(501).json({ error: "Jellyfin provider not configured" });
      return null;
    }
    if (config && !isProviderEnabled(config, "jellyfin")) {
      res.status(400).json({ error: "音源未启用：jellyfin (provider disabled)" });
      return null;
    }
    return jellyfinHome;
  }

  router.get("/jellyfin/latest-albums", async (req, res) => {
    try {
      const p = jellyfinOrReject(res);
      if (!p) return;
      const limit = parseInt(req.query.limit as string) || 12;
      res.json({ albums: (await p.getLatestAlbums?.(limit)) ?? [] });
    } catch (err) {
      logger.error({ err }, "Jellyfin latest albums failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get("/jellyfin/most-played", async (req, res) => {
    try {
      const p = jellyfinOrReject(res);
      if (!p) return;
      const limit = parseInt(req.query.limit as string) || 12;
      res.json({ songs: (await p.getMostPlayed?.(limit)) ?? [] });
    } catch (err) {
      logger.error({ err }, "Jellyfin most played failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Favorites are account-level data — guests don't get them (matches the
  // requireNotGuest gate on /user/playlists).
  router.get("/jellyfin/favorites", requireNotGuest, async (req, res) => {
    try {
      const p = jellyfinOrReject(res);
      if (!p) return;
      const limit = parseInt(req.query.limit as string) || 100;
      res.json({ songs: (await p.getFavoriteSongs?.(limit)) ?? [] });
    } catch (err) {
      logger.error({ err }, "Jellyfin favorites failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get("/jellyfin/genres", async (req, res) => {
    try {
      const p = jellyfinOrReject(res);
      if (!p) return;
      const limit = parseInt(req.query.limit as string) || 30;
      res.json({ genres: (await p.getGenres?.(limit)) ?? [] });
    } catch (err) {
      logger.error({ err }, "Jellyfin genres failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.get("/jellyfin/genre/:id/songs", async (req, res) => {
    try {
      const p = jellyfinOrReject(res);
      if (!p) return;
      const limit = parseInt(req.query.limit as string) || 100;
      res.json({ songs: (await p.getGenreSongs?.(req.params.id, limit)) ?? [] });
    } catch (err) {
      logger.error({ err }, "Jellyfin genre songs failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Get current quality
  router.get("/quality", requireNotGuest, (_req, res) => {
    res.json({
      netease: neteaseProvider.getQuality(),
      qq: qqProvider.getQuality(),
      bilibili: bilibiliProvider.getQuality(),
      local: localProvider?.getQuality() ?? "original",
      kugou: kugouProvider?.getQuality() ?? "128",
      spotify: spotifyProvider?.getQuality() ?? "320",
      jellyfin: jellyfinProvider?.getQuality() ?? "direct",
      subsonic: subsonicProvider?.getQuality() ?? config?.audioQuality.subsonic ?? "direct",
    });
  });

  // Set quality
  router.post("/quality", requirePermission("quality"), (req, res) => {
    const { quality, platform } = req.body;
    if (platform === "subsonic") {
      if (!config || !isProviderEnabled(config, platform)) {
        res.status(400).json({ error: "Subsonic 音源未启用" });
        return;
      }
      if (!isSubsonicQuality(quality)) {
        res.status(400).json({ error: "无效的 Subsonic 音质选项" });
        return;
      }
      if (!subsonicProvider) {
        res.status(501).json({ error: "Subsonic 音源未配置" });
        return;
      }
    }
    if (!quality) {
      res.status(400).json({ error: "quality is required" });
      return;
    }
    if (!platform || platform === "netease") {
      neteaseProvider.setQuality(quality);
    }
    if (!platform || platform === "qq") {
      qqProvider.setQuality(quality);
    }
    if (!platform || platform === "bilibili") {
      bilibiliProvider.setQuality(quality);
    }
    if ((!platform || platform === "kugou") && kugouProvider) {
      kugouProvider.setQuality(quality);
    }
    if ((!platform || platform === "spotify") && spotifyProvider) {
      spotifyProvider.setQuality(quality);
    }
    // Safe in the platform-less broadcast: JellyfinProvider.setQuality ignores
    // values outside its own tier list (direct/320/192/128).
    if ((!platform || platform === "jellyfin") && jellyfinProvider) {
      jellyfinProvider.setQuality(quality);
    }
    // Online-source quality changes must not override a private server's
    // direct-stream setting or opt it into transcoding.
    if (platform === "subsonic") {
      subsonicProvider?.setQuality(quality);
    }

    // Persist the (post-apply) per-provider quality so it survives a restart
    // (#125). Snapshotting each provider's getQuality() AFTER setQuality captures
    // exactly what each one accepted (jellyfin ignores foreign tiers, kugou maps
    // aliases), so replaying these on startup reproduces this state faithfully.
    if (config && configPath) {
      config.audioQuality = {
        netease: neteaseProvider.getQuality(),
        qq: qqProvider.getQuality(),
        bilibili: bilibiliProvider.getQuality(),
        kugou: kugouProvider?.getQuality() ?? config.audioQuality.kugou,
        jellyfin: jellyfinProvider?.getQuality() ?? config.audioQuality.jellyfin,
        subsonic: subsonicProvider?.getQuality() ?? config.audioQuality.subsonic,
      };
      try {
        saveConfig(configPath, config);
      } catch (err) {
        logger.warn({ err }, "Failed to persist audio quality");
      }
    }

    logger.info({ quality, platform }, "Audio quality changed");
    res.json({ success: true, quality });
  });

  return router;
}
