import { normalizeCookie } from "./cookie-normalize.js";
import axios, { type AxiosInstance } from "axios";
import type { Logger } from "../logger.js";
import { RISK_CONTROL_CODE, RiskControlError, SongUrlUnavailable } from "./provider.js";
import type { PlayFailure } from "./provider.js";
import type {
  MusicProvider,
  Song,
  SongUrlResult,
  SongUrlRequestOptions,
  Playlist,
  PlaylistDetail,
  LyricLine,
  SearchResult,
  QrCodeResult,
  AuthStatus,
  Album,
  Artist,
  ArtistDetail,
  ArtistSongPage,
} from "./provider.js";

export function parseLyrics(lrc: string, tlyric?: string): LyricLine[] {
  if (!lrc) return [];

  const parseLine = (
    line: string
  ): { time: number; text: string } | null => {
    const match = line.match(/^\[(\d{2}):(\d{2})\.(\d{2,3})\](.+)$/);
    if (!match) return null;
    const minutes = parseInt(match[1], 10);
    const seconds = parseInt(match[2], 10);
    const ms = parseInt(match[3].padEnd(3, "0"), 10);
    const text = match[4].trim();

    if (/^(作词|作曲|编曲|制作|混音|母带)\s*[:：]/.test(text)) return null;

    return { time: minutes * 60 + seconds + ms / 1000, text };
  };

  const lines: LyricLine[] = [];
  const translationMap = new Map<number, string>();

  if (tlyric) {
    for (const line of tlyric.split("\n")) {
      const parsed = parseLine(line);
      if (parsed) {
        translationMap.set(Math.round(parsed.time * 100), parsed.text);
      }
    }
  }

  for (const line of lrc.split("\n")) {
    const parsed = parseLine(line);
    if (parsed) {
      const timeKey = Math.round(parsed.time * 100);
      lines.push({
        time: parsed.time,
        text: parsed.text,
        translation: translationMap.get(timeKey),
      });
    }
  }

  return lines.sort((a, b) => a.time - b.time);
}

export function mapNeteaseAlbums(raw: any[] | null | undefined): Album[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((a) => ({
    id: String(a.id),
    name: a.name ?? "",
    artist: (a.artists ?? []).map((x: any) => x.name).join(" / "),
    coverUrl: a.picUrl ?? "",
    songCount: a.size ?? 0,
    platform: "netease",
  }));
}

export function mapNeteaseArtists(raw: any[] | null | undefined): Artist[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((a: any) => ({
    id: String(a.id),
    name: a.name ?? "",
    avatarUrl: a.picUrl ?? a.img1v1Url ?? "",
    aliases: (a.alias ?? a.alia ?? []).filter(
      (x: unknown): x is string => typeof x === "string" && x.length > 0
    ),
    songCount: a.musicSize ?? undefined,
    albumCount: a.albumSize ?? undefined,
    platform: "netease",
  }));
}

export function mapNeteaseSongs(raw: any[] | null | undefined): Song[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((s: any) => ({
    id: String(s.id),
    name: s.name,
    artist: (s.ar ?? s.artists ?? []).map((a: any) => a.name).join(" / "),
    album: s.al?.name ?? s.album?.name ?? "",
    duration: Math.round((s.dt ?? s.duration ?? 0) / 1000),
    coverUrl: s.al?.picUrl ?? s.album?.picUrl ?? "",
    platform: "netease",
    // fee: 0=free, 1=VIP, 4=album-only, 8=free low-quality (plays in full, NOT vip)
    vip: s.fee === 1 || s.fee === 4,
  }));
}

/** 解析网易云 freeTrialInfo → 试听秒数；无片段（VIP/免费）返回 undefined。
 *  真实字段 {start,end} 单位秒；容忍 begin/trialBegin 别名 + 毫秒兜底（end>1000）。 */
export function parseNeteaseTrial(item: any): number | undefined {
  const t = item?.freeTrialInfo;
  if (!t || typeof t !== "object") return undefined;
  const start = Number(t.start ?? t.begin ?? t.trialBegin ?? 0);
  const end = Number(t.end ?? t.trialEnd);
  if (!Number.isFinite(end) || end <= start) return undefined;
  const secs = end > 1000 ? (end - start) / 1000 : end - start;
  return Math.round(secs);
}

