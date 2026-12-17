import { Router } from "express";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getFfmpegCommand } from "../../audio/player.js";
import type { BotManager } from "../../bot/manager.js";
import { isProviderEnabled, type BotConfig } from "../../data/config.js";
import { SHARED_QUEUE_OWNER, type BotDatabase } from "../../data/database.js";
import { readRoomSettings, saveRoomSettings } from "../../data/room-settings.js";
import { APP_VERSION } from "../../version.js";
import { requireAdmin } from "../middleware/requireAdmin.js";
import { requireNotGuest } from "../middleware/requireNotGuest.js";
import { evaluateRule, saveRule, savedRules, validateRule } from "../../data/smart-playlists.js";
import { requirePermission, requireBotAccess } from "../middleware/requirePermission.js";

let checking: Promise<boolean> | undefined;
function checkFfmpeg() {
  checking ??= promisify(execFile)(getFfmpegCommand(), ["-version"], { timeout: 3000, windowsHide: true })
    .then(() => true, () => false)
    .finally(() => { checking = undefined; });
  return checking;
}

export function createRoomRouter(manager: BotManager, database: BotDatabase, config: BotConfig) {
  const router = Router();
  router.use("/:id/room", requireBotAccess("id"), (req, res, next) => {
    if (!manager.getBot(req.params.id)) { res.status(404).json({ error: "机器人未加载" }); return; }
    next();
  });

  const room = (id: string) => ({
    settings: readRoomSettings(database, id),
    savedQueuesEnabled: config.savedQueuesEnabled,
    queues: config.savedQueuesEnabled
      ? database.listSavedQueues(SHARED_QUEUE_OWNER, false).map(({ id, name, songCount }) => ({ id, name, songCount }))
      : [],
  });

  router.get("/:id/room", requirePermission("bot.manage"), (req, res) => {
    res.json(room(req.params.id));
  });
  router.put("/:id/room", requirePermission("bot.manage"), (req, res) => {
    const settings = saveRoomSettings(database, req.params.id, req.body, config.savedQueuesEnabled);
    if (!settings) { res.status(400).json({ error: "设置无效，请确认已开启保存清单并选择有效的共享清单" }); return; }
    const bot = manager.getBot(req.params.id)!;
    bot.updateRoomSettings(settings);
    res.json(room(req.params.id));
  });

  router.get("/:id/room/diagnostics", requireAdmin, async (req, res) => {
    const ffmpegAvailable = await checkFfmpeg();
    const bot = manager.getBot(String(req.params.id));
    if (!bot) { res.sendStatus(404); return; }
    const { connected, playing, paused, volume, queueSize } = bot.getStatus();
    const report = bot.listening.snapshot();
    const sourceEnabled = report.source.platform ? isProviderEnabled(config, report.source.platform) : null;
    // Explicit allowlist. Do not send BotStatus (includes currentSong) or raw FFmpeg/TS errors.
    res.set("Cache-Control", "no-store").json({
      version: APP_VERSION, checkedAt: new Date().toISOString(),
      connected, playing, paused, volume, queueSize, ffmpegAvailable,
      encryptedVoice: process.env.TEAMSPEAK_ENCRYPTED_VOICE === "1",
      sourceEnabled, ...report,
    });
  });

  router.post("/:id/room/test-tone", requireAdmin, async (req, res) => {
    if (req.body?.confirmed !== true) { res.status(400).json({ error: "请确认在频道中播放试音" }); return; }
    const bot = manager.getBot(String(req.params.id))!;
    const result = await bot.testTone();
    res.status(result === "sent" ? 200 : 409).json({ result });
  });

  router.get("/:id/room/recap", (req, res) => {
    const bot = manager.getBot(req.params.id)!;
    res.set("Cache-Control", "no-store").json({ entries: bot.listening.recap() });
  });
  router.use("/:id/room/smart", requireNotGuest);
  router.get("/:id/room/smart", (req, res) => {
    const { id } = req.params;
    res.json({
      rules: savedRules(database, id, req.user!.id),
      shared: room(id).queues,
      subsonic: isProviderEnabled(config, "subsonic"),
    });
  });
  router.put("/:id/room/smart", (req, res) => {
    const { id } = req.params;
    const rule = validateRule(req.body?.rule);
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (!rule || !name || name.length > 60) { res.status(400).json({ error: "请检查名称与筛选条件" }); return; }
    if (!saveRule(database, id, req.user!.id, name, rule)) { res.status(409).json({ error: "最多保存 30 个智能歌单" }); return; }
    res.json({ rules: savedRules(database, id, req.user!.id) });
  });
  router.delete("/:id/room/smart/:ruleId", (req, res) => {
    const result = database.db.prepare("DELETE FROM smart_playlists WHERE botId = ? AND userId = ? AND id = ?")
      .run(req.params.id, req.user!.id, req.params.ruleId);
    res.sendStatus(result.changes ? 204 : 404);
  });
  router.post("/:id/room/smart/preview", async (req, res) => {
    const rule = validateRule(req.body?.rule);
    if (!rule) { res.status(400).json({ error: "请选择歌单并检查筛选条件" }); return; }
    const bot = manager.getBot(req.params.id)!;
    try {
      const songs = await evaluateRule(database, config, req.params.id, rule,
        id => bot.getProviderFor("subsonic").getPlaylistSongs(id));
      if (songs === null) { res.status(409).json({ error: "来源已关闭或清单不可用" }); return; }
      res.json({ songs });
    } catch {
      res.status(502).json({ error: "无法读取歌单，请检查音源后重试" });
    }
  });
  return router;
}
