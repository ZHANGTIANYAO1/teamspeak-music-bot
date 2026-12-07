import { Router } from "express";
import type { ParamsDictionary } from "express-serve-static-core";
import type { MusicProvider } from "../../music/provider.js";
import type { QQMusicProvider } from "../../music/qq.js";
import { normalizeCookie } from "../../music/cookie-normalize.js";
import { musicRequestError } from "../../music/request-error.js";
import { YouTubeProvider } from "../../music/youtube.js";
import type { CookieStore } from "../../music/auth.js";
import type { Logger } from "../../logger.js";
import type { BotConfig, JellyfinConfig } from "../../data/config.js";
import { isProviderEnabled, mergeSubsonicConfig } from "../../data/config.js";
import type { SubsonicProvider } from "../../music/subsonic.js";
import type { BotDatabase } from "../../data/database.js";
import { requirePermission } from "../middleware/requirePermission.js";
import { requireNotGuest } from "../middleware/requireNotGuest.js";
import { resolveMusicCookie } from "./provider-scope.js";

export function createAuthRouter(
  neteaseProvider: MusicProvider,
  qqProvider: MusicProvider & Partial<Pick<QQMusicProvider, "managedSession">>,
  bilibiliProvider: MusicProvider,
  logger: Logger,
  cookieStore?: CookieStore,
  kugouProvider?: MusicProvider,
  spotifyProvider?: MusicProvider,
  jellyfinProvider?: MusicProvider,
  config?: BotConfig,
  // Per-user music accounts (#164 follow-up). Omitted by unit-test routers →
  // every caller keeps seeing the bot's shared login status.
  database?: BotDatabase,
  subsonicProvider?: Pick<SubsonicProvider, "getAuthStatus" | "testConnection">,
): Router {
  const router = Router();
  const qqSession = qqProvider.managedSession;
  // YouTube is auth-less; we only use this instance so /auth/status can
  // report whether yt-dlp is actually installed (loggedIn=false otherwise).
  const youtubeProvider: MusicProvider = new YouTubeProvider();

  function getProvider(platform?: string): MusicProvider {
    if (platform === "bilibili") return bilibiliProvider;
    if (platform === "youtube") return youtubeProvider;
    if (platform === "kugou" && kugouProvider) return kugouProvider;
    if (platform === "spotify" && spotifyProvider) return spotifyProvider;
    if (platform === "jellyfin" && jellyfinProvider) return jellyfinProvider;
    return platform === "qq" ? qqProvider : neteaseProvider;
  }

  router.get("/status", requireNotGuest, async (req, res) => {
    try {
      const platform = req.query.platform as string;
      if (platform === "subsonic") {
        const status = subsonicProvider && (!config || isProviderEnabled(config, platform))
          ? await subsonicProvider.getAuthStatus()
          : { loggedIn: false };
        res.json({ platform, ...status });
        return;
      }
      const provider = getProvider(platform);
      // Per-user accounts (#164 follow-up). Two different questions, two
      // different answers:
      //
      //   /api/auth/status      → "is the BOT's shared login alive?" This is the
      //                           admin console (Settings → 音乐平台), so an
      //                           admin always gets the shared status even if
      //                           they linked or were assigned a personal one.
      //   /api/me/music/status  → "which account does THIS user actually play
      //                           through?" (personal-music.ts) — that one does
      //                           report the personal/granted view.
      //
      // For a non-admin the shared nickname/avatar must never be returned: that
      // is exactly the leak this feature exists to close, so they get
      // loggedIn:false instead until they have an account of their own.
      const user = (req as { user?: { id?: string; role?: string } }).user;
      // A platform without per-account login support (spotify / jellyfin /
      // youtube) keeps reporting the shared status for everyone: the toggle only
      // governs sources that can actually build a per-user view.
      const perUser =
        config?.perUserMusicAccounts === true &&
        user?.role !== "admin" &&
        typeof provider.withCookie === "function";

      if (perUser) {
        const own = resolveMusicCookie(req, provider.platform, { database, config });
        if (own && typeof provider.withCookie === "function") {
          const view = provider.withCookie(own.cookie);
          const status = await view.getAuthStatus();
          res.json({
            platform: provider.platform,
            personal: true,
            source: own.source,
            // Admin-facing name for an assigned account; absent for self-linked.
            label: own.label,
            ...status,
          });
          return;
        }
        res.json({ platform: provider.platform, loggedIn: false, personal: true, source: "none" });
        return;
      }

      const status = await provider.getAuthStatus();
      logger.debug({ platform, loggedIn: status.loggedIn }, "Auth status check");
      const renewal = platform === "qq" ? qqSession?.getStatus() : undefined;
      res.json({ platform: provider.platform, source: "shared", ...status, ...renewal });
    } catch (err) {
      const error = musicRequestError(err);
      logger.error({ err: error }, "Auth status check failed");
      res.status(500).json({ error: error.message });
    }
  });

  router.post("/qrcode", requirePermission("platform.auth"), async (req, res) => {
    try {
      const { platform } = req.body;
      if (platform === "subsonic") {
        res.status(400).json({ error: "请在设置中配置 Subsonic 连接" });
        return;
      }
      const provider = getProvider(platform);
      const qr = await provider.getQrCode();
      logger.info({ platform }, "QR code generated");
      res.json(qr);
    } catch (err) {
      logger.error({ err }, "QR code generation failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  const requirePlatformAuth = requirePermission<ParamsDictionary>("platform.auth");
  router.get("/qrcode/status", requireNotGuest, (req, res, next) => {
    if (qqSession && req.query.platform === "qq") requirePlatformAuth(req, res, next);
    else next();
  }, async (req, res) => {
    try {
      const { key, platform } = req.query;
      if (platform === "subsonic") {
        res.json({ status: "expired" });
        return;
      }
      if (!key) {
        res.status(400).json({ error: "key is required" });
        return;
      }
      const provider = getProvider(platform as string);
      const status = await provider.checkQrCodeStatus(key as string);
      logger.info({ platform, status }, "QR status check");

      // When confirmed, persist cookie
      if (status === "confirmed" && !(platform === "qq" && qqSession)) {
        const cookie = provider.getCookie();
        const plat = (platform as string) === "bilibili" ? "bilibili" as const
          : (platform as string) === "kugou" ? "kugou" as const
          : (platform as string) === "qq" ? "qq" as const : "netease" as const;
        if (cookie && cookieStore) {
          cookieStore.save(plat, cookie);
          logger.info({ platform: plat }, "Cookie persisted to disk");
        }
      }

      res.json({ status });
    } catch (err) {
      logger.error({ err }, "QR status check failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/qq/refresh", requirePlatformAuth, async (_req, res) => {
    if (!qqSession) {
      res.status(404).json({ outcome: "disabled" });
      return;
    }
    const outcome = await qqSession.refresh();
    const status = outcome === "refreshed" ? 200
      : outcome === "cooldown" || outcome === "rate_limited" ? 429
      : outcome === "reauth_required" || outcome === "superseded" ? 409
      : outcome === "persist_failed" ? 503 : 502;
    res.status(status).json({ outcome, ...qqSession.getStatus() });
  });

  // Jellyfin has no QR/cookie flow — the connection is admin-configured. This
  // round-trips /System/Info so Settings can verify form values BEFORE saving.
  // Empty/missing credential fields fall back to the stored config, so a
  // masked (not re-entered) password still tests the live setup.
  router.post("/jellyfin/test", requirePermission("platform.auth"), async (req, res) => {
    const testable = jellyfinProvider as
      | (MusicProvider & {
          testConnection?: (
            candidate?: JellyfinConfig,
          ) => Promise<{ ok: boolean; serverName?: string; version?: string; error?: string }>;
        })
      | undefined;
    if (!testable?.testConnection) {
      res.status(501).json({ error: "Jellyfin provider not available" });
      return;
    }
    try {
      const body = (req.body ?? {}) as Partial<JellyfinConfig>;
      const stored = config?.jellyfin;
      const str = (v: unknown, fallback: string) =>
        typeof v === "string" && v.trim() !== "" ? v.trim() : fallback;
      const candidate: JellyfinConfig = {
        serverUrl: str(body.serverUrl, stored?.serverUrl ?? ""),
        authMode:
          body.authMode === "apikey" || body.authMode === "userpass"
            ? body.authMode
            : stored?.authMode ?? "userpass",
        username: str(body.username, stored?.username ?? ""),
        password: str(body.password, stored?.password ?? ""),
        apiKey: str(body.apiKey, stored?.apiKey ?? ""),
        userId: str(body.userId, stored?.userId ?? ""),
      };
      res.json(await testable.testConnection(candidate));
    } catch (err) {
      logger.error({ err }, "Jellyfin test connection failed");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/subsonic/test", requirePermission("bot.manage"), async (req, res) => {
    if (!subsonicProvider || !config) {
      res.status(501).json({ error: "Subsonic 音源未配置" });
      return;
    }
    const candidate = mergeSubsonicConfig(config.subsonic, req.body ?? {});
    res.json(await subsonicProvider.testConnection(candidate));
  });

  router.post("/sms/send", requirePermission("platform.auth"), async (req, res) => {
    try {
      const { phone } = req.body;
      if (!phone) {
        res.status(400).json({ error: "phone is required" });
        return;
      }
      if (!neteaseProvider.sendSmsCode) {
        res
          .status(400)
          .json({ error: "SMS login not supported for this platform" });
        return;
      }
      const success = await neteaseProvider.sendSmsCode(phone);
      res.json({ success });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/sms/verify", requirePermission("platform.auth"), async (req, res) => {
    try {
      const { phone, code } = req.body;
      if (!phone || !code) {
        res.status(400).json({ error: "phone and code are required" });
        return;
      }
      if (!neteaseProvider.loginWithSms) {
        res.status(400).json({ error: "SMS login not supported" });
        return;
      }
      const success = await neteaseProvider.loginWithSms(phone, code);
      if (success && cookieStore) {
        cookieStore.save("netease", neteaseProvider.getCookie());
      }
      res.json({ success });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/cookie", requirePermission("platform.auth"), (req, res) => {
    const { platform, cookie: raw } = req.body;
    const cookie = typeof raw === "string" ? normalizeCookie(raw) : "";
    if (!cookie) {
      res.status(400).json({ error: "cookie is required" });
      return;
    }
    // YouTube has no cookie concept — reject instead of falling through and
    // clobbering the NetEase cookie entry.
    if (platform === "youtube") {
      res
        .status(400)
        .json({ error: "YouTube does not use cookies (uses yt-dlp binary)" });
      return;
    }
    // Jellyfin auth is server-configured (Settings → connection card), not
    // cookie-based; falling through would clobber the NetEase cookie entry.
    if (platform === "jellyfin" || platform === "subsonic") {
      res
        .status(400)
        .json({ error: platform === "jellyfin"
          ? "Jellyfin 通过 Settings 配置连接，不支持手动 Cookie"
          : "请在设置中配置 Subsonic 连接" });
      return;
    }
    const provider = getProvider(platform);
    if (platform === "qq") {
      try {
        if (!qqSession) cookieStore?.save("qq", cookie);
        provider.setCookie(cookie);
        res.json({ success: true });
      } catch {
        logger.warn("Could not save imported QQ cookie");
        res.status(503).json({ error: "Could not save QQ cookie" });
      }
      return;
    }
    provider.setCookie(cookie);
    const plat = platform === "bilibili" ? "bilibili" as const
      : platform === "kugou" ? "kugou" as const
      : "netease" as const;
    if (cookieStore) {
      cookieStore.save(plat, cookie);
    }
    res.json({ success: true });
  });

  return router;
}
