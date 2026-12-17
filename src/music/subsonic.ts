import { createHash, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { isIP } from "node:net";
import axios from "axios";
import { subsonicRestUrl, type SubsonicConfig } from "../data/config.js";
import type { Logger } from "../logger.js";
import { parseLyrics } from "./netease.js";
import {
  SongUrlUnavailable, type Album, type Artist, type ArtistDetail, type AuthStatus, type LyricLine,
  type MusicProvider, type Playlist, type SearchResult, type Song,
} from "./provider.js";

interface SubsonicSong {
  id: string;
  title: string;
  artist?: string;
  artistId?: string;
  artists?: { id: string }[];
  album?: string;
  duration?: number;
  coverArt?: string;
}

interface SubsonicCollection {
  id: string;
  name: string;
  artist?: string;
  coverArt?: string;
  songCount?: number;
}

interface SubsonicPlaylist extends SubsonicCollection {
  comment?: string;
  entry?: SubsonicSong[];
}

interface SubsonicArtist {
  id: string;
  name: string;
  coverArt?: string;
  artistImageUrl?: string;
  albumCount?: number;
  album?: SubsonicCollection[];
}

interface SearchResponse {
  searchResult3?: { song?: SubsonicSong[]; album?: SubsonicCollection[]; artist?: SubsonicArtist[] };
}

interface StructuredLyrics {
  offset?: number;
  synced?: boolean;
  line?: { start?: number; value: string }[];
}

interface PlaylistSearchCache {
  items?: Playlist[];
  expiresAt: number;
  refresh?: Promise<Playlist[]>;
}

const RASTER_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif", "image/avif", "image/bmp"]);
const COVER_LIMIT = 8 * 1024 * 1024;
const COVER_REDIRECT_LIMIT = 3;
const COVER_TOTAL_TIMEOUT_MS = 10_000;
const TIMEOUT = 20_000;
const HTTP_HEADERS = { userAgent: "tsmusicbot/1.0", accept: "application/json, */*" };
const COVER_PATH = "/api/music/subsonic/cover";
const ARTIST_FALLBACK_ALBUMS = 5;
const AUTH_SUCCESS_TTL_MS = 60_000;
const AUTH_FAILURE_TTL_MS = 10_000;
const EXTENSION_PROBE_TTL_MS = 60_000;
const EXTENSION_PROBE_RETRY_MS = 10_000;
const PLAYLIST_SEARCH_TTL_MS = 60_000;
const PLAYLIST_SEARCH_RETRY_MS = 10_000;
// Give fast servers a chance to include playlists in the first search without waiting for a full request timeout.
const PLAYLIST_SEARCH_WAIT_MS = 500;
const STREAM_QUALITIES = {
  direct: {},
  standard: { format: "mp3", maxBitRate: 128 },
  higher: { format: "mp3", maxBitRate: 192 },
  exhigh: { format: "mp3", maxBitRate: 320 },
  lossless: { format: "flac", maxBitRate: 0 },
  hires: { format: "raw", maxBitRate: 0 },
  jymaster: { format: "raw", maxBitRate: 0 },
} as const;
type SubsonicQuality = keyof typeof STREAM_QUALITIES;

export function isSubsonicQuality(quality: unknown): quality is SubsonicQuality {
  return typeof quality === "string" && Object.hasOwn(STREAM_QUALITIES, quality);
}

const http = axios.create({
  timeout: TIMEOUT,
  maxRedirects: 0,
  headers: { "User-Agent": HTTP_HEADERS.userAgent, Accept: HTTP_HEADERS.accept },
});

class SubsonicError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}