/**
 * Recognise NetEase's IP risk control inside an axios error. The status alone
 * is not enough — axios reports every 4xx as ERR_BAD_REQUEST — so the body has
 * to be read. See RiskControlError for the measured behaviour.
 */
function riskControlFrom(err: unknown): RiskControlError | null {
  const e = err as {
    response?: { status?: number; data?: { code?: number } };
  };
  if (e?.response?.status === 400 && e.response.data?.code === RISK_CONTROL_CODE) {
    return new RiskControlError("网易云请求被风控拦截 (-460)");
  }
  return null;
}

/**
 * Classify a 200-with-no-URL answer.
 *
 * `/song/url/v1` reports "no URL here" for at least four unrelated reasons, and
 * they need different fixes: open a membership, pick another track, drop the
 * quality, or just wait. The response does carry enough to tell them apart
 * (`code`, `fee`, `payed`, `level`), and not reading those fields is exactly
 * why every one of them reached the user as 「区域/版权限制」.
 *
 * Field meanings (NetEase):
 *   fee 0 = free, 1 = VIP, 4 = album-only purchase, 8 = free / low quality
 *   payed 1 = this account already paid for it
 *   code 404 on the item = the id does not resolve to a playable track
 */
export function diagnoseNeteaseMiss(
  songId: string,
  level: string,
  item: Record<string, any> | undefined,
  body: Record<string, any> | undefined,
): PlayFailure {
  const upstream = {
    code: item?.code ?? body?.code,
    fee: item?.fee,
    payed: item?.payed,
    level: item?.level ?? level,
    br: item?.br,
    freeTrial: Boolean(item?.freeTrialInfo),
  };
  const suffix = `（${String(upstream.level)}）`;
  const base = { platform: "netease" as const, songId, upstream };

  if (!item) {
    return {
      ...base,
      code: "unknown",
      message: `音源没有返回该曲目${suffix}`,
    };
  }
  if (upstream.code === 404) {
    return {
      ...base,
      code: "no_copyright",
      message: `无版权或已下架${suffix}`,
    };
  }
  const fee = typeof upstream.fee === "number" ? upstream.fee : -1;
  if ((fee === 1 || fee === 4) && !upstream.payed) {
    return {
      ...base,
      code: "vip_required",
      message: fee === 4 ? `需要购买该专辑${suffix}` : `需要会员${suffix}`,
    };
  }
  // Everything else that has the track but no URL is a per-level restriction:
  // the same id often plays at another level (measured: 192k OK while both
  // 320k and 128k returned null).
  return {
    ...base,
    code: "quality_denied",
    message: `当前音质无播放权限${suffix}`,
  };
}

// NetEase quality levels: standard(128k) higher(192k) exhigh(320k) lossless(flac) hires(hi-res) jyeffect jymaster
export const NETEASE_QUALITY_LEVELS = [
  { value: "standard", label: "标准 (128kbps)", bitrate: 128 },
  { value: "higher", label: "较高 (192kbps)", bitrate: 192 },
  { value: "exhigh", label: "极高 (320kbps)", bitrate: 320 },
  { value: "lossless", label: "无损 (FLAC)", bitrate: 900 },
  { value: "hires", label: "Hi-Res", bitrate: 1500 },
  { value: "jymaster", label: "超清母带", bitrate: 4000 },
] as const;

function getPlaybackUserAgent(cookie: string): string {
  let decoded = cookie;
  try {
    decoded = decodeURIComponent(cookie);
  } catch {
    // A malformed cookie escape must not prevent a playback request.
  }
  // The sidecar's cookie parser keeps the last value of a repeated key.
  const platform = [...decoded.matchAll(/(?:^|;)\s*os\s*=\s*([^;=]*)(?=;|$)/g)].at(-1)?.[1].trim();
  // NCM API 4.32.0 defaults cookie profiles to PC but eapi's UA to iPhone.
  // Match its client profiles here, and scope the override to playback only.
  switch (platform) {
    case "android":
      return "NeteaseMusic/9.1.65.240927161425(9001065);Dalvik/2.1.0 (Linux; U; Android 14; 23013RK75C Build/UKQ1.230804.001)";
    case "iphone":
      return "NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)";
    case "linux":
      return "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36";
    default:
      return "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/3.0.18.203152";
  }
}

