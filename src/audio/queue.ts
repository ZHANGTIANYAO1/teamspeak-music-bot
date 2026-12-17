import { createHash } from "node:crypto";
import type { Platform } from "../music/provider.js";

const requester = Symbol("queueRequester");
const priority = Symbol("queuePriority");
const autoplay = Symbol("queueAutoplay");

export function queueRequesterKey(scope: "teamspeak" | "web" | "guest", id = ""): string {
  return createHash("sha256").update(scope).update("\0").update(id).digest("hex");
}

export function withQueueRequester<T extends QueuedSong>(song: T, name?: string, key?: string): T {
  const {
    queueRequesterKey: _storedRequester, queuePriority: _storedPriority, queueAutoplay: _storedAutoplay,
    ...track
  } = song as T & SnapshotSong;
  const requestedBy = name?.trim();
  const queued = { ...track, ...(requestedBy && { requestedBy }) } as T;
  if (key) Object.defineProperty(queued, requester, { value: key, configurable: true });
  return queued;
}

export enum PlayMode {
  Sequential = "seq",
  Loop = "loop",
  Random = "random",
  RandomLoop = "rloop",
}

export interface QueuedSong {
  id: string;
  name: string;
  artist: string;
  album: string;
  platform: Platform;
  url?: string; // resolved lazily at play time
  coverUrl: string;
  duration: number; // seconds
  requestedBy?: string;
  [requester]?: string;
  [priority]?: boolean;
  [autoplay]?: boolean;
}

type SnapshotSong = Omit<QueuedSong, "url" | typeof requester | typeof priority | typeof autoplay> & {
  queueRequesterKey?: string;
  queuePriority?: true;
  queueAutoplay?: true;
};

/**
 * A persistable view of a queue: its songs (minus the lazily-resolved `url`),
 * the current index, and the play mode. Used to snapshot/restore the live queue
 * across restarts (issue #119). Derived state (playedIndices/history/forward
 * stack) is intentionally NOT captured — restore() rebuilds it consistently.
 */
export interface QueueSnapshot {
  songs: SnapshotSong[];
  currentIndex: number;
  mode: PlayMode;
}

export class PlayQueue {
  private songs: QueuedSong[] = [];
  private currentIndex = -1;
  private mode: PlayMode = PlayMode.Sequential;
  private fair = false;
  private mutation = 0;
  private playedIndices = new Set<number>();
  private history: number[] = [];
  private forwardStack: number[] = [];
  private static readonly HISTORY_LIMIT = 50;

  private pushHistory(idx: number): void {
    if (idx < 0 || idx >= this.songs.length) return;
    this.history.push(idx);
    if (this.history.length > PlayQueue.HISTORY_LIMIT) {
      this.history.shift();
    }
  }

  add(song: QueuedSong): number {
    this.songs.push(song);
    this.mutation++;
    return this.rebalance() ? this.songs.lastIndexOf(song) : this.songs.length - 1;
  }

  addMany(songs: QueuedSong[]): void {
    this.songs.push(...songs);
    if (songs.length > 0) this.mutation++;
    this.rebalance();
  }

  getMutation(): number {
    return this.mutation;
  }

  /** Keep the active fallback track in the queue without growing it forever. */
  playAutoplay(song: QueuedSong): void {
    this.mutation++;
    Object.defineProperty(song, autoplay, { value: true, configurable: true });
    if (this.current()?.[autoplay] && this.currentIndex === this.songs.length - 1) {
      this.songs[this.currentIndex] = song;
    } else {
      this.pushHistory(this.currentIndex);
      this.songs.push(song);
      this.currentIndex = this.songs.length - 1;
    }
    this.playedIndices.add(this.currentIndex);
  }

  setFair(enabled: boolean): void {
    if (this.fair === enabled) return;
    this.fair = enabled;
    this.mutation++;
    this.rebalance();
  }

