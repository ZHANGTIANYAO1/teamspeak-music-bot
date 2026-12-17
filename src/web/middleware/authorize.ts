import type { Request, Response, NextFunction, RequestHandler } from "express";
import type { GuestFlag } from "../../data/permissions.js";
import { hasBotAccess } from "./requirePermission.js";

/** Check ordinary visibility first, then permanent or room-scoped playback permissions. */
export function canUseBotPlayback(
  user: NonNullable<Request["user"]>,
  capability: string,
  botId: string,
): boolean {
  if (!hasBotAccess(user, botId)) return false;
  if (user.role === "admin" || user.capabilities?.has(capability)) return true;
  const grant = user.temporaryDj;
  return user.role === "member"
    && (capability === "player.control" || capability === "player.queue")
    && grant?.botId === botId
    && grant.expiresAt > Date.now();
}

/**
 * Unified authorization gate.
 * - admin  → always allowed (unchanged from requirePermission)
 * - member → allowed iff it holds `capability`, including scoped grants on playback routes
 * - guest  → allowed iff `guestFlag` is set AND that flag is enabled in the
 *            guest's resolved permissions; a route with no `guestFlag` is
 *            denied to guests by default.
 * Generic over the route-param shape `P` for the same reason requirePermission is.
 */
export function authorize<P = Record<string, string>>(opts: {
  capability?: string;
  guestFlag?: GuestFlag;
  roomPlayback?: boolean;
}): RequestHandler<P> {
  return (req: Request<P>, res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) { res.status(401).json({ error: "unauthenticated" }); return; }
    if (user.role === "admin") { next(); return; }
    if (user.role === "guest") {
      if (opts.guestFlag && user.guest?.[opts.guestFlag] === true) { next(); return; }
      res.status(403).json({ error: "forbidden" });
      return;
    }
    if (opts.capability) {
      const botId = opts.roomPlayback ? (req.params as Record<string, string | undefined>)?.botId : undefined;
      const allowed = opts.roomPlayback
        ? typeof botId === "string" && canUseBotPlayback(user, opts.capability, botId)
        : user.capabilities?.has(opts.capability);
      if (allowed) { next(); return; }
    }
    res.status(403).json({ error: "forbidden" });
  };
}