function requestError(err: unknown): SubsonicError {
  if (axios.isAxiosError(err)) {
    if (err.response) return new SubsonicError(`Subsonic 请求失败（HTTP ${err.response.status}）`);
    if (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT") return new SubsonicError("连接 Subsonic 超时");
  }
  return new SubsonicError("无法连接 Subsonic，请检查服务地址和网络");
}

function isCoverId(id: string): boolean {
  return !!id.trim() && id.length <= 1024 && !/[\x00-\x1f\x7f\\]/u.test(id) && !id.includes("://") && !id.trimStart().startsWith("//");
}

function absoluteHttpUrl(value?: string): URL | null {
  if (!value) return null;
  const url = URL.parse(value);
  return url && (url.protocol === "http:" || url.protocol === "https:") ? url : null;
}

function hasUrlAuthentication(url: URL): boolean {
  if (url.username || url.password) return true;
  for (const name of url.searchParams.keys()) {
    if (/^(?:p|password|api[_-]?key|token|access_token|auth|authorization)$/i.test(name)) return true;
  }
  return url.searchParams.has("t") && (url.searchParams.has("s") || url.searchParams.has("u"));
}

// Do not accept stream URLs or arbitrary headers from queue clients. The
// provider resolves authenticated playback locally when this entry starts.
export function subsonicQueueSong(song: Song): Song {
  const { id, name, artist, album, platform, duration } = song;
  let coverUrl = "";
  if (typeof song.coverUrl === "string") {
    if (song.coverUrl.startsWith(`${COVER_PATH}?`)) {
      const key = new URLSearchParams(song.coverUrl.slice(COVER_PATH.length)).get("id");
      if (key && isCoverId(key)) coverUrl = `${COVER_PATH}?${new URLSearchParams({ id: key })}`;
    } else {
      const url = absoluteHttpUrl(song.coverUrl);
      if (url && !hasUrlAuthentication(url)) coverUrl = url.href;
    }
  }
  return { id, name, artist, album, platform, duration, coverUrl };
}

function isForbiddenAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (version === 6) {
    const v6 = address.toLowerCase();
    if (v6.startsWith("::ffff:")) return isForbiddenAddress(v6.slice(7));
    return v6.startsWith("::") || /^f[cdef]/.test(v6);
  }
  return true;
}

// Use the addresses we validate for the actual socket. Dedicated agents keep
// the validated path separate from connections opened by the trusted API client.
const coverSocket = {
  proxy: false as const,
  httpAgent: new HttpAgent({ keepAlive: false }),
  httpsAgent: new HttpsAgent({ keepAlive: false }),
  lookup: async (hostname: string): Promise<[{ address: string; family: 4 | 6 }[]]> => {
    const records = await lookup(hostname, { all: true });
    if (!records.length || records.some(({ address }) => isForbiddenAddress(address))) {
      throw new SubsonicError("不允许从该地址获取 Subsonic 封面");
    }
    return [records.map(({ address, family }) => ({ address, family: family as 4 | 6 }))];
  },
};

export class SubsonicProvider implements MusicProvider {
  readonly platform = "subsonic" as const;
  private quality: SubsonicQuality = "direct";
  // The artist page requests detail, tracks and albums in parallel.
  private readonly pendingArtists = new Map<string, Promise<SubsonicArtist | undefined>>();
  private authProbe?: { status: Promise<AuthStatus>; expiresAt: number };
  private artistIdExtensionProbe?: { supported: Promise<boolean>; expiresAt: number };
  private playlistSearchCache?: PlaylistSearchCache;

  constructor(private config: SubsonicConfig, private readonly logger?: Pick<Logger, "debug">) {}

  configure(config: SubsonicConfig): void {
    this.config = config;
    this.pendingArtists.clear();
    this.authProbe = undefined;
    this.artistIdExtensionProbe = undefined;
    this.playlistSearchCache = undefined;
  }

  private coverUrl(id?: string): string {
    const absolute = absoluteHttpUrl(id);
    if (absolute) {
      const rest = subsonicRestUrl(this.config.serverUrl);
      if (rest && absolute.origin === rest.origin && absolute.pathname === `${rest.pathname}getCoverArt.view`) {
        id = absolute.searchParams.get("id") ?? undefined;
      } else {
        // Portable image URLs can go to the browser; library credentials stay server-side.
        return hasUrlAuthentication(absolute) ? "" : absolute.href;
      }
    }
    return id && isCoverId(id) ? `${COVER_PATH}?${new URLSearchParams({ id })}` : "";
  }

  private mapSong(song: SubsonicSong): Song {
    return {
      id: song.id, name: song.title, artist: song.artist ?? "", album: song.album ?? "",
      duration: song.duration ?? 0, coverUrl: this.coverUrl(song.coverArt), platform: this.platform,
    };
  }

  private mapPlaylist(playlist: SubsonicPlaylist): Playlist {
    return {
      id: playlist.id, name: playlist.name, coverUrl: this.coverUrl(playlist.coverArt),
      songCount: playlist.songCount ?? playlist.entry?.length ?? 0, platform: this.platform,
    };
  }

