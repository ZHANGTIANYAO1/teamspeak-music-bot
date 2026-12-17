import { Router, type Request, type RequestHandler } from "express";
import type { BotManager } from "../../bot/manager.js";
import type { Logger } from "../../logger.js";
import type { UserStore } from "../../data/users.js";
import { UsernameTakenError, GUEST_USER_ID } from "../../data/users.js";
import type { SessionStore } from "../../data/sessions.js";
import type { ApiKeyStore } from "../../data/api-keys.js";
import type { AuditAction, AuditStore } from "../../data/audit.js";
import { isCapability, BASIC_TIER_CAPABILITIES, type PermissionStore } from "../../data/permissions.js";
import { extractSessionToken } from "../auth/validateSession.js";

function isValidUsername(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_\-.]{3,32}$/.test(v);
}

function isValidPassword(v: unknown): v is string {
  return typeof v === "string" && v.length >= 8 && v.length <= 200;
}

export function createUsersRouter(
  users: UserStore,
  sessions: SessionStore,
  audit: AuditStore,
  logger: Logger,
  permissions: PermissionStore,
  apiKeys?: ApiKeyStore,
  botManager?: Pick<BotManager, "getBot">,
): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json({ users: users.listUsers() });
  });

  router.post("/", async (req, res) => {
    const { username, password, role: roleInput } = req.body ?? {};
    if (!isValidUsername(username) || !isValidPassword(password)) {
      res.status(400).json({ error: "invalid username or password" });
      return;
    }
    const role: "admin" | "member" = roleInput === "admin" ? "admin" : "member";
    try {
      const u = await users.createUser(username, password, role);
      if (u.role === "member") {
        permissions.setPermissions(u.id, { capabilities: BASIC_TIER_CAPABILITIES, bots: "all" });
      }
      try {
        audit.record({
          actorId: req.user!.id, actorUsername: req.user!.username,
          targetUserId: u.id, targetUsername: u.username,
          action: "user.created",
        });
      } catch (auditErr) {
        logger.warn({ err: auditErr, action: "user.created" }, "audit insert failed");
      }
      logger.info({ createdBy: req.user!.id, newUserId: u.id, username, role }, "User created");
      res.status(201).json({ id: u.id, username: u.username, role: u.role });
    } catch (err) {
      if (err instanceof UsernameTakenError) {
        res.status(409).json({ error: "username taken" });
        return;
      }
      logger.error({ err }, "createUser failed");
      res.status(500).json({ error: "internal" });
    }
  });

  router.delete("/:id", (req, res) => {
    const targetId = req.params.id;
    if (targetId === GUEST_USER_ID) { res.status(404).json({ error: "not found" }); return; }
    // Snapshot target's username BEFORE deletion for audit
    const target = users.findById(targetId);
    if (!target) {
      res.status(404).json({ error: "not found" });
      return;
    }
    if (targetId === req.user!.id) {
      res.status(400).json({ error: "cannot delete self" });
      return;
    }
    const result = users.deleteUserIfNotLastAdmin(targetId);
    if (result === "not_found") {
      res.status(404).json({ error: "not found" });
      return;
    }
    if (result === "would_orphan") {
      res.status(400).json({ error: "cannot delete last admin" });
      return;
    }
    // FK CASCADE removes sessions; explicit call is belt-and-suspenders
    sessions.deleteAllForUser(targetId);
    apiKeys?.deleteAllForUser(targetId);
    try {
      audit.record({
        actorId: req.user!.id, actorUsername: req.user!.username,
        targetUserId: target.id, targetUsername: target.username,
        action: "user.deleted",
      });
    } catch (auditErr) {
      logger.warn({ err: auditErr, action: "user.deleted" }, "audit insert failed");
    }
    logger.info({ deletedBy: req.user!.id, deletedUserId: targetId }, "User deleted");
    res.status(204).end();
  });

  router.post("/:id/reset-password", async (req, res) => {
    const { newPassword } = req.body ?? {};
    if (!isValidPassword(newPassword)) {
      res.status(400).json({ error: "invalid password" });
      return;
    }
    const targetId = req.params.id;
    if (targetId === GUEST_USER_ID) { res.status(404).json({ error: "not found" }); return; }
    const target = users.findById(targetId);
    if (!target) {
      res.status(404).json({ error: "not found" });
      return;
    }
    await users.changePassword(targetId, newPassword);
    // Invalidate all sessions for the target user (except current actor's if it's the same user)
    const exceptToken = targetId === req.user!.id
      ? (extractSessionToken(req.headers.cookie) ?? undefined)
      : undefined;
    sessions.deleteAllForUser(targetId, exceptToken);
    // A password reset must also kill the target's API keys — they are
    // long-lived credentials that otherwise survive credential rotation.
    apiKeys?.deleteAllForUser(targetId);
    try {
      audit.record({
        actorId: req.user!.id, actorUsername: req.user!.username,
        targetUserId: target.id, targetUsername: target.username,
        action: "user.password_reset",
      });
    } catch (auditErr) {
      logger.warn({ err: auditErr, action: "user.password_reset" }, "audit insert failed");
    }
    logger.info({ resetBy: req.user!.id, targetUserId: targetId }, "Password reset");
    res.status(204).end();
  });

  router.patch("/:id/role", (req, res) => {
    const targetId = req.params.id;
    if (targetId === GUEST_USER_ID) { res.status(404).json({ error: "not found" }); return; }
    const { role: newRole } = req.body ?? {};
    if (newRole !== "admin" && newRole !== "member") {
      res.status(400).json({ error: "invalid role" });
      return;
    }
    // Snapshot the target's old role and username for audit (BEFORE the atomic update,
    // so we record what actually changed; if the user is gone we'll skip audit).
    const targetBefore = users.findById(targetId);
    if (!targetBefore) {
      res.status(404).json({ error: "not found" });
      return;
    }
    const result = users.setRoleIfNotLastAdmin(targetId, newRole);
    if (result === "not_found") {
      res.status(404).json({ error: "not found" });
      return;
    }
    if (result === "would_orphan") {
      res.status(400).json({ error: "cannot demote last admin" });
      return;
    }
    // Only audit when the role actually changed
    if (targetBefore.role !== newRole) {
      permissions.revokeTemporaryDj(targetId);
      try {
        audit.record({
          actorId: req.user!.id, actorUsername: req.user!.username,
          targetUserId: targetBefore.id, targetUsername: targetBefore.username,
          action: "user.role_changed",
        });
      } catch (auditErr) {
        logger.warn({ err: auditErr, action: "user.role_changed" }, "audit insert failed");
      }
      logger.info({ actorId: req.user!.id, targetId, newRole }, "User role changed");
    }
    res.status(204).end();
  });

  router.get("/:id/permissions", (req, res) => {
    if (req.params.id === GUEST_USER_ID) { res.status(404).json({ error: "not found" }); return; }
    const user = users.findById(req.params.id);
    if (!user) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json({
      capabilities: permissions.getCapabilities(user.id),
      bots: permissions.getBotAccess(user.id),
    });
  });

  router.put("/:id/permissions", (req, res) => {
    if (req.params.id === GUEST_USER_ID) { res.status(404).json({ error: "not found" }); return; }
    const user = users.findById(req.params.id);
    if (!user) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const body = req.body ?? {};
    const caps: string[] = Array.isArray(body.capabilities)
      ? body.capabilities.filter(isCapability)
      : [];
    const bots: "all" | string[] =
      body.bots === "all" ? "all" : Array.isArray(body.bots) ? body.bots.map(String) : [];
    permissions.setPermissions(user.id, { capabilities: caps, bots });
    try {
      audit.record({
        actorId: req.user!.id, actorUsername: req.user!.username,
        targetUserId: user.id, targetUsername: user.username,
        action: "user.permissions_changed",
      });
    } catch (auditErr) {
      logger.warn({ err: auditErr, action: "user.permissions_changed" }, "audit insert failed");
    }
    logger.info({ actorId: req.user!.id, targetUserId: user.id }, "User permissions changed");
    res.json({ success: true });
  });

  const requireDjGrantAdmin: RequestHandler<{ id: string }> = (req, res, next) => {
    if (req.user?.role !== "admin" || req.authMethod !== "session") {
      res.status(403).json({ error: "需要管理员网页登录" });
      return;
    }
    if (users.findById(req.params.id)?.role !== "member") {
      res.status(404).json({ error: "找不到成员" });
      return;
    }
    next();
  };

  function auditDjChange(req: Request<{ id: string }>, action: AuditAction): void {
    const target = users.findById(req.params.id)!;
    try {
      audit.record({
        actorId: req.user!.id,
        actorUsername: req.user!.username,
        targetUserId: target.id,
        targetUsername: target.username,
        action,
      });
    } catch (err) {
      logger.warn({ err, action }, "audit insert failed");
    }
  }

  router.get("/:id/dj-grant", requireDjGrantAdmin, (req, res) => {
    const serverTime = Date.now();
    const userId = req.params.id;
    res.json({
      grant: permissions.getTemporaryDj(userId, serverTime),
      bots: permissions.getBotAccess(userId),
      serverTime,
    });
  });

  router.put("/:id/dj-grant", requireDjGrantAdmin, (req, res) => {
    const { botId, durationMinutes } = req.body ?? {};
    if (typeof botId !== "string" || !botId || !Number.isSafeInteger(durationMinutes)
      || durationMinutes < 1 || durationMinutes > 1440) {
      res.status(400).json({ error: "请选择机器人，并输入 1–1440 分钟的有效时长" });
      return;
    }
    const userId = req.params.id;
    const bots = permissions.getBotAccess(userId);
    if ((bots !== "all" && !bots.includes(botId)) || !botManager?.getBot(botId)) {
      res.status(400).json({ error: "该机器人不在成员可访问的范围内" });
      return;
    }
    const serverTime = Date.now();
    const grant = { botId, expiresAt: serverTime + durationMinutes * 60_000 };
    permissions.grantTemporaryDj(userId, grant);
    auditDjChange(req, "user.dj_granted");
    logger.info({ actorId: req.user!.id, userId, ...grant }, "Temporary DJ granted");
    res.json({ grant, bots, serverTime });
  });

  router.delete("/:id/dj-grant", requireDjGrantAdmin, (req, res) => {
    if (permissions.revokeTemporaryDj(req.params.id)) auditDjChange(req, "user.dj_revoked");
    res.status(204).end();
  });

  return router;
}