  private rebalance(): boolean {
    if (!this.fair || this.mode === PlayMode.Random || this.mode === PlayMode.RandomLoop) return false;
    const start = this.currentIndex + 1;
    const priorityTracks: number[] = [];
    const groups = new Map<string | undefined, number[]>();
    for (let index = start; index < this.songs.length; index++) {
      const song = this.songs[index];
      if (song[priority]) {
        priorityTracks.push(index);
        continue;
      }
      const key = song[requester];
      const group = groups.get(key);
      if (group) group.push(index);
      else groups.set(key, [index]);
    }
    if (groups.size < 2 && priorityTracks.every((index, offset) => index === start + offset)) return false;

    const lastPriority = priorityTracks.at(-1) ?? this.currentIndex;
    const lastRequester = this.songs[lastPriority]?.[requester];
    const previousGroup = groups.get(lastRequester);
    if (lastPriority >= 0 && previousGroup) {
      groups.delete(lastRequester);
      groups.set(lastRequester, previousGroup);
    }
    // Interleave each requester's first pending track, then each second
    // track, and so on. Preserve request order within each group.
    const rounds: number[][] = [];
    for (const group of groups.values()) {
      group.forEach((index, round) => (rounds[round] ??= []).push(index));
    }
    const order = [...priorityTracks, ...rounds.flat()];
    const moved = new Map(order.map((index, offset) => [index, start + offset]));
    const remap = (index: number) => moved.get(index) ?? index;
    const pending = order.map(index => this.songs[index]);
    this.songs.splice(start, pending.length, ...pending);
    this.playedIndices = new Set([...this.playedIndices].map(remap));
    this.history = this.history.map(remap);
    this.forwardStack = this.forwardStack.map(remap);
    return true;
  }

  /**
   * Insert a song to play immediately after the current one. Falls
   * through to plain push when nothing is playing yet (currentIndex < 0
   * or queue empty), so the existing "add → idle bot starts playing"
   * flow continues to work.
   *
   * Shifts playedIndices, history and forwardStack entries > currentIndex
   * by +1 so their references stay valid after the splice.
   *
   * In the random modes the array position alone means nothing — next()
   * picks from the shuffle bag — so the insert slot is also recorded on
   * the forward stack, which next() consults first (issue #141).
   */
  addNext(song: QueuedSong): void {
    this.mutation++;
    if (this.currentIndex < 0 || this.songs.length === 0) {
      this.songs.push(song);
      return;
    }
    Object.defineProperty(song, priority, { value: true, configurable: true });
    const insertAt = this.currentIndex + 1;
    this.songs.splice(insertAt, 0, song);

    const shifted = new Set<number>();
    for (const i of this.playedIndices) {
      shifted.add(i > this.currentIndex ? i + 1 : i);
    }
    this.playedIndices = shifted;

    this.history = this.history.map((i) =>
      i > this.currentIndex ? i + 1 : i,
    );

    this.forwardStack = this.forwardStack.map((i) =>
      i > this.currentIndex ? i + 1 : i,
    );

    // Push AFTER the shift, or the slot we just claimed would be shifted
    // too. Stacking makes repeated !pn play in the order the queue shows
    // them (each insert lands in front of the previous one), matching what
    // sequential mode does with the same array. Bounded like history: drop the
    // OLDEST pending entry rather than refusing the newest, so the song the
    // user just asked for is always the one that gets honoured.
    if (this.mode === PlayMode.Random || this.mode === PlayMode.RandomLoop) {
      this.forwardStack.push(insertAt);
      if (this.forwardStack.length > PlayQueue.HISTORY_LIMIT) {
        this.forwardStack.shift();
      }
    }
  }

  remove(index: number): QueuedSong | null {
    if (index < 0 || index >= this.songs.length) return null;
    this.mutation++;
    const [removed] = this.songs.splice(index, 1);

    if (index < this.currentIndex) {
      this.currentIndex--;
    } else if (index === this.currentIndex) {
      this.currentIndex--;
    }

    // Rebuild playedIndices to account for shifted indices
    const newPlayed = new Set<number>();
    for (const idx of this.playedIndices) {
      if (idx === index) continue;
      newPlayed.add(idx > index ? idx - 1 : idx);
    }
    this.playedIndices = newPlayed;

    // Same shift logic for history — drop entries pointing at the
    // removed song; shift entries > index down by 1.
    this.history = this.history
      .filter((idx) => idx !== index)
      .map((idx) => (idx > index ? idx - 1 : idx));

    // …and for the forward stack, which now also carries !pn insert slots
    // (issue #141). Left unshifted, a removal elsewhere in the queue would
    // silently repoint the entry at whatever song slid into that slot.
    this.forwardStack = this.forwardStack
      .filter((idx) => idx !== index)
      .map((idx) => (idx > index ? idx - 1 : idx));

    return removed;
  }