  private mapAlbum(album: SubsonicCollection, artist = ""): Album {
    return {
      id: album.id, name: album.name, artist: album.artist ?? artist,
      coverUrl: this.coverUrl(album.coverArt), songCount: album.songCount ?? 0, platform: this.platform,
    };
  }

  private mapArtist(artist: SubsonicArtist): Artist {
    const image = absoluteHttpUrl(artist.artistImageUrl)
      ? this.coverUrl(artist.artistImageUrl) : "";
    return {
      id: artist.id, name: artist.name, avatarUrl: image || this.coverUrl(artist.coverArt),
      albumCount: artist.albumCount ?? artist.album?.length, platform: this.platform,
    };
  }

  private url(method: string, params: Record<string, string | number>, config = this.config): URL {
    const rest = subsonicRestUrl(config.serverUrl);
    if (!rest || !config.username || !config.password) {
      throw new SubsonicError("请填写有效的 Subsonic 服务器地址、用户名和密码");
    }
    // The full URL contains replayable credentials (s and t). Never log it.
    const url = new URL(`${method}.view`, rest);
    const salt = randomBytes(16).toString("hex");
    const token = createHash("md5").update(config.password + salt, "utf8").digest("hex");
    url.search = new URLSearchParams({ u: config.username, s: salt, t: token, v: "1.16.1", c: "tsmusicbot", f: "json" }).toString();
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    return url;
  }

  private async request<T>(method: string, params: Record<string, string | number> = {}, config = this.config): Promise<T> {
    const url = this.url(method, params, config);
    type Envelope = { "subsonic-response"?: T & { status: string; error?: { code?: number } } };
    let data: Envelope;
    try {
      ({ data } = await http.get<Envelope>(url.href, { responseType: "json" }));
    } catch (err) {
      throw requestError(err);
    }
    const result = data?.["subsonic-response"];
    if (result?.status === "ok") return result;
    if (result?.status !== "failed") throw new SubsonicError("服务器未返回有效的 Subsonic JSON 响应");
    const code = result.error?.code;
    if (code === 40) throw new SubsonicError("Subsonic 用户名或密码错误", code);
    if (code === 50) throw new SubsonicError("Subsonic 账户无权执行此操作", code);
    if (code === 70) throw new SubsonicError("Subsonic 中找不到该项目", code);
    throw new SubsonicError(`Subsonic 请求失败${Number.isInteger(code) ? `（错误码 ${code}）` : ""}`, code);
  }

  async testConnection(config = this.config): Promise<{ ok: boolean; serverName?: string; version?: string; error?: string }> {
    try {
      const result = await this.request<{ type?: string; serverVersion?: string; version?: string }>("ping", {}, config);
      return { ok: true, serverName: result.type, version: result.serverVersion ?? result.version };
    } catch (err) {
      return { ok: false, error: err instanceof SubsonicError ? err.message : "Subsonic 连接失败" };
    }
  }

  async search(query: string, limit = 20, offset = 0): Promise<SearchResult> {
    const term = typeof query === "string" ? query.trim() : "";
    if (!term) return { songs: [], playlists: [], albums: [], artists: [] };

    limit = Math.min(100, Math.max(1, limit));
    offset = Math.max(0, offset);
    const config = this.config;
    const params = {
      query: term, songCount: limit, songOffset: offset, albumCount: limit, albumOffset: offset,
      artistCount: limit, artistOffset: offset,
    };
    const [result, playlists] = await Promise.all([
      this.request<SearchResponse>("search3", params, config),
      this.getSearchPlaylists(config),
    ]);
    const playlistQuery = term.toLowerCase();
    return {
      songs: (result.searchResult3?.song ?? []).map((song) => this.mapSong(song)),
      albums: (result.searchResult3?.album ?? []).map((album) => this.mapAlbum(album)),
      artists: (result.searchResult3?.artist ?? []).map((artist) => this.mapArtist(artist)),
      // The Subsonic search endpoint only covers tracks, albums and artists.
      playlists: playlists.filter((playlist) => playlist.name.toLowerCase().includes(playlistQuery)).slice(offset, offset + limit),
    };
  }

  async getSongUrl(id: string, quality?: string) {
    if (!id) return null;
    const selectedQuality = isSubsonicQuality(quality) ? quality : this.quality;
    try {
      // FFmpeg opens the stream directly and can issue Range requests.
      const url = this.url("stream", { id, ...STREAM_QUALITIES[selectedQuality] });
      return { url: url.href, quality: selectedQuality, httpHeaders: HTTP_HEADERS };
    } catch (err) {
      throw new SongUrlUnavailable({
        platform: this.platform, songId: id, code: "upstream_request_failed",
        message: err instanceof SubsonicError ? err.message : "无法生成 Subsonic 播放地址",
      });
    }
  }

