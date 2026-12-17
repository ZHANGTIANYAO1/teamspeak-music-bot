import { SHARED_QUEUE_OWNER, type BotDatabase } from "./database.js";
import { GATEABLE_PROVIDERS, isProviderEnabled, type BotConfig } from "./config.js";
import type { Song } from "../music/provider.js";
import { subsonicQueueSong } from "../music/subsonic.js";

export interface SmartRule {
  from: "history" | "shared" | "subsonic";
  playlistId: string;
  artist: string;
  platform: string;
  excludeHours: number;
  limit: number;
}

const platforms: readonly string[] = [...GATEABLE_PROVIDERS, "spotify"];
export function validateRule(rule?: Partial<SmartRule>): SmartRule | null {
  if (!rule || typeof rule !== "object") return null;
  const { from, playlistId, artist, platform, excludeHours, limit } = rule;
  if (from !== "history" && from !== "shared" && from !== "subsonic") return null;
  if (typeof playlistId !== "string" || playlistId.length > 256 || (from !== "history" && !playlistId.trim())) return null;
  if (from === "shared" && !/^[1-9]\d{0,14}$/.test(playlistId)) return null;
  if (typeof artist !== "string" || artist.length > 100 || typeof platform !== "string" || (platform && !platforms.includes(platform))) return null;
  if (typeof excludeHours !== "number" || ![0, 24, 168, 720].includes(excludeHours)) return null;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50) return null;
  return { from, playlistId: from === "history" ? "" : playlistId, artist: artist.trim(), platform, excludeHours, limit };
}

export function savedRules(database: BotDatabase, botId: string, userId: string) {
  const rows = database.db.prepare("SELECT id, name, rule FROM smart_playlists WHERE botId = ? AND userId = ? ORDER BY id DESC")
    .all(botId, userId) as { id: number; name: string; rule: string }[];
  return rows.flatMap(row => {
    try {
      const rule = validateRule(JSON.parse(row.rule));
      return rule ? [{ id: row.id, name: row.name, rule }] : [];
    } catch { return []; }
  });
}

export function saveRule(database: BotDatabase, botId: string, userId: string, name: string, rule: SmartRule) {
  const result = database.db.prepare(`INSERT INTO smart_playlists (botId, userId, name, rule)
    SELECT @botId, @userId, @name, @rule
    WHERE (SELECT COUNT(*) FROM smart_playlists WHERE botId = @botId AND userId = @userId AND name <> @name) < 30
    ON CONFLICT(botId, userId, name) DO UPDATE SET rule = excluded.rule`)
    .run({ botId, userId, name, rule: JSON.stringify(rule) });
  return result.changes > 0;
}

/** Evaluate on demand only. No remote playlist data or stream URLs are stored. */
export async function evaluateRule(database: BotDatabase, config: BotConfig, botId: string,
  rule: SmartRule, subsonic: (id: string) => Promise<Song[]>): Promise<Song[] | null> {
  let candidates: Song[];
  if (rule.from === "history") {
    candidates = database.getPlayHistory(botId, 500).map(row => ({
      id: row.songId, name: row.songName, album: row.album, artist: row.artist,
      platform: row.platform, coverUrl: row.coverUrl, duration: row.duration ?? 0,
    }));
  } else if (rule.from === "shared") {
    if (!config.savedQueuesEnabled) return null;
    const queue = database.getSavedQueue(Number(rule.playlistId));
    if (queue?.ownerId !== SHARED_QUEUE_OWNER) return null;
    candidates = queue.songs;
  } else {
    if (!isProviderEnabled(config, "subsonic")) return null;
    const source = config.subsonic;
    candidates = await subsonic(rule.playlistId);
    if (!isProviderEnabled(config, "subsonic") || config.subsonic !== source) return null;
  }
  const recent = database.db.prepare(`SELECT 1 FROM play_history WHERE botId = ? AND platform = ? AND songId = ?
    AND playedAt >= datetime('now', ?) LIMIT 1`);
  const matches: Song[] = [];
  const seen = new Set<string>();
  const artistFilter = rule.artist.toLowerCase();
  for (const song of candidates) {
    if (!song?.id || !platforms.includes(song.platform) || !isProviderEnabled(config, song.platform)) continue;
    const { id, name, artist, album, platform, duration, coverUrl } = song;
    if ((rule.platform && rule.platform !== platform) || (artistFilter && !artist?.toLowerCase().includes(artistFilter))) continue;
    const key = platform + ":" + id;
    if (seen.has(key)) continue;
    seen.add(key);
    if (rule.excludeHours && recent.get(botId, platform, id, "-" + rule.excludeHours + " hours")) continue;
    const safe = { id, name, artist, album, platform, duration, coverUrl };
    matches.push(platform === "subsonic" ? subsonicQueueSong(safe) : safe);
    if (matches.length === rule.limit) break;
  }
  return matches;
}
