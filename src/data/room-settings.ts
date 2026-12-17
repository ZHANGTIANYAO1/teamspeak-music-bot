import { SHARED_QUEUE_OWNER, type BotDatabase } from "./database.js";

export interface RoomSettings {
  fairQueue: boolean;
  loudnessNormalization: boolean;
  autoplayQueueId: number | null;
}

export const DEFAULT_ROOM_SETTINGS: Readonly<RoomSettings> = Object.freeze({
  fairQueue: false, loudnessNormalization: false, autoplayQueueId: null,
});

export function readRoomSettings(database: BotDatabase, botId: string): RoomSettings {
  const row = database.db.prepare(`
    SELECT fairQueue, loudnessNormalization, autoplayQueueId FROM room_settings WHERE botId = ?
  `).get(botId) as { fairQueue: number; loudnessNormalization: number; autoplayQueueId: number | null } | undefined;
  return {
    fairQueue: row?.fairQueue === 1,
    loudnessNormalization: row?.loudnessNormalization === 1,
    autoplayQueueId: row?.autoplayQueueId ?? null,
  };
}

export function saveRoomSettings(database: BotDatabase, botId: string, input: Partial<RoomSettings> | null, savedQueuesEnabled: boolean): RoomSettings | null {
  if (!input || typeof input.fairQueue !== "boolean" || typeof input.loudnessNormalization !== "boolean") return null;
  const id = input.autoplayQueueId;
  if (id !== null) {
    if (!savedQueuesEnabled || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;
    const queue = database.getSavedQueue(id);
    if (!queue?.songs.length || queue.ownerId !== SHARED_QUEUE_OWNER) return null;
  }
  database.db.prepare(`
    INSERT INTO room_settings (botId, fairQueue, loudnessNormalization, autoplayQueueId)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (botId) DO UPDATE SET fairQueue = excluded.fairQueue,
      loudnessNormalization = excluded.loudnessNormalization, autoplayQueueId = excluded.autoplayQueueId
  `).run(botId, Number(input.fairQueue), Number(input.loudnessNormalization), id);
  return readRoomSettings(database, botId);
}