  getQuality(): SubsonicQuality { return this.quality; }

  setQuality(quality: string): void {
    if (isSubsonicQuality(quality)) this.quality = quality;
  }

  createScrobble(songId: string): (submission: boolean) => Promise<void> {
    const config = this.config;
    return async (submission) => {
      // A song ID belongs to the library that provided the stream.
      if (this.config !== config) return;
      await this.request("scrobble", { id: songId, submission: String(submission) }, config);
    };
  }

  private async song(id: string, config = this.config): Promise<SubsonicSong | undefined> {
    const result = await this.request<{ song?: SubsonicSong }>("getSong", { id }, config);
    return result.song;
  }

  async getSongDetail(id: string): Promise<Song | null> {
    try {
      const song = await this.song(id);
      return song ? this.mapSong(song) : null;
    } catch (err) {
      if (err instanceof SubsonicError && err.code === 70) return null;
      throw err;
    }
  }

  private async playlist(id: string): Promise<SubsonicPlaylist | undefined> {
    try {
      return (await this.request<{ playlist?: SubsonicPlaylist }>("getPlaylist", { id })).playlist;
    } catch (err) {
      if (err instanceof SubsonicError && err.code === 70) return undefined;
      throw err;
    }
  }

  async getPlaylistSongs(id: string): Promise<Song[]> {
    return ((await this.playlist(id))?.entry ?? []).map((song) => this.mapSong(song));
  }

  async getPlaylistDetail(id: string) {
    const playlist = await this.playlist(id);
    if (!playlist) return null;
    return { ...this.mapPlaylist(playlist), description: playlist.comment ?? "" };
  }

  async getAlbumSongs(id: string): Promise<Song[]> {
    return this.albumSongs(id, this.config);
  }

  async getLatestAlbums(limit = 12): Promise<Album[]> {
    const size = Math.min(limit, 500);
    const { albumList2 } = await this.request<{ albumList2?: { album?: SubsonicCollection[] } }>(
      "getAlbumList2", { type: "newest", size },
    );
    return (albumList2?.album ?? []).slice(0, size).map((album) => this.mapAlbum(album));
  }

  private async albumSongs(id: string, config: SubsonicConfig): Promise<Song[]> {
    try {
      const { album } = await this.request<{ album?: { song?: SubsonicSong[] } }>("getAlbum", { id }, config);
      return (album?.song ?? []).map((song) => this.mapSong(song));
    } catch (err) {
      if (err instanceof SubsonicError && err.code === 70) return [];
      throw err;
    }
  }

  private async getArtist(id: string): Promise<SubsonicArtist | undefined> {
    const pending = this.pendingArtists.get(id);
    if (pending) return pending;
    const request = this.request<{ artist?: SubsonicArtist }>("getArtist", { id })
      .then(({ artist }) => artist)
      .catch((err: unknown) => {
        if (err instanceof SubsonicError && err.code === 70) return undefined;
        throw err;
      });
    this.pendingArtists.set(id, request);
    try {
      return await request;
    } finally {
      if (this.pendingArtists.get(id) === request) this.pendingArtists.delete(id);
    }
  }

  async getArtistDetail(id: string): Promise<ArtistDetail | null> {
    const config = this.config;
    const artist = await this.getArtist(id);
    if (!artist) return null;
    const info = await this.request<{ artistInfo2?: { biography?: string } }>(
      "getArtistInfo2", { id, count: 0 }, config,
    ).catch(() => undefined);
    return { ...this.mapArtist(artist), description: info?.artistInfo2?.biography };
  }

  async getArtistAlbums(id: string, limit = Infinity): Promise<Album[]> {
    const artist = await this.getArtist(id);
    if (!artist?.album) return [];
    return artist.album.slice(0, Math.max(0, limit)).map((album) => this.mapAlbum(album, artist.name));
  }

