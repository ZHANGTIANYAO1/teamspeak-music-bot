import { Router } from "express";
import { createRoomRouter } from "./room.js";
import { readRoomSettings } from "../../data/room-settings.js";
import type { BotManager } from "../../bot/manager.js";
import type { BotConfig, GuestModeConfig, SpotifyConfig, JellyfinConfig, SubsonicConfig, GateableProvider } from "../../data/config.js";
import { saveConfig, GATEABLE_PROVIDERS, isProviderEnabled, mergeSubsonicConfig, subsonicRestUrl } from "../../data/config.js";
import type { Logger } from "../../logger.js";
import type { BotDatabase } from "../../data/database.js";
import type { AvatarStore } from "../../data/avatars.js";
import { requirePermission, requireBotAccess } from "../middleware/requirePermission.js";
import { requireNotGuest } from "../middleware/requireNotGuest.js";
import { GUEST_PERMISSION_FLAGS } from "../../data/permissions.js";
import { sanitizePublicBaseUrl } from "../../ts-protocol/open-protocol.js";

export function createBotRouter(
  botManager: BotManager,
  config: BotConfig,
  configPath: string,
  logger: Logger,
  botDb: BotDatabase,
  avatarStore: AvatarStore,
  onGuestPolicyChanged?: (cfg: GuestModeConfig) => void,
  // I2: the single process-wide OAuth, so a UI-entered Client ID reaches the
  // live instance on save (no restart). Structural type = SpotifyOAuth.configure.
  spotifyOAuth?: { configure(clientId?: string, redirectUri?: string): void },
  // R2-4: the process-wide Web API SEARCH provider. Boot only wires creds when
  // spotify.enabled is already true, so a fresh install that enables Spotify via
  // Settings must push creds here too, or search stays empty until a restart.
  // Structural type = SpotifyProvider.setCreds.
  spotifyProvider?: { setCreds(clientId: string, clientSecret: string): void },
  // The live JellyfinProvider, so a Settings save re-points the connection
  // without a restart (configure() drops the cached token only when
  // credential-relevant fields actually changed). Structural type =
  // JellyfinProvider.configure.
  jellyfinProvider?: { configure(cfg: JellyfinConfig): void },
  subsonicProvider?: { configure(cfg: SubsonicConfig): void },
): Router {
  const router = Router();
  router.use(createRoomRouter(botManager, botDb, config));

  // Masked spotify view shared by the GET response and the POST echo. The raw
  // clientSecret is write-only and NEVER serialized — only whether one is stored.
  const maskedSpotify = () => ({
    enabled: config.spotify.enabled,
    backend: config.spotify.backend,
    clientId: config.spotify.clientId,
    deviceName: config.spotify.deviceName,
    bitrate: config.spotify.bitrate,
    hasClientSecret: config.spotify.clientSecret.length > 0,
  });

  // Masked jellyfin view: password and apiKey are write-only — only their
  // presence is reported (mirrors maskedSpotify's clientSecret handling).
  const maskedJellyfin = () => ({
    serverUrl: config.jellyfin.serverUrl,
    authMode: config.jellyfin.authMode,
    username: config.jellyfin.username,
    userId: config.jellyfin.userId,
    hasPassword: config.jellyfin.password.length > 0,
    hasApiKey: config.jellyfin.apiKey.length > 0,
  });
  const maskedSubsonic = () => ({
    serverUrl: config.subsonic.serverUrl,
    username: config.subsonic.username,
    hasPassword: config.subsonic.password.length > 0,
  });

  router.get("/", (req, res) => {
    const all = botManager.getAllBots().map((b) => b.getStatus());
    const u = req.user!;
    const bots =
      u.role === "admin" || u.bots === "all"
        ? all
        : all.filter((b) => u.bots instanceof Set && u.bots.has(b.id));
    res.json({ bots });
  });

  // GET /api/bot/settings — 读取全局 bot 行为设置
  // NOTE: must be registered before "/:id" so it isn't shadowed by the param route.
  router.get("/settings", requireNotGuest, (req, res) => {
    res.json({
      idleTimeoutMinutes: config.idleTimeoutMinutes ?? 0,
      autoPauseOnEmpty: config.autoPauseOnEmpty,
      voiceDucking: config.voiceDucking,
      localAudioEnabled: config.localAudioEnabled,
      savedQueuesEnabled: config.savedQueuesEnabled,
      perUserMusicAccounts: config.perUserMusicAccounts === true,
      playKeepsQueue: config.playKeepsQueue,
      // Silent re-resolve budget for a track whose URL came back empty.
      playUrlRetries: config.playUrlRetries ?? 0,
      adminGroups: config.adminGroups ?? [],
      guestMode: config.guestMode,
      spotify: maskedSpotify(),
      jellyfin: maskedJellyfin(),
      subsonic: req.user?.role === "admin" || req.user?.capabilities?.has("bot.manage")
        ? maskedSubsonic() : undefined,
      enabledProviders: config.enabledProviders,
      defaultPlatform: config.defaultPlatform,
      publicUrl: config.publicUrl ?? "",
    });
  });

  // POST /api/bot/settings — 保存全局 bot 行为设置 (gated: changing global bot
  // behavior is a bot.manage operation, consistent with PR #80's permission model)
  router.post("/settings", requirePermission("bot.manage"), (req, res) => {
    // Only admins can change guest policy or publicUrl. Reject mixed requests before applying any settings.
    if (
      (req.body?.guestMode !== undefined || req.body?.publicUrl !== undefined) &&
      req.user?.role !== "admin"
    ) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const hasPublicUrl = req.body?.publicUrl !== undefined;
    let nextPublicUrl = config.publicUrl ?? "";
    if (hasPublicUrl) {
      if (typeof req.body.publicUrl !== "string") {
        res.status(400).json({ error: "publicUrl must be a string" });
        return;
      }
      const trimmedPublicUrl = req.body.publicUrl.trim();
      if (trimmedPublicUrl.length === 0) {
        nextPublicUrl = "";
      } else {
        const sanitizedPublicUrl = sanitizePublicBaseUrl(trimmedPublicUrl);
        if (!sanitizedPublicUrl) {
          res.status(400).json({
            error: "请填写有效的 HTTP(S) 站点根地址（不含路径、参数或锚点），如 https://music.example.com",
          });
          return;
        }
        nextPublicUrl = sanitizedPublicUrl;
      }
    }

    const sub = req.body?.subsonic;
    const subsonic = sub && typeof sub === "object" && !Array.isArray(sub)
      ? mergeSubsonicConfig(config.subsonic, sub)
      : undefined;
    const ep = req.body?.enabledProviders;
    const wasSubsonicEnabled = isProviderEnabled(config, "subsonic");
    const subsonicEnabled = Array.isArray(ep) ? ep.includes("subsonic") : wasSubsonicEnabled;
    const connectionChanged = subsonic && (subsonic.serverUrl !== config.subsonic.serverUrl ||
      subsonic.username !== config.subsonic.username || subsonic.password !== config.subsonic.password);
    if (subsonic?.serverUrl && !subsonicRestUrl(subsonic.serverUrl)) {
      res.status(400).json({ error: "请输入有效的 Subsonic HTTP(S) 服务器地址" });
      return;
    }
    if (subsonicEnabled && (subsonic || !wasSubsonicEnabled)) {
      const connection = subsonic ?? config.subsonic;
      if (!subsonicRestUrl(connection.serverUrl) || !connection.username || !connection.password) {
        res.status(400).json({ error: "启用 Subsonic 需要服务器地址、用户名和密码" });
        return;
      }
    }

    const {
      idleTimeoutMinutes,
      autoPauseOnEmpty,
      localAudioEnabled,
      voiceDucking,
      guestMode,
      adminGroups,
      playUrlRetries,
      perUserMusicAccounts,
    } = req.body;

    const hasIdle = idleTimeoutMinutes !== undefined;
    if (hasIdle && (typeof idleTimeoutMinutes !== "number" || idleTimeoutMinutes < 0)) {
      res.status(400).json({ error: "idleTimeoutMinutes must be a non-negative number" });
      return;
    }

    const hasAutoPause = typeof autoPauseOnEmpty === "boolean";
    const hasLocalAudioEnabled = typeof localAudioEnabled === "boolean";
    // Retry budget is an integer 0..5; out-of-range is a client bug, not
    // something to silently clamp, so it 400s like the other numeric fields.
    const hasPlayUrlRetries = playUrlRetries !== undefined;
    if (
      hasPlayUrlRetries &&
      (typeof playUrlRetries !== "number" ||
        !Number.isInteger(playUrlRetries) ||
        playUrlRetries < 0 ||
        playUrlRetries > 5)
    ) {
      res.status(400).json({ error: "playUrlRetries must be an integer 0-5" });
      return;
    }

    const hasPerUserMusicAccounts = typeof perUserMusicAccounts === "boolean";
    if (hasPerUserMusicAccounts && req.user?.role !== "admin") {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    // Stage the whole request. A failed save must not grant guest access or
    // leave changes in memory for an unrelated save to persist later.
    const changes: Partial<BotConfig> = {};
    if (hasIdle) changes.idleTimeoutMinutes = idleTimeoutMinutes;
    if (hasAutoPause) changes.autoPauseOnEmpty = autoPauseOnEmpty;
    if (hasLocalAudioEnabled) changes.localAudioEnabled = localAudioEnabled;
    if (hasPlayUrlRetries) changes.playUrlRetries = playUrlRetries;
    if (hasPerUserMusicAccounts) changes.perUserMusicAccounts = perUserMusicAccounts;

    // Voice ducking is a partial settings block. Merge only known, strictly
    // valid fields so malformed JSON cannot replace the object or inject NaN /
    // out-of-range gain values into the live audio path.
    const nextVoiceDucking = { ...config.voiceDucking };
    const hasVoiceDucking =
      voiceDucking !== null &&
      typeof voiceDucking === "object" &&
      !Array.isArray(voiceDucking);
    if (hasVoiceDucking) {
      if (typeof voiceDucking.enabled === "boolean") {
        nextVoiceDucking.enabled = voiceDucking.enabled;
      }
      if (
        typeof voiceDucking.volumePercent === "number" &&
        Number.isFinite(voiceDucking.volumePercent) &&
        voiceDucking.volumePercent >= 0 &&
        voiceDucking.volumePercent <= 100
      ) {
        nextVoiceDucking.volumePercent = voiceDucking.volumePercent;
      }
    }

    // Saved-queues + play-keeps-queue toggles (default off). Both read live from
    // config by BotInstance / the saved-queues router, so no per-bot push needed;
    // only a literal boolean mutates the stored value (junk is ignored).
    if (typeof req.body.savedQueuesEnabled === "boolean") {
      changes.savedQueuesEnabled = req.body.savedQueuesEnabled;
    }
    if (typeof req.body.playKeepsQueue === "boolean") {
      changes.playKeepsQueue = req.body.playKeepsQueue;
    }

    const gm = { ...config.guestMode, permissions: { ...config.guestMode.permissions } };
    const hasGuestMode = guestMode !== undefined && guestMode !== null && typeof guestMode === "object";
    if (hasGuestMode) {
      if (typeof guestMode.enabled === "boolean") gm.enabled = guestMode.enabled;
      if (guestMode.bots === "all") {
        gm.bots = "all";
      } else if (Array.isArray(guestMode.bots)) {
        gm.bots = guestMode.bots.filter((id: unknown): id is string => typeof id === "string");
      }
      if (guestMode.permissions && typeof guestMode.permissions === "object") {
        for (const f of GUEST_PERMISSION_FLAGS) {
          if (typeof guestMode.permissions[f] === "boolean") {
            gm.permissions[f] = guestMode.permissions[f];
          } else if (f === "uploadLocalAudio" && Object.hasOwn(guestMode.permissions, f)) {
            // A malformed opt-in must fail closed, while an omitted flag is a partial edit.
            gm.permissions[f] = false;
          }
        }
      }
    }

    if (Array.isArray(adminGroups)) {
      changes.adminGroups = adminGroups.filter(
        (g: unknown): g is number =>
          typeof g === "number" && Number.isInteger(g) && g >= 0,
      );
    }

    // Partial-merge the spotify block (mirrors config.ts validation). Invalid
    // sub-fields are ignored rather than 400-ing the whole request. Omitting
    // `spotify` entirely leaves config.spotify untouched.
    const VALID_BACKENDS = ["auto", "go-librespot", "librespot"] as const;
    const VALID_BITRATES = [96, 160, 320];
    const nextSpotify = { ...config.spotify };
    const sp = req.body?.spotify;
    if (sp && typeof sp === "object") {
      const t = nextSpotify;
      if (typeof sp.enabled === "boolean") t.enabled = sp.enabled;
      if (typeof sp.backend === "string" && (VALID_BACKENDS as readonly string[]).includes(sp.backend)) {
        t.backend = sp.backend as SpotifyConfig["backend"];
      }
      if (typeof sp.clientId === "string") t.clientId = sp.clientId;
      // Secret is write-only + set-on-non-empty so a blank field never wipes it.
      if (typeof sp.clientSecret === "string" && sp.clientSecret.length > 0) {
        t.clientSecret = sp.clientSecret;
      }
      if (typeof sp.deviceName === "string" && sp.deviceName.trim().length > 0) {
        t.deviceName = sp.deviceName.trim();
      }
      if (typeof sp.bitrate === "number" && VALID_BITRATES.includes(sp.bitrate)) {
        t.bitrate = sp.bitrate;
      }
    }

    // Partial-merge the jellyfin block (same contract as spotify): invalid
    // sub-fields are ignored; password/apiKey are write-only and only stored
    // when non-empty so a blank (masked) field never wipes them.
    const nextJellyfin = { ...config.jellyfin };
    const jf = req.body?.jellyfin;
    if (jf && typeof jf === "object") {
      const t = nextJellyfin;
      if (typeof jf.serverUrl === "string") {
        t.serverUrl = jf.serverUrl.trim().replace(/\/+$/, "");
      }
      if (jf.authMode === "userpass" || jf.authMode === "apikey") t.authMode = jf.authMode;
      if (typeof jf.username === "string") t.username = jf.username;
      if (typeof jf.password === "string" && jf.password.length > 0) t.password = jf.password;
      if (typeof jf.apiKey === "string" && jf.apiKey.length > 0) t.apiKey = jf.apiKey;
      if (typeof jf.userId === "string") t.userId = jf.userId;
    }

    // enabledProviders: full replace, known providers only (mirrors loadConfig).
    // An empty array is a valid "all gateable sources off". NOTE: the NetEase/QQ
    // sidecar API servers are only started at boot, so newly enabling those two
    // still needs a restart; jellyfin and the rest take effect immediately.
    const enabledProviders = Array.isArray(ep)
      ? ep.filter((p: unknown): p is GateableProvider => (GATEABLE_PROVIDERS as readonly string[]).includes(p as string))
      : config.enabledProviders;

    // defaultPlatform (issue #126): the operator-chosen default source for
    // platform-less commands/REST/WebUI calls. Reconciled AFTER enabledProviders
    // so both are validated against the same (possibly updated) enabled list:
    //   1) Drop a stored default that the new enabledProviders no longer allows,
    //      keeping the persisted config consistent with loadConfig's invariant.
    //   2) Apply an explicit change — `null`/`""` clears it (back to priority
    //      order); a known+enabled provider sets it; anything else is ignored.
    let defaultPlatform = config.defaultPlatform && enabledProviders.includes(config.defaultPlatform)
      ? config.defaultPlatform : null;
    const dp = req.body.defaultPlatform;
    if (dp === null || dp === "") {
      defaultPlatform = null;
    } else if (typeof dp === "string" && enabledProviders.includes(dp as GateableProvider)) {
      defaultPlatform = dp as GateableProvider;
    }

    const prevPublicUrl = config.publicUrl ?? "";
    changes.enabledProviders = enabledProviders;
    changes.defaultPlatform = defaultPlatform;
    if (hasPublicUrl) changes.publicUrl = nextPublicUrl;
    if (subsonic) changes.subsonic = subsonic;
    try {
      saveConfig(configPath, {
        ...config, ...changes, guestMode: gm, voiceDucking: nextVoiceDucking,
        spotify: nextSpotify, jellyfin: nextJellyfin,
      });
    } catch (err) {
      logger.error({ err }, "Failed to save bot settings");
      res.status(500).json({ error: "Failed to save bot settings" });
      return;
    }

    // Existing bots and controllers retain references to these settings.
    // Subsonic uses a replacement object to detect a connection change.
    Object.assign(config, changes);
    const { permissions, ...policy } = gm;
    Object.assign(config.guestMode, policy);
    Object.assign(config.guestMode.permissions, permissions);
    Object.assign(config.voiceDucking, nextVoiceDucking);
    Object.assign(config.spotify, nextSpotify);
    Object.assign(config.jellyfin, nextJellyfin);
    if (connectionChanged || wasSubsonicEnabled !== subsonicEnabled) {
      subsonicProvider?.configure(config.subsonic);
    }

    // Hot-apply the (possibly re-pointed) Jellyfin connection to the live
    // provider — a Settings save must work without a restart.
    if (jf && typeof jf === "object") {
      jellyfinProvider?.configure(config.jellyfin);
    }

    // I2: only when the spotify block was present, push the (possibly UI-entered)
    // Client ID into the live process-wide OAuth so Connect works without a
    // restart. Empty clientId => undefined redirect => configure() disables OAuth.
    if (sp && typeof sp === "object") {
      const redirectUri = config.spotify.clientId
        ? `http://127.0.0.1:${config.webPort}/api/spotify/callback`
        : undefined;
      spotifyOAuth?.configure(config.spotify.clientId, redirectUri);
      // R2-4: also refresh the live Web API search provider so search/getAuthStatus
      // work without a restart. Uses the post-merge values so a masked/omitted
      // secret keeps the stored one. The secret is never logged.
      spotifyProvider?.setCreds(config.spotify.clientId, config.spotify.clientSecret);
    }

    // Guest-mode changed: tear down / re-scope in-flight guest WS sockets so a
    // disabled or narrowed scope takes effect immediately (matches requireAuth's
    // "disabling immediately invalidates in-flight guest sessions" invariant).
    if (hasGuestMode) {
      onGuestPolicyChanged?.(config.guestMode);
    }

    // 通知所有 bot 实例更新
    for (const bot of botManager.getAllBots()) {
      if (wasSubsonicEnabled && (!subsonicEnabled || connectionChanged)) bot.invalidateSubsonicPlayback();
      if (hasIdle) bot.updateIdleTimeout(config.idleTimeoutMinutes);
      if (hasAutoPause) bot.updateAutoPause(config.autoPauseOnEmpty);
      if (hasVoiceDucking) bot.updateVoiceDucking(config.voiceDucking);
      if (hasPublicUrl && nextPublicUrl !== prevPublicUrl) {
        bot.refreshOpenProtocol?.();
      }
      if (typeof req.body.savedQueuesEnabled === "boolean" || Array.isArray(req.body.enabledProviders) || hasLocalAudioEnabled || req.body.spotify) {
        bot.updateRoomSettings?.(readRoomSettings(botDb, bot.id));
      }
    }

    res.json({
      idleTimeoutMinutes: config.idleTimeoutMinutes ?? 0,
      autoPauseOnEmpty: config.autoPauseOnEmpty,
      voiceDucking: config.voiceDucking,
      localAudioEnabled: config.localAudioEnabled,
      savedQueuesEnabled: config.savedQueuesEnabled,
      perUserMusicAccounts: config.perUserMusicAccounts === true,
      playKeepsQueue: config.playKeepsQueue,
      // Silent re-resolve budget for a track whose URL came back empty.
      playUrlRetries: config.playUrlRetries ?? 0,
      adminGroups: config.adminGroups ?? [],
      guestMode: config.guestMode,
      spotify: maskedSpotify(),
      jellyfin: maskedJellyfin(),
      subsonic: maskedSubsonic(),
      enabledProviders: config.enabledProviders,
      defaultPlatform: config.defaultPlatform,
      publicUrl: config.publicUrl ?? "",
    });
  });

  router.get("/:id", requireBotAccess("id"), (req, res) => {
    const bot = botManager.getBot(req.params.id);
    if (!bot) {
      res.status(404).json({ error: "Bot not found" });
      return;
    }
    res.json(bot.getStatus());
  });

  // Get saved config for a bot
  router.get("/:id/config", requirePermission("bot.manage"), requireBotAccess("id"), (req, res) => {
    const saved = botManager.getBotConfig(req.params.id);
    if (!saved) {
      res.status(404).json({ error: "Bot config not found" });
      return;
    }
    // Never expose the TS identity / API key to the client; the edit form only
    // consumes channel/server passwords.
    const { ts6ApiKey: _ts6ApiKey, identity: _identity, ...safe } = saved as unknown as Record<string, unknown>;
    res.json(safe);
  });

  router.get("/:id/avatar", requirePermission("bot.manage"), requireBotAccess("id"), (req, res) => {
    const path = botDb.getCustomAvatarPath(req.params.id);
    if (!path) {
      res.status(404).end();
      return;
    }
    const buf = avatarStore.read(path);
    if (!buf) {
      res.status(404).end();
      return;
    }
    const ext = path.split(".").pop() ?? "";
    const mime = ext === "png"
      ? "image/png"
      : ext === "webp"
        ? "image/webp"
        : "image/jpeg";
    res.set("Content-Type", mime);
    res.set("Cache-Control", "no-cache");
    res.send(buf);
  });

  router.put("/:id/avatar", requirePermission("bot.manage"), requireBotAccess("id"), (req, res) => {
    const exists =
      botManager.getBot(req.params.id) ||
      botDb.getBotInstances().some((b) => b.id === req.params.id);
    if (!exists) {
      res.status(404).json({ error: "Bot not found" });
      return;
    }
    const { dataUrl } = req.body as { dataUrl?: string };
    if (typeof dataUrl !== "string") {
      res.status(400).json({ error: "dataUrl required" });
      return;
    }
    const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(dataUrl);
    if (!m) {
      res.status(400).json({ error: "dataUrl must be image/png|jpeg|webp base64" });
      return;
    }
    const mime = m[1] as string;
    const buf = Buffer.from(m[2] ?? "", "base64");
    if (buf.length === 0) {
      res.status(400).json({ error: "empty image" });
      return;
    }
    if (buf.length > 200 * 1024) {
      res.status(413).json({ error: "avatar exceeds 200KB limit" });
      return;
    }
    const rel = avatarStore.write(req.params.id, mime, buf);
    botDb.setCustomAvatarPath(req.params.id, rel);
    botManager.getBot(req.params.id)?.getProfileManager().setCustomAvatar(buf);
    res.json({ path: rel });
  });

  router.delete("/:id/avatar", requirePermission("bot.manage"), requireBotAccess("id"), (req, res) => {
    const path = botDb.getCustomAvatarPath(req.params.id);
    if (path) avatarStore.remove(path);
    botDb.setCustomAvatarPath(req.params.id, null);
    botManager.getBot(req.params.id)?.getProfileManager().setCustomAvatar(null);
    res.status(204).end();
  });

  router.post("/", requirePermission("bot.manage"), async (req, res) => {
    try {
      const {
        name,
        serverAddress,
        serverPort,
        nickname,
        defaultChannel,
        channelId,
        channelPassword,
        serverPassword,
        autoStart,
      } = req.body;
      if (!name || !serverAddress || !nickname) {
        res
          .status(400)
          .json({ error: "name, serverAddress, and nickname are required" });
        return;
      }
      const bot = await botManager.createBot({
        name,
        serverAddress,
        serverPort: serverPort ?? 9987,
        nickname,
        defaultChannel,
        channelId,
        channelPassword,
        serverPassword,
        autoStart: autoStart ?? false,
      });
      res.status(201).json(bot.getStatus());
    } catch (err) {
      logger.error({ err }, "Failed to create bot");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Update bot config (must be stopped first to apply connection changes)
  router.put("/:id", requirePermission("bot.manage"), requireBotAccess("id"), async (req, res) => {
    try {
      const bot = botManager.getBot(req.params.id);
      if (!bot) {
        res.status(404).json({ error: "Bot not found" });
        return;
      }
      const { name, serverAddress, serverPort, nickname, defaultChannel, channelId, channelPassword, serverPassword } = req.body;
      // Update in database
      botManager.updateBot(req.params.id, {
        name, serverAddress, serverPort, nickname, defaultChannel, channelId, channelPassword, serverPassword,
      });
      res.json({ success: true });
    } catch (err) {
      logger.error({ err }, "Failed to update bot");
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.delete("/:id", requirePermission("bot.manage"), requireBotAccess("id"), async (req, res) => {
    try {
      await botManager.removeBot(req.params.id);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/:id/start", requirePermission("bot.manage"), requireBotAccess("id"), async (req, res) => {
    try {
      await botManager.startBot(req.params.id);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post("/:id/stop", requirePermission("bot.manage"), requireBotAccess("id"), (req, res) => {
    try {
      botManager.stopBot(req.params.id);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  return router;
}