  clear(): void {
    this.mutation++;
    this.songs = [];
    this.currentIndex = -1;
    this.playedIndices.clear();
    this.history = [];
    this.forwardStack = [];
  }

  play(): QueuedSong | null {
    if (this.songs.length === 0) return null;
    this.mutation++;
    this.playedIndices.clear();
    this.history = [];
    this.forwardStack = [];
    this.currentIndex = 0;
    this.playedIndices.add(0);
    return this.consumePriority(this.songs[0]);
  }

  playAt(index: number): QueuedSong | null {
    if (index < 0 || index >= this.songs.length) return null;
    this.mutation++;
    this.pushHistory(this.currentIndex);
    // Reset the Random-mode "unplayed" pool — explicit picks restart
    // shuffle from this point. History tracking is independent and
    // unaffected by this clear.
    this.playedIndices.clear();
    this.forwardStack = [];
    this.currentIndex = index;
    this.playedIndices.add(index);
    return this.consumePriority(this.songs[index]);
  }

  private consumePriority(song: QueuedSong): QueuedSong {
    delete song[priority];
    return song;
  }

  next(): QueuedSong | null {
    if (this.songs.length === 0) return null;

    switch (this.mode) {
      case PlayMode.Sequential: {
        const nextIndex = this.currentIndex + 1;
        if (nextIndex >= this.songs.length) return null;
        this.pushHistory(this.currentIndex);
        this.currentIndex = nextIndex;
        return this.consumePriority(this.songs[nextIndex]);
      }
      case PlayMode.Loop: {
        this.pushHistory(this.currentIndex);
        this.currentIndex = (this.currentIndex + 1) % this.songs.length;
        return this.consumePriority(this.songs[this.currentIndex]);
      }
      case PlayMode.Random:
      case PlayMode.RandomLoop: {
        // 优先回到前进栈记录的位置（prev 退回的歌，或 !pn 插入的歌）。
        // Keep popping past entries that no longer point anywhere useful,
        // the way prev() walks past stale history entries. Without the loop a
        // prev() that pushed the current index would swallow the pending !pn
        // entry behind it. The range check is belt-and-braces — addNext and
        // remove keep the stack in sync — but an out-of-range index here would
        // set currentIndex out of bounds and hand back `undefined`, which
        // BotInstance.playNext reads as end-of-queue and stops playback.
        while (this.forwardStack.length > 0) {
          const target = this.forwardStack.pop()!;
          if (target < 0 || target >= this.songs.length) continue;
          if (target === this.currentIndex) continue;
          this.pushHistory(this.currentIndex);
          this.currentIndex = target;
          this.playedIndices.add(target);
          return this.consumePriority(this.songs[target]);
        }

        // Shuffle bag: pick uniformly from the songs not yet played this
        // cycle, so every song plays once before any repeats (NetEase/QQ
        // style). Songs added mid-cycle aren't in playedIndices, so they're
        // naturally eligible within the current cycle.
        const unplayed: number[] = [];
        for (let i = 0; i < this.songs.length; i++) {
          if (!this.playedIndices.has(i)) unplayed.push(i);
        }

        if (unplayed.length === 0) {
          // Cycle complete.
          if (this.mode === PlayMode.Random) return null; // 随机：播完即停
          // 随机循环：reshuffle and keep going forever.
          if (this.songs.length === 1) {
            this.pushHistory(this.currentIndex);
            this.currentIndex = 0;
            this.playedIndices = new Set([0]);
            return this.songs[0];
          }
          // Start a fresh cycle: every song is eligible again, but exclude
          // the song that just played from THIS pick only, so it doesn't
          // repeat back-to-back across the boundary. It stays eligible for
          // the rest of the new cycle, so every song still plays exactly once.
          this.playedIndices = new Set();
          for (let i = 0; i < this.songs.length; i++) {
            if (i !== this.currentIndex) unplayed.push(i);
          }
        }

        const nextIndex =
          unplayed[Math.floor(Math.random() * unplayed.length)];
        this.pushHistory(this.currentIndex);
        this.currentIndex = nextIndex;
        this.playedIndices.add(nextIndex);
        return this.consumePriority(this.songs[nextIndex]);
      }
    }
  }