  async getArtistSongs(id: string, limit = 50): Promise<Song[]> {
    if (limit <= 0) return [];
    const config = this.config;
    const artist = await this.getArtist(id);
    if (!artist) return [];
    const result = await this.request<{ topSongs?: { song?: SubsonicSong[] } }>(
      "getTopSongs", { id: artist.id, artist: artist.name, count: limit }, config,
    ).catch(() => undefined);
    const matches = result?.topSongs?.song ?? [];
    // Older servers ignore id. If a track has no artist metadata, accept it
    // only when the server confirms it honored the ID in the request.
    const missingArtist = (song: SubsonicSong) => !song.artistId && !song.artists?.length;
    const matchedById = matches.some(missingArtist) && await this.supportsTopSongsByArtistId(config);
    const topSongs = matches.filter((song) => (matchedById && missingArtist(song)) ||
      song.artistId === artist.id || song.artists?.some((performer) => performer.id === artist.id));
    if (topSongs.length) return topSongs.slice(0, limit).map((song) => this.mapSong(song));

    // Some servers need an external metadata service to populate getTopSongs.
    const albums = await Promise.allSettled((artist.album ?? []).slice(0, ARTIST_FALLBACK_ALBUMS)
      .map((album) => this.albumSongs(album.id, config)));
    const songs = albums.flatMap((album) => album.status === "fulfilled" ? album.value : []);
    return [...new Map(songs.map((song) => [song.id, song])).values()].slice(0, limit);
  }

  private supportsTopSongsByArtistId(config: SubsonicConfig): Promise<boolean> {
    if (config !== this.config) return Promise.resolve(false);
    if (this.artistIdExtensionProbe && Date.now() < this.artistIdExtensionProbe.expiresAt) {
      return this.artistIdExtensionProbe.supported;
    }

    const probe: { supported: Promise<boolean>; expiresAt: number } = {
      expiresAt: Infinity,
      supported: this.request<{ openSubsonicExtensions?: { name: string; versions: number[] }[] }>(
        "getOpenSubsonicExtensions", {}, config,
      ).then(({ openSubsonicExtensions }) => {
        const supported = openSubsonicExtensions?.some(({ name, versions }) =>
          name === "topSongsByArtistId" && versions.includes(1)) ?? false;
        probe.expiresAt = Date.now() + EXTENSION_PROBE_TTL_MS;
        return supported;
      }).catch(() => {
        probe.expiresAt = Date.now() + EXTENSION_PROBE_RETRY_MS;
        return false;
      }),
    };
    this.artistIdExtensionProbe = probe;
    return probe.supported;
  }

  private async listPlaylists(config: SubsonicConfig): Promise<Playlist[]> {
    const result = await this.request<{ playlists?: { playlist?: SubsonicPlaylist[] } }>("getPlaylists", {}, config);
    return (result.playlists?.playlist ?? []).map((playlist) => this.mapPlaylist(playlist));
  }

  private getSearchPlaylists(config: SubsonicConfig): Promise<Playlist[]> {
    const cache = this.playlistSearchCache ??= { expiresAt: 0 };
    if (Date.now() < cache.expiresAt) return Promise.resolve(cache.items ?? []);

    const refresh = cache.refresh ??= this.listPlaylists(config).then((items) => {
      cache.items = items;
      cache.expiresAt = Date.now() + PLAYLIST_SEARCH_TTL_MS;
      return items;
    }).catch((err: unknown) => {
      this.logger?.debug({
        endpoint: "getPlaylists",
        reason: err instanceof SubsonicError ? err.message : "Subsonic 歌单读取失败",
      }, "Subsonic playlist search degraded");
      cache.expiresAt = Date.now() + PLAYLIST_SEARCH_RETRY_MS;
      return cache.items ?? [];
    }).finally(() => { cache.refresh = undefined; });

    // Serve the last list during refresh. On a cold cache, leave the request
    // running for future searches after the current search's wait budget ends.
    if (cache.items) return Promise.resolve(cache.items);
    return new Promise((resolve) => {
      const timeout = setTimeout(() => resolve([]), PLAYLIST_SEARCH_WAIT_MS);
      void refresh.then((items) => {
        clearTimeout(timeout);
        resolve(items);
      });
    });
  }

  getUserPlaylists(): Promise<Playlist[]> { return this.listPlaylists(this.config); }
  async getRecommendPlaylists(): Promise<Playlist[]> { return []; }