interface NeteasePlaylistSummary {
  id: string | number;
  name: string;
  coverImgUrl?: string;
  picUrl?: string;
  trackCount?: number;
  cloudTrackCount?: number;
  trackIds?: { id: string | number }[] | null;
}

export class NeteaseProvider implements MusicProvider {
  readonly platform = "netease" as const;
  private api: AxiosInstance;
  private cookie = "";
  private quality = "exhigh";
  private readonly baseUrl: string;

  constructor(baseUrl: string, private readonly logger: Pick<Logger, "warn"> = console) {
    this.baseUrl = baseUrl;
    this.api = axios.create({
      baseURL: baseUrl,
      timeout: 10000,
    });
  }

  setQuality(quality: string): void {
    this.quality = quality;
  }

  getQuality(): string {
    return this.quality;
  }

  private get cookieParams(): Record<string, string> {
    return this.cookie ? { cookie: this.cookie } : {};
  }

  private async mapPlaylistCards(rows: NeteasePlaylistSummary[], cookie: Record<string, string>): Promise<Playlist[]> {
    const lookups: number[] = [];
    const cards = rows.map((row, index): Playlist => {
      const id = String(row.id);
      let songCount = row.trackCount ?? 0;
      if (Array.isArray(row.trackIds) && row.trackIds.length > 0) {
        songCount = row.trackIds.length;
      } else if ((row.cloudTrackCount ?? 0) > 0) {
        lookups.push(index);
      }
      return { id, name: row.name, coverUrl: row.coverImgUrl ?? row.picUrl ?? "", songCount, platform: "netease" };
    });
    if (lookups.length === 0) return cards;

    // Count enrichment is optional: a slow detail service must not delay the
    // whole library or search by a separate request timeout for every card.
    const controller = new AbortController();
    const deadline = Date.now() + 5000;
    const timer = setTimeout(() => controller.abort(), 5000);
    let next = 0;
    const enrich = async () => {
      while (!controller.signal.aborted && Date.now() < deadline && next < lookups.length) {
        const index = lookups[next++];
        try {
          // Cloud counts may overlap the list count or be hidden from this account.
          const detail = await this.getPlaylistDetail(cards[index].id, cookie, controller.signal);
          if (!controller.signal.aborted && Date.now() < deadline) {
            cards[index].songCount = detail?.songCount ?? cards[index].songCount;
          }
        } catch {
          // Keep the list count on failure or cancellation at the shared deadline.
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(4, lookups.length) }, enrich));
    } finally {
      clearTimeout(timer);
    }
    return cards;
  }

  async search(query: string, limit = 20, offset = 0): Promise<SearchResult> {
    const cookie = this.cookieParams;
    // /cloudsearch supports offset for every type. Songs, playlists (type 1000)
    // and albums (type 10) are all limit/offset-driven so the web can page past
    // the first page (playlists/albums were previously hardcoded to limit: 10).
    const [songRes, playlistRes, albumRes, artistRes] = await Promise.all([
      this.api.get("/cloudsearch", {
        params: { keywords: query, type: 1, limit, offset, ...cookie },
      }),
      this.api.get("/cloudsearch", {
        params: {
          keywords: query,
          type: 1000,
          limit,
          offset,
          ...cookie,
        },
      }),
      this.api.get("/cloudsearch", {
        params: { keywords: query, type: 10, limit, offset, ...cookie },
      }),
      this.api.get("/cloudsearch", {
        params: { keywords: query, type: 100, limit, offset, ...cookie },
      }),
    ]);

    const songs: Song[] = mapNeteaseSongs(songRes.data?.result?.songs);

    const playlists = await this.mapPlaylistCards(playlistRes.data?.result?.playlists ?? [], cookie);

    const albums = mapNeteaseAlbums(albumRes.data?.result?.albums);

    const artists = mapNeteaseArtists(artistRes.data?.result?.artists);

    return { songs, playlists, albums, artists };
  }

  async getSongUrl(songId: string, quality?: string, options?: SongUrlRequestOptions): Promise<SongUrlResult | null> {
    const level = quality ?? this.quality;
    let res;
    try {
      res = await this.api.get("/song/url/v1", {
        params: {
          id: songId, level, ua: getPlaybackUserAgent(this.cookie), ...this.cookieParams,
          // The embedded sidecar caches successful responses for two minutes.
          ...(options?.refresh && { timestamp: Date.now() }),
        },
      });
    } catch (err) {
      // -460 arrives as HTTP 400, and left as-is it looks like "this track is
      // unavailable" to every caller. Surface it as its own error type so the
      // retry layer can wait out the risk-control window instead of giving up.
      const risk = riskControlFrom(err);
      if (risk) throw risk;
      throw err;
    }
    const item = res.data?.data?.[0];
    const url = item?.url;
    // A bare `null` here forced every caller to invent an explanation, and the
    // one they invented was 「区域/版权限制」 — wrong for a lapsed membership, for
    // a delisted track, and for a quality the account cannot stream. Throw the
    // reason instead; the retry layer still spends its budget, it just stops
    // lying about why nothing worked.
    if (!url) throw new SongUrlUnavailable(diagnoseNeteaseMiss(songId, level, item, res.data));
    return { url, trialDuration: parseNeteaseTrial(item) };
  }

  /**
   * Levels to fall back to when the configured one returns no URL.
   *
   * NetEase does not offer a continuous quality ladder per track: measured on a
   * real library, a track can be available at "higher" (192k) while BOTH
   * "exhigh" (320k) and "standard" (128k) answer `url: null`. So the caller must
   * sweep every level BELOW the current one instead of assuming "just drop to
   * the cheapest".
   */
  getFallbackQualities(): string[] {
    const order = NETEASE_QUALITY_LEVELS.map((l) => l.value as string);
    const index = order.indexOf(this.quality);
    if (index <= 0) return [];
    // order is low→high, so everything before the current level reversed gives
    // best→worst below it (exhigh → ["higher", "standard"]).
    return order.slice(0, index).reverse();
  }

  async getSongDetail(songId: string): Promise<Song | null> {
    const res = await this.api.get("/song/detail", {
      params: { ids: songId, ...this.cookieParams },
    });
    return mapNeteaseSongs(res.data?.songs)[0] ?? null;
  }

  async getPlaylistSongs(playlistId: string): Promise<Song[]> {
    const cookie = this.cookieParams;
    const res = await this.api.get("/playlist/detail", {
      params: { id: playlistId, ...cookie },
    });
    const trackIds: { id: number | string }[] = res.data?.playlist?.trackIds;
    if (!Array.isArray(trackIds)) throw new Error("网易云返回的歌单曲目列表无效");
    // Song detail accepts at most 1000 IDs. Page over the playlist snapshot
    // so missing details for unavailable tracks cannot hide a later batch.
    const batchSize = 1000;
    const songs: Song[] = [];
    for (let offset = 0; offset < trackIds.length; offset += batchSize) {
      const ids = trackIds.slice(offset, offset + batchSize).map(track => String(track.id));
      const details = await this.api.post("/song/detail", {
        ids: ids.join(","),
        // Match /playlist/track/all's detail lookup; /song/detail defaults to weapi.
        crypto: "eapi",
        ...cookie,
      }, {
        // The sidecar's URL-based cache cannot distinguish POST bodies.
        headers: { "x-apicache-bypass": "1" },
      });
      if (!Array.isArray(details.data?.songs)) throw new Error("网易云返回的歌曲详情无效");
      const byId = new Map(mapNeteaseSongs(details.data.songs).map(song => [song.id, song]));
      for (const id of ids) {
        const song = byId.get(id);
        if (song) songs.push(song);
      }
    }
    if (songs.length < trackIds.length) {
      this.logger.warn({
        playlistId,
        expectedCount: trackIds.length,
        matchedCount: songs.length,
        missingCount: trackIds.length - songs.length,
      }, "NetEase playlist track IDs missing song details");
    }
    return songs;
  }

  async getRecommendPlaylists(): Promise<Playlist[]> {
    const cookie = this.cookieParams;
    const res = await this.api.get("/personalized", {
      params: { limit: 10, ...cookie },
    });
    return this.mapPlaylistCards(res.data?.result ?? [], cookie);
  }

  async getAlbumSongs(albumId: string): Promise<Song[]> {
    const res = await this.api.get("/album", {
      params: { id: albumId, ...this.cookieParams },
    });
    return mapNeteaseSongs(res.data?.songs);
  }

  async getArtistDetail(artistId: string): Promise<ArtistDetail | null> {
    // /artists returns { artist, hotSongs }; the hot songs are fetched
    // separately via /artist/songs (order=hot) so the artist page's three
    // upstream calls stay independent of each other.
    const res = await this.api.get("/artists", {
      params: { id: artistId, ...this.cookieParams },
    });
    const a = res.data?.artist;
    if (!a) return null;
    return {
      ...mapNeteaseArtists([a])[0],
      description: a.briefDesc ?? "",
    };
  }

  async getArtistSongs(artistId: string, limit = 50): Promise<Song[]> {
    const res = await this.api.get("/artist/songs", {
      params: {
        id: artistId,
        limit,
        offset: 0,
        order: "hot",
        ...this.cookieParams,
      },
    });
    return mapNeteaseSongs(res.data?.songs);
  }

  async getArtistAlbums(artistId: string, limit = 20): Promise<Album[]> {
    const res = await this.api.get("/artist/album", {
      params: { id: artistId, limit, offset: 0, ...this.cookieParams },
    });
    return mapNeteaseAlbums(res.data?.hotAlbums);
  }

  /**
   * Full catalogue page for the artist page's "全部歌曲" list: /artist/songs
   * supports real offset paging (Adele reports total 345 with more=true, and
   * offset=50/100/150 each return a fresh slice of 50). order=hot keeps the page
   * ordering identical to getArtistSongs so the hot preview and the full list
   * are one continuous ranking.
   */
  async getArtistAllSongs(artistId: string, offset = 0, limit = 50): Promise<ArtistSongPage> {
    const safeOffset = Math.max(0, Math.trunc(offset) || 0);
    const safeLimit = Math.max(1, Math.min(Math.trunc(limit) || 50, 100));
    const res = await this.api.get("/artist/songs", {
      params: {
        id: artistId,
        limit: safeLimit,
        offset: safeOffset,
        order: "hot",
        ...this.cookieParams,
      },
    });
    const songs = mapNeteaseSongs(res.data?.songs);
    const reported = Number(res.data?.total);
    const total = Number.isFinite(reported) && reported > 0 ? reported : safeOffset + songs.length;
    const more = res.data?.more;
    const hasMore =
      typeof more === "boolean" ? more : safeOffset + songs.length < total;
    return { songs, total, hasMore };
  }

  async getLyrics(songId: string): Promise<LyricLine[]> {
    const res = await this.api.get("/lyric", {
      params: { id: songId, ...this.cookieParams },
    });
    return parseLyrics(
      res.data?.lrc?.lyric ?? "",
      res.data?.tlyric?.lyric
    );
  }

  async getQrCode(): Promise<QrCodeResult> {
    const keyRes = await this.api.get("/login/qr/key", {
      params: { timestamp: Date.now() },
    });
    const key = keyRes.data?.data?.unikey ?? "";
    const createRes = await this.api.get("/login/qr/create", {
      params: { key, qrimg: true },
    });
    return {
      qrUrl: createRes.data?.data?.qrurl ?? "",
      qrImg: createRes.data?.data?.qrimg ?? "",
      key,
    };
  }

  async checkQrCodeStatus(
    key: string
  ): Promise<"waiting" | "scanned" | "confirmed" | "expired"> {
    const { status, cookie } = await this.pollQrLogin(key);
    if (cookie) this.cookie = cookie;
    return status;
  }

  /**
   * Poll a QR login and hand back the resulting cookie WITHOUT storing it on
   * this provider — for a web user linking their own account (#164), which
   * must never replace the bot's shared login.
   */
  async pollQrLogin(
    key: string
  ): Promise<{ status: "waiting" | "scanned" | "confirmed" | "expired"; cookie?: string }> {
    const res = await this.api.get("/login/qr/check", {
      params: { key, timestamp: Date.now() },
    });
    switch (res.data?.code) {
      case 801:
        return { status: "waiting" };
      case 802:
        return { status: "scanned" };
      case 803:
        return res.data?.cookie
          ? { status: "confirmed", cookie: res.data.cookie }
          : { status: "confirmed" };
      default:
        return { status: "expired" };
    }
  }

  /**
   * A provider for the same API server logged in as another account (#164):
   * a web user's personal FM uses their own taste instead of the shared login.
   */
  withCookie(cookie: string): NeteaseProvider {
    const view = new NeteaseProvider(this.baseUrl, this.logger);
    view.setQuality(this.quality);
    view.setCookie(cookie);
    return view;
  }

  async sendSmsCode(phone: string): Promise<boolean> {
    const res = await this.api.get("/captcha/sent", {
      params: { phone },
    });
    return res.data?.code === 200;
  }

  async loginWithSms(phone: string, code: string): Promise<boolean> {
    const res = await this.api.get("/captcha/verify", {
      params: { phone, captcha: code },
    });
    if (res.data?.cookie) {
      this.cookie = res.data.cookie;
    }
    return res.data?.code === 200;
  }

  setCookie(cookie: string): void {
    // Normalised so a pasted `Set-Cookie` line cannot put Max-Age/Expires/Path
    // into the query string — that is what made the sidecar answer 400.
    this.cookie = normalizeCookie(cookie);
  }

  getCookie(): string {
    return this.cookie;
  }

  async getAuthStatus(): Promise<AuthStatus> {
    if (!this.cookie) return { loggedIn: false };
    try {
      const res = await this.api.get("/login/status", {
        params: { ...this.cookieParams },
      });
      const profile = res.data?.data?.profile;
      if (profile) {
        return {
          loggedIn: true,
          nickname: profile.nickname,
          avatarUrl: profile.avatarUrl,
        };
      }
    } catch {
      // ignore
    }
    return { loggedIn: false };
  }

  async getPersonalFm(): Promise<Song[]> {
    const res = await this.api.get("/personal_fm", {
      params: { ...this.cookieParams },
    });
    return mapNeteaseSongs(res.data?.data);
  }

  async getDailyRecommendSongs(): Promise<Song[]> {
    const res = await this.api.get("/recommend/songs", {
      params: { ...this.cookieParams },
    });
    return mapNeteaseSongs(res.data?.data?.dailySongs);
  }

  async getPlaylistDetail(playlistId: string, cookie = this.cookieParams, signal?: AbortSignal): Promise<PlaylistDetail | null> {
    const res = await this.api.get("/playlist/detail", {
      params: { id: playlistId, ...cookie },
      ...(signal && { signal }),
    });
    const p = res.data?.playlist;
    if (!p) return null;
    return {
      id: String(p.id),
      name: p.name ?? "",
      description: p.description ?? "",
      coverUrl: p.coverImgUrl ?? "",
      songCount: Array.isArray(p.trackIds) ? p.trackIds.length : p.trackCount ?? 0,
    };
  }

  async getUserPlaylists(): Promise<Playlist[]> {
    const cookie = this.cookieParams;
    // First get user ID from login status
    const statusRes = await this.api.get("/login/status", {
      params: { ...cookie },
    });
    const uid = statusRes.data?.data?.profile?.userId;
    if (!uid) return [];

    const res = await this.api.get("/user/playlist", {
      params: { uid, ...cookie },
    });
    return this.mapPlaylistCards(res.data?.playlist ?? [], cookie);
  }
}