  prev(): QueuedSong | null {
    if (this.songs.length === 0) return null;
    this.mutation++;

    // 记录当前位置到前进栈，供 next 优先返回
    if (this.currentIndex >= 0 && this.forwardStack.length < PlayQueue.HISTORY_LIMIT) {
      this.forwardStack.push(this.currentIndex);
    }

    // Preferred: pop from the back-stack so prev means "the song I
    // actually played before this one," not "the previous array slot."
    while (this.history.length > 0) {
      const idx = this.history.pop()!;
      if (idx >= 0 && idx < this.songs.length) {
        this.currentIndex = idx;
        this.playedIndices = new Set([...this.history, this.currentIndex]);
        return this.songs[idx];
      }
      // Stale entry (song removed) — keep popping.
    }

    // Fallback: no history to walk back through. In Sequential we
    // can still meaningfully step the index backward; in random
    // modes there's nothing useful to return.
    if (this.mode === PlayMode.Random || this.mode === PlayMode.RandomLoop) {
      return null;
    }
    const prevIndex = this.currentIndex - 1;
    if (prevIndex < 0) {
      if (this.mode === PlayMode.Sequential) return null;
      this.currentIndex = this.songs.length - 1;
    } else {
      this.currentIndex = prevIndex;
    }
    this.playedIndices.add(this.currentIndex);
    return this.songs[this.currentIndex];
  }

  current(): QueuedSong | null {
    if (this.currentIndex < 0 || this.currentIndex >= this.songs.length)
      return null;
    return this.songs[this.currentIndex];
  }

  list(): QueuedSong[] {
    return [...this.songs];
  }

  size(): number {
    return this.songs.length;
  }

  isEmpty(): boolean {
    return this.songs.length === 0;
  }

  getMode(): PlayMode {
    return this.mode;
  }

  setMode(mode: PlayMode): void {
    this.mutation++;
    this.mode = mode;
    this.playedIndices.clear();
    this.history = [];
    this.forwardStack = [];
    if (this.currentIndex >= 0) {
      this.playedIndices.add(this.currentIndex);
    }
    this.rebalance();
  }

  getCurrentIndex(): number {
    return this.currentIndex;
  }

  /** Number of songs not yet played in Random mode. */
  unplayedCount(): number {
    return this.songs.length - this.playedIndices.size;
  }

  /**
   * Capture the queue as a persistable snapshot (songs minus `url`, current
   * index, mode). Songs keep their `requestedBy` so restored play-history
   * attribution stays correct. See restore().
   */
  snapshot(): QueueSnapshot {
    return {
      songs: this.songs.map(({ url: _url, [requester]: key, [priority]: next, [autoplay]: automatic, ...song }) => ({
        ...song,
        ...(key && { queueRequesterKey: key }),
        ...(next && { queuePriority: true }),
        ...(automatic && { queueAutoplay: true }),
      })),
      currentIndex: this.currentIndex,
      mode: this.mode,
    };
  }

  /**
   * Replace the queue contents from a snapshot. Rebuilds the derived
   * playedIndices/history/forwardStack to a clean, consistent state for the
   * restored index (an out-of-range index degrades to -1 = "nothing current").
   * Automatically chosen tracks are transient. If one was active, leave
   * playback idle and retain the position before the next manual request.
   */
  restore(s: QueueSnapshot): boolean {
    this.mutation++;
    const original = s.songs[s.currentIndex];
    const wasAutoplay = original?.queueAutoplay === true;
    const manualBeforeCurrent = original
      ? s.songs.slice(0, s.currentIndex).filter(song => song.queueAutoplay !== true).length
      : 0;
    this.songs = s.songs.filter(song => song.queueAutoplay !== true).map(({ queueRequesterKey: key, queuePriority: next, ...song }) => {
      const queued = withQueueRequester(song, undefined,
        typeof key === "string" && /^[0-9a-f]{64}$/.test(key) ? key : undefined);
      if (next === true) Object.defineProperty(queued, priority, { value: true, configurable: true });
      return queued;
    });
    this.mode = s.mode;
    this.currentIndex = original ? manualBeforeCurrent - Number(wasAutoplay) : -1;
    this.playedIndices = new Set(this.currentIndex >= 0 ? [this.currentIndex] : []);
    if (wasAutoplay) {
      for (let i = 0; i < this.currentIndex; i++) this.playedIndices.add(i);
    }
    this.history = [];
    this.forwardStack = this.mode === PlayMode.Random || this.mode === PlayMode.RandomLoop
      ? this.songs.flatMap((song, index) => song[priority] ? [index] : []).reverse()
      : [];
    this.rebalance();
    return !wasAutoplay;
  }
}