  async getLyrics(id: string): Promise<LyricLine[]> {
    const config = this.config;
    try {
      const { lyricsList } = await this.request<{ lyricsList?: { structuredLyrics?: StructuredLyrics[] } }>(
        "getLyricsBySongId", { id }, config,
      );
      let plain: LyricLine[] = [];
      for (const lyrics of lyricsList?.structuredLyrics ?? []) {
        const lines = lyrics.synced === false ? [] : (lyrics.line ?? []).filter((line): line is { start: number; value: string } =>
          typeof line.start === "number" && Number.isFinite(line.start));
        if (lines.length) {
          const offset = lyrics.offset ?? 0;
          return lines.map((line) => ({
            time: (line.start - offset) / 1000, text: line.value,
          })).sort((a, b) => a.time - b.time);
        }
        if (!plain.length) plain = this.plainLyrics((lyrics.line ?? []).map((line) => line.value).join("\n"));
      }
      if (plain.length) return plain;
    } catch {
      // Older Subsonic servers only provide the artist/title lookup.
    }
    try {
      const song = await this.song(id, config);
      if (!song?.title) return [];
      const { lyrics } = await this.request<{ lyrics?: { value?: string } }>(
        "getLyrics", { ...(song.artist ? { artist: song.artist } : {}), title: song.title }, config,
      );
      const text = lyrics?.value ?? "";
      const timed = parseLyrics(text);
      return timed.length ? timed : this.plainLyrics(text);
    } catch {
      return [];
    }
  }

  private plainLyrics(text: string): LyricLine[] {
    const trimmed = text.trim();
    return trimmed ? trimmed.split(/\r?\n/).map((line) => ({ time: 0, text: line, synced: false })) : [];
  }

  async getCover(id: string, size = 300): Promise<{ data: Buffer; contentType: string } | null> {
    if (!isCoverId(id)) return null;
    return this.fetchCover(this.url("getCoverArt", { id, size }));
  }

  private async fetchCover(
    url: URL,
    checkTarget = false,
    hops = 0,
    signal = AbortSignal.timeout(COVER_TOTAL_TIMEOUT_MS),
  ): Promise<{ data: Buffer; contentType: string } | null> {
    if (signal.aborted) return null;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    // Node skips a custom DNS lookup for literal addresses.
    if (checkTarget && isIP(host) && isForbiddenAddress(host)) return null;
    try {
      const res = await http.get<Buffer>(url.href, {
        responseType: "arraybuffer", maxContentLength: COVER_LIMIT, signal,
        ...(checkTarget ? coverSocket : {}),
        validateStatus: (status) => (status >= 200 && status < 400) || status === 404,
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers["location"];
        if (hops >= COVER_REDIRECT_LIMIT || !location) return null;
        let next: URL;
        try {
          next = new URL(String(location), url);
        } catch {
          return null;
        }
        if ((next.protocol !== "http:" && next.protocol !== "https:") || next.username || next.password) return null;
        if (next.origin !== url.origin && hasUrlAuthentication(next)) return null;
        return this.fetchCover(next, true, hops + 1, signal);
      }
      const contentType = String(res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      return res.status === 200 && RASTER_TYPES.has(contentType) ? { data: res.data, contentType } : null;
    } catch {
      return null;
    }
  }

  async getProfileCover(coverUrl: string): Promise<Buffer | null> {
    const resolved = coverUrl.startsWith(`${COVER_PATH}?`) ? coverUrl : this.coverUrl(coverUrl);
    if (resolved.startsWith(`${COVER_PATH}?`)) {
      const id = new URLSearchParams(resolved.slice(COVER_PATH.length)).get("id");
      return id ? (await this.getCover(id, 200))?.data ?? null : null;
    }
    const absolute = absoluteHttpUrl(resolved);
    return absolute ? (await this.fetchCover(absolute, true))?.data ?? null : null;
  }

  getAuthStatus(): Promise<AuthStatus> {
    if (this.authProbe && Date.now() < this.authProbe.expiresAt) return this.authProbe.status;

    const probe = this.testConnection().then(({ ok: loggedIn }) => {
      // configure() can replace the connection while this ping is in flight.
      if (this.authProbe?.status === probe) {
        this.authProbe.expiresAt = Date.now() + (loggedIn ? AUTH_SUCCESS_TTL_MS : AUTH_FAILURE_TTL_MS);
      }
      return { loggedIn };
    });
    this.authProbe = { status: probe, expiresAt: Infinity };
    return probe;
  }

  async getQrCode(): Promise<never> { throw new Error("请在设置中配置 Subsonic 连接"); }
  async checkQrCodeStatus(): Promise<"expired"> { return "expired"; }
  setCookie(): void {}
  getCookie(): string { return ""; }
}
