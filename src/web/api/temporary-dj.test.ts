import express from "express";
import pino from "pino";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotManager } from "../../bot/manager.js";
import { createApiKeyStore } from "../../data/api-keys.js";
import { createAuditStore } from "../../data/audit.js";
import { getDefaultConfig } from "../../data/config.js";
import { createDatabase, type BotDatabase } from "../../data/database.js";
import { createPermissionStore, type PermissionStore } from "../../data/permissions.js";
import { createSessionStore } from "../../data/sessions.js";
import { createUserStore } from "../../data/users.js";
import { SESSION_COOKIE_NAME } from "../auth/validateSession.js";
import { requireAdmin } from "../middleware/requireAdmin.js";
import { createRequireAuth } from "../middleware/requireAuth.js";
import { createPlayerRouter } from "./player.js";
import { createSavedQueuesRouter } from "./saved-queues.js";
import { createSessionRouter } from "./session.js";
import { createUsersRouter } from "./users.js";

const logger = pino({ level: "silent" });
const ids = ["studio", "lounge", "private"] as const;

describe("temporary DJ grants", () => {
  let db: BotDatabase;
  let app: express.Express;
  let permissions: PermissionStore;
  let adminCookie: string;
  let memberCookie: string;
  let guestCookie: string;
  let memberApiKey: string;
  let adminApiKey: string;
  let adminId: string;
  let memberId: string;
  let execute: ReturnType<typeof vi.fn>;
  let loadQueue: ReturnType<typeof vi.fn>;
  let savedQueueId: number;

  beforeEach(async () => {
    db = createDatabase(":memory:");
    const users = createUserStore(db.db);
    const sessions = createSessionStore(db.db);
    const keys = createApiKeyStore(db.db);
    const audit = createAuditStore(db.db);
    permissions = createPermissionStore(db.db);
    const [admin, member] = await Promise.all([
      users.createUser("owner", "admin-testing-password", "admin"),
      users.createUser("member", "member-testing-password", "member"),
    ]);
    adminId = admin.id;
    memberId = member.id;
    adminCookie = `${SESSION_COOKIE_NAME}=${sessions.createSession(admin.id).token}`;
    memberCookie = `${SESSION_COOKIE_NAME}=${sessions.createSession(member.id).token}`;
    guestCookie = `${SESSION_COOKIE_NAME}=${sessions.createSession("__guest__").token}`;
    memberApiKey = keys.create(member.id, "member test")!.rawKey;
    adminApiKey = keys.create(admin.id, "admin test")!.rawKey;
    permissions.setPermissions(member.id, { capabilities: [], bots: ["studio", "lounge"] });
    for (const id of ids) {
      db.saveBotInstance({
        id, name: id, serverAddress: "localhost", serverPort: 9987, nickname: id,
        defaultChannel: "", channelId: "", channelPassword: "", autoStart: false,
        serverProtocol: "", ts6ApiKey: "", serverPassword: "",
      });
    }
    savedQueueId = db.saveQueue(member.id, "Test queue", [{
      id: "test", name: "Test track", artist: "", album: "", platform: "netease", coverUrl: "", duration: 1,
    }]).id;
    execute = vi.fn(async () => "ok");
    loadQueue = vi.fn(async () => {});
    const bot = { executeCommand: execute, loadSavedQueue: loadQueue };
    const manager = {
      getBot: (id: string) => (ids as readonly string[]).includes(id) ? bot : undefined,
    } as unknown as BotManager;
    const guestConfig = { ...getDefaultConfig().guestMode, enabled: true, bots: ["studio"] };
    app = express();
    app.use(express.json());
    app.use("/api/session", createSessionRouter(users, sessions, audit, logger, permissions, () => guestConfig, keys));
    app.use("/api", createRequireAuth(sessions, permissions, () => guestConfig, keys));
    app.use("/api/users", requireAdmin, createUsersRouter(users, sessions, audit, logger, permissions, keys, manager));
    app.use("/api/player", createPlayerRouter(manager, logger, db));
    app.use("/api/saved-queues", createSavedQueuesRouter(db, manager, () => true, logger));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
  });

  const grantPath = () => `/api/users/${memberId}/dj-grant`;
  const grant = (botId = "studio", durationMinutes = 15) => request(app).put(grantPath())
    .set("Cookie", adminCookie).send({ botId, durationMinutes });
  const pause = (botId: string, cookie = memberCookie) => request(app).post(`/api/player/${botId}/pause`).set("Cookie", cookie);

  it("controls playback and queue only in the chosen room without granting global or administrative access", async () => {
    await pause("studio").expect(403);
    const issued = await grant().expect(200);
    const me = await request(app).get("/api/session/me").set("Cookie", memberCookie).expect(200);
    expect(me.body).toMatchObject({
      temporaryDj: issued.body.grant, capabilities: [],
    });
    expect(me.body.bots.sort()).toEqual(["lounge", "studio"]);
    await pause("studio").expect(200);
    await request(app).post("/api/player/studio/clear").set("Cookie", memberCookie).expect(200);
    await pause("lounge").expect(403);
    await pause("private").expect(403);
    await request(app).post("/api/player/studio/pause").set("X-API-Key", memberApiKey).expect(403);
    await pause("studio", guestCookie).expect(403);
    await request(app).put("/api/player/studio/profile").set("Cookie", memberCookie).send({}).expect(403);
    await request(app).delete("/api/player/studio/history/1").set("Cookie", memberCookie).expect(403);
    await request(app).post(`/api/saved-queues/${savedQueueId}/load`)
      .set("Cookie", memberCookie).send({ botId: "lounge", mode: "append" }).expect(403);
    await request(app).post(`/api/saved-queues/${savedQueueId}/load`)
      .set("Cookie", memberCookie).send({ botId: "studio", mode: "append" }).expect(200);
    await request(app).post(`/api/saved-queues/${savedQueueId}/load`)
      .set("Cookie", memberCookie).send({ botId: "studio", mode: "replace" }).expect(200);
    expect(loadQueue).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("accepts only a signed-in administrator, a member, an existing visible bot, and a bounded duration", async () => {
    const body = { botId: "studio", durationMinutes: 15 };
    await request(app).put(grantPath()).set("Cookie", memberCookie).send(body).expect(403);
    await request(app).put(grantPath()).set("Cookie", guestCookie).send(body).expect(403);
    await request(app).put(grantPath()).set("X-API-Key", adminApiKey).send(body).expect(403);
    await request(app).put(`/api/users/${adminId}/dj-grant`).set("Cookie", adminCookie).send(body).expect(404);
    await grant("private").expect(400);
    await grant("missing").expect(400);
    await grant("studio", 1441).expect(400);
    await grant("studio", 0).expect(400);
    await grant("studio", 1.5).expect(400);
    const state = await request(app).get(grantPath()).set("Cookie", adminCookie).expect(200);
    expect(state.body.grant).toBeNull();
    expect(state.body.bots.sort()).toEqual(["lounge", "studio"]);
  });

  it("expires on the server even with the same active session and keeps permanent playback permissions", async () => {
    permissions.setPermissions(memberId, { capabilities: ["player.queue"], bots: "all" });
    const realTime = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(realTime);
    const issued = await grant("studio", 1).expect(200);
    expect(issued.body.grant.expiresAt).toBe(realTime + 60_000);
    now.mockReturnValue(realTime + 59_999);
    await pause("studio").expect(200);
    now.mockReturnValue(realTime + 60_000);
    await pause("studio").expect(403);
    await request(app).post("/api/player/studio/clear").set("Cookie", memberCookie).expect(200);
    const me = await request(app).get("/api/session/me").set("Cookie", memberCookie).expect(200);
    expect(me.body).toMatchObject({ temporaryDj: null, capabilities: ["player.queue"] });
  });

  it("replaces one room grant with another and revokes on the next request", async () => {
    await grant("studio").expect(200);
    await grant("lounge").expect(200);
    await pause("studio").expect(403);
    await pause("lounge").expect(200);
    await request(app).delete(grantPath()).set("Cookie", adminCookie).expect(204);
    await pause("lounge").expect(403);
    await request(app).post(`/api/saved-queues/${savedQueueId}/load`)
      .set("Cookie", memberCookie).send({ botId: "lounge" }).expect(403);
  });

  it("revokes a grant when visibility is removed or the bot is deleted", async () => {
    await grant().expect(200);
    permissions.setPermissions(memberId, { capabilities: [], bots: ["lounge"] });
    await pause("studio").expect(403);
    permissions.setPermissions(memberId, { capabilities: [], bots: "all" });
    await pause("studio").expect(403);
    await grant().expect(200);
    db.deleteBotInstance("studio");
    expect(permissions.getTemporaryDj(memberId)).toBeNull();
  });
});
