import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, vi } from "vitest";
import { normalizeCookie } from "./cookie-normalize.js";
import { RiskControlError, SongUrlUnavailable } from "./provider.js";
import {
  parseLyrics,
  mapNeteaseAlbums,
  mapNeteaseSongs,
  mapNeteaseArtists,
  parseNeteaseTrial,
  NeteaseProvider,
} from "./netease.js";

describe("NeteaseProvider playback user agent", () => {
  it("matches the playback UA to each account's platform without changing cookies or other requests", async () => {
    const requests: URL[] = [];
    const server = createServer((req, res) => {
      requests.push(new URL(req.url!, "http://localhost"));
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ code: 200, data: [{ url: "https://example.com/song.mp3" }] }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const provider = new NeteaseProvider(
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      );
      const cases = [
        ["", "NeteaseMusicDesktop"],
        ["MUSIC_U=shared", "NeteaseMusicDesktop"],
        ["MUSIC_U=shared; os=pc", "NeteaseMusicDesktop"],
        ["MUSIC_U=shared; os=android", "Android"],
        ["MUSIC_U=shared; os=android; os=iphone", "iPhone"],
        ["MUSIC_U=shared; os=iphone", "iPhone"],
        ["MUSIC_U=shared; os=linux", "Linux"],
        ["MUSIC_U=shared; os=unknown", "NeteaseMusicDesktop"],
        ["MUSIC_U=shared; os=%69phone", "iPhone"],
        ["MUSIC_U=shared; os=%invalid", "NeteaseMusicDesktop"],
      ];
      for (const [cookie, uaFamily] of cases) {
        provider.setCookie(cookie);
        expect(await provider.getSongUrl("1", "standard")).toMatchObject({ url: "https://example.com/song.mp3" });
        const params = requests.at(-1)!.searchParams;
        expect(params.get("ua")).toContain(uaFamily);
        expect(params.get("level")).toBe("standard");
        const normalized = normalizeCookie(cookie);
        expect(params.get("cookie")).toBe(normalized || null);
        expect(provider.getCookie()).toBe(normalized);
      }

      provider.setCookie("MUSIC_U=shared; os=pc");
      const personal = provider.withCookie("MUSIC_U=personal; os=android");
      await personal.getSongUrl("2");
      expect(requests.at(-1)!.searchParams.get("ua")).toContain("Android");
      expect(requests.at(-1)!.searchParams.get("cookie")).toBe("MUSIC_U=personal; os=android");
      await provider.getSongUrl("3");
      expect(requests.at(-1)!.searchParams.get("ua")).toContain("NeteaseMusicDesktop");
      expect(provider.getCookie()).toBe("MUSIC_U=shared; os=pc");

      requests.length = 0;
      await provider.search("hello");
      await provider.getQrCode();
      expect(requests).toHaveLength(6);
      expect(requests.every((url) => !url.searchParams.has("ua"))).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });
});

describe("NetEase adapter", () => {
  it("parses LRC format lyrics", () => {
    const lrc = `[00:00.00] 作词 : 周杰伦
[00:01.00] 作曲 : 周杰伦
[00:12.50]故事的小黄花
[00:15.80]从出生那年就飘着`;

    const lines = parseLyrics(lrc);
    expect(lines).toHaveLength(2);
    expect(lines[0].time).toBeCloseTo(12.5, 1);
    expect(lines[0].text).toBe("故事的小黄花");
    expect(lines[1].time).toBeCloseTo(15.8, 1);
    expect(lines[1].text).toBe("从出生那年就飘着");
  });

  it("handles empty lyrics", () => {
    const lines = parseLyrics("");
    expect(lines).toHaveLength(0);
  });

  it("merges translation lyrics", () => {
    const lrc = "[00:12.50]Hello world";
    const tlyric = "[00:12.50]你好世界";
    const lines = parseLyrics(lrc, tlyric);
    expect(lines[0].text).toBe("Hello world");
    expect(lines[0].translation).toBe("你好世界");
  });

  it("mapNeteaseAlbums maps raw cloudsearch albums to Album shape", () => {
    const raw = [
      {
        id: 42,
        name: "Album A",
        picUrl: "https://x/p.jpg",
        artists: [{ name: "Artist X" }, { name: "Featured Y" }],
        size: 12,
      },
      {
        id: 99,
        name: "Album B",
        picUrl: "",
        artists: [],
      },
    ];
    expect(mapNeteaseAlbums(raw)).toEqual([
      { id: "42", name: "Album A", artist: "Artist X / Featured Y", coverUrl: "https://x/p.jpg", songCount: 12, platform: "netease" },
      { id: "99", name: "Album B", artist: "", coverUrl: "", songCount: 0, platform: "netease" },
    ]);
  });

  it("mapNeteaseAlbums returns [] for empty/null input", () => {
    expect(mapNeteaseAlbums([])).toEqual([]);
    expect(mapNeteaseAlbums(null as any)).toEqual([]);
    expect(mapNeteaseAlbums(undefined as any)).toEqual([]);
  });

  it("mapNeteaseSongs maps fee to vip flag (1/4 = vip, 0/8 = free)", () => {
    const raw = [
      { id: 1, name: "VIP", ar: [{ name: "A" }], al: { name: "Al", picUrl: "p" }, dt: 180000, fee: 1 },
      { id: 2, name: "Album-only", ar: [], al: { name: "Al", picUrl: "" }, dt: 0, fee: 4 },
      { id: 3, name: "Free", ar: [], al: {}, dt: 0, fee: 0 },
      { id: 4, name: "Free low-quality", ar: [], al: {}, dt: 0, fee: 8 },
    ];
    const out = mapNeteaseSongs(raw);
    expect(out[0].vip).toBe(true);
    expect(out[1].vip).toBe(true);
    expect(out[2].vip).toBe(false);
    expect(out[3].vip).toBe(false); // fee=8 plays in full (low quality), NOT vip
  });

  it("mapNeteaseSongs accepts artists/album/duration aliases (personal_fm shape)", () => {
    const out = mapNeteaseSongs([
      { id: 9, name: "FM", artists: [{ name: "B" }], album: { name: "Al2", picUrl: "p2" }, duration: 200000, fee: 0 },
    ]);
    expect(out[0]).toMatchObject({ artist: "B", album: "Al2", coverUrl: "p2", vip: false });
  });

  it("parseNeteaseTrial maps freeTrialInfo to trial seconds", () => {
    // 无试听（VIP/免费）
    expect(parseNeteaseTrial({})).toBeUndefined();
    expect(parseNeteaseTrial({ freeTrialInfo: null })).toBeUndefined();
    // 标准秒
    expect(parseNeteaseTrial({ freeTrialInfo: { start: 0, end: 30 } })).toBe(30);
    expect(parseNeteaseTrial({ freeTrialInfo: { start: 5, end: 35 } })).toBe(30);
    // 别名容忍 begin/trialBegin
    expect(parseNeteaseTrial({ freeTrialInfo: { begin: 0, end: 30 } })).toBe(30);
    // 毫秒兜底（end>1000）
    expect(parseNeteaseTrial({ freeTrialInfo: { start: 0, end: 30000 } })).toBe(30);
    // 异常 end<=start
    expect(parseNeteaseTrial({ freeTrialInfo: { start: 0, end: 0 } })).toBeUndefined();
  });
});

describe("NeteaseProvider.search pagination", () => {
  function mockProvider() {
    const p = new NeteaseProvider("http://x");
    const get = vi.fn().mockResolvedValue({
      data: { result: { songs: [], playlists: [], albums: [] } },
    });
    (p as any).api = { get };
    return { p, get };
  }

  /** Find the /cloudsearch call whose params.type matches. */
  function callByType(get: ReturnType<typeof vi.fn>, type: number) {
    const call = get.mock.calls.find((c: any[]) => c[1]?.params?.type === type);
    expect(call, `expected a /cloudsearch call with type=${type}`).toBeTruthy();
    return call![1].params as Record<string, unknown>;
  }

  it("forwards offset for songs and uses real limit+offset for playlists/albums", async () => {
    const { p, get } = mockProvider();
    await p.search("hello", 20, 20);

    // songs (type 1): offset forwarded, limit unchanged
    const songs = callByType(get, 1);
    expect(songs.limit).toBe(20);
    expect(songs.offset).toBe(20);

    // playlists (type 1000): limit-driven (NOT hardcoded 10) + offset
    const playlists = callByType(get, 1000);
    expect(playlists.limit).toBe(20);
    expect(playlists.offset).toBe(20);

    // albums (type 10): limit-driven (NOT hardcoded 10) + offset
    const albums = callByType(get, 10);
    expect(albums.limit).toBe(20);
    expect(albums.offset).toBe(20);
  });

  it("defaults offset to 0 (backward compatible)", async () => {
    const { p, get } = mockProvider();
    await p.search("hello", 20);
    expect(callByType(get, 1).offset).toBe(0);
    expect(callByType(get, 1000).offset).toBe(0);
    expect(callByType(get, 10).offset).toBe(0);
  });

  it("requests artists (type=100) and returns them alongside songs/albums/playlists", async () => {
    const p = new NeteaseProvider("http://x");
    const get = vi.fn(async (_path: string, cfg: any) => ({
      data:
        cfg.params.type === 100
          ? { result: { artists: [{ id: 6452, name: "Adele", picUrl: "http://p/1.jpg", musicSize: 120 }] } }
          : { result: { songs: [], playlists: [], albums: [] } },
    }));
    (p as any).api = { get };

    const res = await p.search("adele", 20, 0);

    expect(callByType(get, 100).limit).toBe(20);
    expect(callByType(get, 100).offset).toBe(0);
    expect(res.artists).toEqual([
      {
        id: "6452",
        name: "Adele",
        avatarUrl: "http://p/1.jpg",
        aliases: [],
        songCount: 120,
        albumCount: undefined,
        platform: "netease",
      },
    ]);
  });
});

describe("NeteaseProvider.getPlaylistSongs (#200)", () => {
  function playlistFixture(size: number) {
    const warn = vi.fn();
    const ids = Array.from({ length: size }, (_, i) => i + 1);
    const get = vi.fn().mockResolvedValue({
      data: { playlist: { trackIds: ids.map(id => ({ id })) } },
    });
    const post = vi.fn(async (_path: string, body: { ids: string }) => ({
      data: { songs: body.ids.split(",").reverse().map(id => ({ id: Number(id) })) },
    }));
    const provider = new NeteaseProvider("http://x", { warn }).withCookie("MUSIC_U=test");
    (provider as any).api = { get, post };
    return { provider, ids, get, post, warn };
  }

  it.each([0, 12, 1000, 1360, 2000])("loads %i tracks in playlist order", async size => {
    const { provider, ids, get, post, warn } = playlistFixture(size);
    const songs = await provider.getPlaylistSongs("920292129");
    expect(songs.map(song => song.id)).toEqual(ids.map(String));
    expect(warn).not.toHaveBeenCalled();
    expect(get.mock.calls).toEqual([["/playlist/detail", {
      params: { id: "920292129", cookie: "MUSIC_U=test" },
    }]]);
    expect(post).toHaveBeenCalledTimes(Math.ceil(size / 1000));
    for (let offset = 0; offset < size; offset += 1000) {
      expect(post).toHaveBeenNthCalledWith(offset / 1000 + 1, "/song/detail", {
        ids: ids.slice(offset, offset + 1000).join(","), cookie: "MUSIC_U=test", crypto: "eapi",
      }, { headers: { "x-apicache-bypass": "1" } });
    }
  });

  it("continues past unavailable tracks in an earlier batch", async () => {
    const { provider, post, warn } = playlistFixture(1002);
    post.mockResolvedValueOnce({ data: { songs: [{ id: 1 }] } });
    const songs = await provider.getPlaylistSongs("920292129");
    expect(songs.map(song => song.id)).toEqual(["1", "1001", "1002"]);
    expect(warn.mock.calls).toEqual([[{
      playlistId: "920292129", expectedCount: 1002, matchedCount: 3, missingCount: 999,
    }, "NetEase playlist track IDs missing song details"]]);
  });

  it("propagates a failed batch instead of returning a partial playlist", async () => {
    const { provider, post, warn } = playlistFixture(1360);
    post.mockResolvedValueOnce({ data: { songs: [{ id: 1 }] } })
      .mockRejectedValueOnce(new Error("sidecar unavailable"));
    await expect(provider.getPlaylistSongs("920292129")).rejects.toThrow("sidecar unavailable");
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("NetEase playlist counts (#201)", () => {
  const summaries = [
    { id: 1, trackCount: 2, cloudTrackCount: 233 },
    { id: 2, trackCount: 337, cloudTrackCount: 7 },
    { id: 3, trackCount: 1360, cloudTrackCount: 3 },
    { id: 4, trackCount: 162, trackIds: [] },
    { id: 5, trackCount: 2, cloudTrackCount: 2, trackIds: [] },
    { id: 6, trackCount: 1, cloudTrackCount: 1, trackIds: [{ id: 10 }, { id: 20 }] },
  ];
  const visibleCounts = [235, 344, 1360, 162, 0];

  function fixture(cookie: string) {
    const provider = new NeteaseProvider("http://x").withCookie(cookie);
    const get = vi.fn(async (path: string, { params }: { params: Record<string, unknown> }) => {
      expect(params.cookie).toBe(cookie);
      switch (path) {
        case "/login/status": return { data: { data: { profile: { userId: 1 } } } };
        case "/user/playlist": return { data: { playlist: summaries } };
        case "/personalized": return { data: { result: summaries } };
        case "/cloudsearch": return { data: { result: { playlists: summaries } } };
        case "/playlist/detail": {
          const index = Number(params.id) - 1;
          const count = cookie === "account=owner" ? visibleCounts[index] : summaries[index].trackCount;
          return { data: { playlist: { ...summaries[index], trackIds: Array(count).fill({}) } } };
        }
        default: throw new Error("Unexpected endpoint: " + path);
      }
    });
    (provider as any).api = { get };
    return { provider, get };
  }

  it.each(["library", "recommendations", "search"])("counts visible cloud tracks in %s cards", async entry => {
    const { provider, get } = fixture("account=owner");
    let playlists;
    if (entry === "library") playlists = await provider.getUserPlaylists();
    else if (entry === "recommendations") playlists = await provider.getRecommendPlaylists();
    else playlists = (await provider.search("music")).playlists;
    expect(playlists.map(p => p.songCount)).toEqual([235, 344, 1360, 162, 0, 2]);
    const lookups = get.mock.calls.filter(([path]) => path === "/playlist/detail");
    expect(lookups.map(([, { params }]) => params.id)).toEqual(["1", "2", "3", "5"]);
  });

  it("respects the viewing account in playlist details and library cards", async () => {
    const owner = fixture("account=owner").provider;
    const guest = fixture("account=other").provider;
    expect((await owner.getPlaylistDetail("1"))?.songCount).toBe(235);
    expect((await guest.getPlaylistDetail("1"))?.songCount).toBe(2);
    expect((await guest.getUserPlaylists())[0].songCount).toBe(2);
  });

  it("keeps the card's original count if its detail request fails", async () => {
    const { provider } = fixture("account=owner");
    vi.spyOn(provider, "getPlaylistDetail").mockRejectedValueOnce(new Error("Unavailable"));
    const playlists = await provider.getUserPlaylists();
    expect(playlists.map(p => p.songCount)).toEqual([2, 344, 1360, 162, 0, 2]);
  });
});

describe("mapNeteaseArtists (artist search + detail)", () => {
  it("maps cloudsearch type=100 artist entries", () => {
    const out = mapNeteaseArtists([
      {
        id: 6452,
        name: "Adele",
        picUrl: "http://p/1.jpg",
        alias: ["阿黛尔"],
        musicSize: 120,
        albumSize: 9,
      },
    ]);
    expect(out).toEqual([
      {
        id: "6452",
        name: "Adele",
        avatarUrl: "http://p/1.jpg",
        aliases: ["阿黛尔"],
        songCount: 120,
        albumCount: 9,
        platform: "netease",
      },
    ]);
  });

  it("falls back to img1v1Url/alia and drops non-string or empty aliases", () => {
    const out = mapNeteaseArtists([
      { id: 1, name: "X", img1v1Url: "http://p/2.jpg", alia: ["a", "", null, 3] },
    ]);
    expect(out[0].avatarUrl).toBe("http://p/2.jpg");
    expect(out[0].aliases).toEqual(["a"]);
    expect(out[0].songCount).toBeUndefined();
    expect(out[0].albumCount).toBeUndefined();
  });

  it("returns [] for empty/null input", () => {
    expect(mapNeteaseArtists([])).toEqual([]);
    expect(mapNeteaseArtists(null as any)).toEqual([]);
    expect(mapNeteaseArtists(undefined as any)).toEqual([]);
  });
});

describe("NeteaseProvider per-user login (#164)", () => {
  function withGet(p: NeteaseProvider, impl: (path: string, cfg: any) => any) {
    const get = vi.fn(async (path: string, cfg: any) => ({ data: impl(path, cfg) }));
    (p as any).api = { get, defaults: { baseURL: "http://127.0.0.1:3001" } };
    return get;
  }

  it("pollQrLogin returns the cookie without touching the shared account", async () => {
    const p = new NeteaseProvider("http://127.0.0.1:3001");
    p.setCookie("MUSIC_U=shared");
    withGet(p, () => ({ code: 803, cookie: "MUSIC_U=personal" }));
    expect(await p.pollQrLogin("k")).toEqual({ status: "confirmed", cookie: "MUSIC_U=personal" });
    expect(p.getCookie()).toBe("MUSIC_U=shared");
  });

  it("pollQrLogin maps the waiting / scanned / expired codes", async () => {
    const p = new NeteaseProvider("http://127.0.0.1:3001");
    let code = 801;
    withGet(p, () => ({ code }));
    expect(await p.pollQrLogin("k")).toEqual({ status: "waiting" });
    code = 802;
    expect(await p.pollQrLogin("k")).toEqual({ status: "scanned" });
    code = 800;
    expect(await p.pollQrLogin("k")).toEqual({ status: "expired" });
  });

  it("checkQrCodeStatus still stores the cookie on the shared provider (admin login)", async () => {
    const p = new NeteaseProvider("http://127.0.0.1:3001");
    withGet(p, () => ({ code: 803, cookie: "MUSIC_U=admin" }));
    expect(await p.checkQrCodeStatus("k")).toBe("confirmed");
    expect(p.getCookie()).toBe("MUSIC_U=admin");
  });

  it("withCookie gives a view that fetches FM with the other account's cookie", async () => {
    const p = new NeteaseProvider("http://127.0.0.1:3001");
    p.setCookie("MUSIC_U=shared");
    const personal = p.withCookie("MUSIC_U=personal");
    const get = withGet(personal, () => ({ data: [] }));
    await personal.getPersonalFm();
    expect(get.mock.calls[0][1].params.cookie).toBe("MUSIC_U=personal");
    expect(p.getCookie()).toBe("MUSIC_U=shared");
    expect(personal.platform).toBe("netease");
  });
});

describe("NeteaseProvider.getArtistAllSongs (全部歌曲 paging)", () => {
  const rawSongs = [
    { id: 1, name: "A", artists: [{ name: "X" }], album: { name: "Al" }, duration: 200000, fee: 0 },
    { id: 2, name: "B", artists: [{ name: "X" }], album: { name: "Al" }, duration: 100000, fee: 0 },
  ];

  function withGet(p: NeteaseProvider, impl: (path: string, cfg: any) => any) {
    const get = vi.fn(async (path: string, cfg: any) => ({ data: impl(path, cfg) }));
    (p as any).api = { get };
    return get;
  }

  it("pages /artist/songs with order=hot and reports total/hasMore", async () => {
    const p = new NeteaseProvider("http://x");
    const get = withGet(p, () => ({ songs: rawSongs, total: 345, more: true }));

    const page = await p.getArtistAllSongs("46487", 50, 50);

    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][0]).toBe("/artist/songs");
    expect(get.mock.calls[0][1].params).toMatchObject({
      id: "46487",
      limit: 50,
      offset: 50,
      order: "hot",
    });
    expect(page.songs.map((s) => s.id)).toEqual(["1", "2"]);
    expect(page.total).toBe(345);
    expect(page.hasMore).toBe(true);
  });

  it("derives hasMore from total when the upstream omits `more`", async () => {
    const p = new NeteaseProvider("http://x");
    withGet(p, (_path, cfg) => ({
      songs: rawSongs.slice(cfg.params.offset, cfg.params.offset + cfg.params.limit),
      total: 2,
    }));

    expect((await p.getArtistAllSongs("1", 0, 1)).hasMore).toBe(true);
    expect((await p.getArtistAllSongs("1", 1, 1)).hasMore).toBe(false);
  });

  it("clamps limit to 100, offset to >= 0, and derives a total when absent", async () => {
    const p = new NeteaseProvider("http://x");
    const get = withGet(p, () => ({ songs: rawSongs }));

    const page = await p.getArtistAllSongs("1", -5, 500);

    expect(get.mock.calls[0][1].params).toMatchObject({ limit: 100, offset: 0 });
    expect(page.total).toBe(2);
    expect(page.hasMore).toBe(false);
  });
});

describe("NetEase quality fallback ladder", () => {
  it("offers every lower level, best-first, for the default 320k setting", () => {
    const p = new NeteaseProvider("http://x");
    // Default quality is exhigh (320k) → 192k then 128k.
    expect(p.getFallbackQualities()).toEqual(["higher", "standard"]);
  });

  // The real-world case that produced «点四五次才能播»: a track playable at
  // 192k while BOTH 320k and 128k return null. Dropping only to the cheapest
  // level would still fail, so 192k has to be in the list.
  it("includes intermediate levels, not just the cheapest", () => {
    const p = new NeteaseProvider("http://x");
    p.setQuality("lossless");
    expect(p.getFallbackQualities()).toEqual(["exhigh", "higher", "standard"]);
  });

  it("has nothing to offer once already at the lowest level", () => {
    const p = new NeteaseProvider("http://x");
    p.setQuality("standard");
    expect(p.getFallbackQualities()).toEqual([]);
  });

  it("never proposes a level above the configured one", () => {
    const p = new NeteaseProvider("http://x");
    p.setQuality("higher");
    expect(p.getFallbackQualities()).toEqual(["standard"]);
  });
});

// ---------------------------------------------------------------------------
// Risk control (-460)
//
// Live measurement on a cloud host, same song, same second:
//   GET /song/url/v1?id=1827600686&level=exhigh                  → 400 {"code":-460}
//   GET …&cookie=<account cookie>                                → 200, 320k url
// axios reports both 400s and 200s alike as ERR_BAD_REQUEST when it fails, so
// the body has to be inspected to know whether retrying is worthwhile.
// ---------------------------------------------------------------------------
describe("NetEase risk control (-460)", () => {
  /** Swap the axios instance for a stub — no module mocking needed. */
  function providerWithApi(get: (url: string, cfg: unknown) => Promise<unknown>) {
    const p = new NeteaseProvider("http://127.0.0.1:3001");
    (p as unknown as { api: { get: typeof get } }).api = { get };
    return p;
  }

  function httpError(status: number, data: unknown) {
    const err = new Error(`Request failed with status code ${status}`) as Error & {
      response: unknown;
    };
    err.response = { status, data };
    return err;
  }

  it("turns 400 + code -460 into a RiskControlError", async () => {
    const p = providerWithApi(async () => {
      throw httpError(400, {
        code: -460,
        message: "检测到您的网络环境存在风险，请稍后再试",
      });
    });
    await expect(p.getSongUrl("1827600686")).rejects.toBeInstanceOf(RiskControlError);
  });

  it("returns a fixed risk-control error without exposing the upstream message", async () => {
    const p = providerWithApi(async () => {
      throw httpError(400, { code: -460, message: "upstream sample detail" });
    });
    await expect(p.getSongUrl("1827600686")).rejects.toThrow("网易云请求被风控拦截 (-460)");
  });

  it("does not disguise a genuine bad request", async () => {
    const p = providerWithApi(async () => {
      throw httpError(400, { code: 400, msg: "参数错误" });
    });
    await expect(p.getSongUrl("1")).rejects.not.toBeInstanceOf(RiskControlError);
  });

  it("does not disguise an unrelated 400 without a body code", async () => {
    const p = providerWithApi(async () => {
      throw httpError(400, "<html>Bad Request</html>");
    });
    await expect(p.getSongUrl("1")).rejects.not.toBeInstanceOf(RiskControlError);
  });

  // A 200 with no url is not "the track does not exist" — it is one of five
  // different things, and this used to collapse all of them into a bare null.
  it("names the cause for a 200 that carries no url", async () => {
    const p = providerWithApi(async () => ({ data: { data: [{ url: null, code: 404 }] } }));
    await expect(p.getSongUrl("1")).rejects.toMatchObject({
      failure: { code: "no_copyright" },
    });
  });

  it("returns the url and the trial window on success", async () => {
    const p = providerWithApi(async () => ({
      data: { data: [{ url: "http://cdn.example/x.mp3", freeTrialInfo: { start: 0, end: 60 } }] },
    }));
    const r = await p.getSongUrl("1");
    expect(r?.url).toBe("http://cdn.example/x.mp3");
    expect(r?.trialDuration).toBe(60);
  });

  it("requests a new sidecar cache key for interruption recovery", async () => {
    const get = vi.fn(async (_url: string, _config: unknown) => ({
      data: { data: [{ url: "http://cdn.example/track.mp3" }] },
    }));
    const provider = providerWithApi(get);
    await provider.getSongUrl("1");
    await provider.getSongUrl("1", undefined, { refresh: true });
    expect(get.mock.calls[0][1]).not.toHaveProperty("params.timestamp");
    expect(get.mock.calls[1][1]).toMatchObject({ params: { id: "1", timestamp: expect.any(Number) } });
  });
});

// ---------------------------------------------------------------------------
// Naming the cause of a 200-with-no-URL
//
// `/song/url/v1` says "no URL here" for at least four unrelated reasons and the
// fix differs for each: open a membership, pick another track, drop the quality,
// or wait. Collapsing them into `null` is what produced the catch-all
// 「无法播放（区域/版权限制）」 for a problem that was usually not about copyright.
// ---------------------------------------------------------------------------
describe("NetEase — why a track has no URL", () => {
  /** Resolve and return the thrown error; fails loudly if it does not throw. */
  async function miss(item: Record<string, unknown> | undefined): Promise<any> {
    const p = new NeteaseProvider("http://127.0.0.1:3001");
    (p as unknown as { api: { get: () => Promise<unknown> } }).api = {
      get: async () => ({ data: { data: item ? [item] : [] } }),
    };
    try {
      await p.getSongUrl("1");
    } catch (err) {
      return err;
    }
    throw new Error("expected getSongUrl to throw for a URL-less response");
  }

  it("fee=1 未购买 → 需要会员", async () => {
    const err = await miss({ url: null, code: 200, fee: 1, payed: 0, level: "exhigh" });
    expect(err.failure.code).toBe("vip_required");
    expect(err.failure.message).toMatch(/需要会员/);
  });

  it("fee=4 未购买 → 需要购买专辑（不是「会员」）", async () => {
    const err = await miss({ url: null, code: 200, fee: 4, payed: 0, level: "exhigh" });
    expect(err.failure.code).toBe("vip_required");
    expect(err.failure.message).toMatch(/专辑/);
  });

  it("已付款的曲目不算会员问题", async () => {
    const err = await miss({ url: null, code: 200, fee: 1, payed: 1, level: "exhigh" });
    expect(err.failure.code).toBe("quality_denied");
  });

  it("upstream code 404 → 无版权", async () => {
    const err = await miss({ url: null, code: 404, level: "exhigh" });
    expect(err.failure.code).toBe("no_copyright");
    expect(err.failure.message).toMatch(/无版权|下架/);
  });

  // The measured case that broke the old single-message assumption: a free
  // track (fee=8) with no URL at exhigh that plays fine at higher.
  it("fee=8 且无 URL → 音质受限，而不是版权", async () => {
    const err = await miss({ url: null, code: 200, fee: 8, level: "exhigh" });
    expect(err.failure.code).toBe("quality_denied");
    expect(err.failure.message).toMatch(/音质/);
  });

  it("空 data 数组 → 未知，但仍带得出上游字段", async () => {
    const err = await miss(undefined);
    expect(err.failure.code).toBe("unknown");
    expect(err.failure.upstream).toBeDefined();
  });

  it("把 fee / payed / level 留在 upstream 里供日志使用", async () => {
    const err = await miss({ url: null, code: 200, fee: 8, payed: 0, level: "higher", br: 192000 });
    expect(err.failure.upstream).toMatchObject({ fee: 8, payed: 0, level: "higher", br: 192000 });
  });
});
