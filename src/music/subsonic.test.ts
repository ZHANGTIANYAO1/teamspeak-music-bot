import { createHash } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SubsonicProvider } from "./subsonic.js";
import { subsonicRestUrl } from "../data/config.js";

const password = "测试密码& +";
const song = { id: "track-歌+1", title: "测试曲", artist: "演唱者", album: "专辑", duration: 190, coverArt: "tr-123" };
const artist = { id: "artist/一", name: "Artist & Group", coverArt: "ar-1", albumCount: 2 };
const artistAlbums = [
  { id: "album-1", name: "第一张", songCount: 1, coverArt: "al-1" },
  { id: "album-2", name: "第二张", songCount: 2 },
];
const urls: URL[] = [];
let playlistFailure = false;
let playlistDelay = 0;
let topSongsByArtistId = false;
let extensionProbeFailure = false;
let redirectStatus: 301 | 302 | undefined;
let artistImageUrl: string | undefined;

function send(res: ServerResponse, payload: object = {}) {
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ "subsonic-response": {
    status: "ok", version: "1.16.1", serverVersion: "1.0.0", type: "test-server", ...payload,
  } }));
}

const server = createServer((req, res) => {
  const url = new URL(req.url!, "http://localhost");
  urls.push(url);
  if (req.headers["user-agent"] !== "tsmusicbot/1.0" || req.headers.accept !== "application/json, */*") {
    res.writeHead(403).end();
    return;
  }
  const p = url.searchParams;
  if (p.get("u") !== "listener" || !p.get("s") ||
      p.get("t") !== createHash("md5").update(password + p.get("s")).digest("hex")) {
    send(res, { status: "failed", error: { code: 40, message: url.href } });
    return;
  }
  if (redirectStatus && url.pathname.startsWith("/proxy/rest/")) {
    res.writeHead(redirectStatus, { Location: `/redirect-target${url.search}` }).end();
    return;
  }
  switch (url.pathname) {
    case "/proxy/rest/ping.view":
      return send(res);
    case "/proxy/rest/search3.view": {
      const candidates = Array.from({ length: 6 }, (_, i) => ({ ...song, id: `track-${i}` }));
      const count = Number(p.get("songCount"));
      const offset = Number(p.get("songOffset"));
      return send(res, { searchResult3: {
        song: candidates.slice(offset, offset + count),
        album: Number(p.get("albumCount")) > 0 && Number(p.get("albumOffset")) === 0
          ? [{ id: "album-1", name: "专辑", songCount: 1, coverArt: "al-1" }] : [],
        artist: Number(p.get("artistCount")) > 0 && Number(p.get("artistOffset")) === 0 ? [{ ...artist, artistImageUrl }] : [],
      } });
    }
    case "/proxy/rest/getPlaylists.view": {
      if (playlistFailure) return send(res, { status: "failed", error: { code: 50, message: url.href } });
      const respond = () => send(res, { playlists: { playlist: [{ id: "list/一", name: "同步歌单", songCount: 1 }] } });
      if (playlistDelay) setTimeout(respond, playlistDelay);
      else respond();
      return;
    }
    case "/proxy/rest/getPlaylist.view":
      return send(res, { playlist: { id: p.get("id"), name: "同步歌单", comment: "说明", entry: [song] } });
    case "/proxy/rest/getAlbum.view":
      return send(res, { album: { song: p.get("id") === "album-2" ? [song, { ...song, id: "track-2" }] : [song] } });
    case "/proxy/rest/getAlbumList2.view":
      return send(res, { albumList2: { album: artistAlbums.map((album) => ({ ...album, artist: artist.name })) } });
    case "/proxy/rest/getArtist.view":
      if (p.get("id") === "missing") return send(res, { status: "failed", error: { code: 70 } });
      return send(res, { artist: {
        ...artist, id: p.get("id"), name: p.get("id") === "fallback" ? "Local Artist" : artist.name, album: artistAlbums,
      } });
    case "/proxy/rest/getArtistInfo2.view":
      return p.get("id") === "fallback"
        ? send(res, { status: "failed", error: { code: 0 } })
        : send(res, { artistInfo2: { biography: "艺人介绍" } });
    case "/proxy/rest/getTopSongs.view":
      return send(res, { topSongs: { song: p.get("artist") === artist.name ? [
        { ...song, id: "wrong-artist", artistId: "other" },
        { ...song, id: "top-1", artistId: "collaborator", artists: [{ id: artist.id }] },
        ...(p.get("id") === "same-name" ? [{ ...song, id: "without-artist-id" }] : []),
      ] : [] } });
    case "/proxy/rest/getOpenSubsonicExtensions.view":
      if (extensionProbeFailure) return res.writeHead(503).end();
      return send(res, { openSubsonicExtensions: topSongsByArtistId ? [{ name: "topSongsByArtistId", versions: [1] }] : [] });
    case "/proxy/rest/getSong.view":
      return p.get("id") === "missing"
        ? send(res, { status: "failed", error: { code: 70 } })
        : send(res, { song: p.get("id") === "legacy-plain" ? { ...song, title: "Plain" } : song });
    case "/proxy/rest/getLyricsBySongId.view": {
      const id = p.get("id");
      const untimed = { lang: "und", synced: false, line: [{ value: "Unsynchronized lyrics" }, { value: "Next line" }] };
      return id === "legacy" || id === "legacy-plain"
        ? send(res, { status: "failed", error: { code: 0 } })
        : send(res, { lyricsList: { structuredLyrics: id === "plain" ? [untimed] : [
            untimed, { lang: "zh", synced: true, offset: id === "offset-early" ? 250 : id === "offset-late" ? -250 : 0,
              line: [{ start: 1500, value: "歌词" }] },
          ] } });
    }
    case "/proxy/rest/getLyrics.view":
      return send(res, { lyrics: { value: p.get("title") === "Plain" ? "First\r\n\r\nSecond" : "[00:02.50]旧版歌词" } });
    case "/proxy/rest/scrobble.view":
      return send(res);
    case "/proxy/rest/getCoverArt.view":
      res.setHeader("Content-Type", p.get("id") === "html" ? "text/html" : p.get("id") === "jpg" ? "image/jpg" : "image/png");
      return res.end("cover bytes");
    case "/proxy/rest/stream.view":
      if (req.headers.range !== "bytes=0-4") return res.writeHead(416).end();
      res.writeHead(206, { "Content-Type": "audio/mpeg", "Content-Range": "bytes 0-4/5" });
      return res.end("audio");
    default:
      res.writeHead(404).end();
  }
});

let provider: SubsonicProvider;
let serverUrl: string;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/proxy/rest/`;
  provider = new SubsonicProvider({ serverUrl, username: "listener", password });
});
beforeEach(() => {
  urls.length = 0;
  playlistFailure = false;
  playlistDelay = 0;
  topSongsByArtistId = false;
  extensionProbeFailure = false;
  redirectStatus = undefined;
  artistImageUrl = undefined;
  provider.configure({ serverUrl, username: "listener", password });
});
afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

describe("SubsonicProvider", () => {
  it("authenticates with a fresh salt and exposes safe connection errors", async () => {
    await expect(provider.testConnection()).resolves.toEqual({ ok: true, serverName: "test-server", version: "1.0.0" });
    await expect(provider.testConnection({ serverUrl, username: "listener", password: "wrong" }))
      .resolves.toEqual({ ok: false, error: "Subsonic 用户名或密码错误" });
    expect(urls[0].searchParams.get("s")).not.toBe(urls[1].searchParams.get("s"));
    expect(urls.every((url) => !url.searchParams.has("p"))).toBe(true);
    expect(subsonicRestUrl("https://host/prefix")?.href).toBe("https://host/prefix/rest/");
    expect(subsonicRestUrl("https://user:pass@host/rest")).toBeNull();
  });

  it.each([301, 302] as const)("rejects HTTP %i from API calls and never follows a cover redirect to a loopback host", async (status) => {
    redirectStatus = status;
    const message = `Subsonic 请求失败（HTTP ${status}）`;

    await expect(provider.testConnection()).resolves.toEqual({ ok: false, error: message });
    await expect(provider.getCover("tr-123")).resolves.toBeNull();
    expect(urls.map(({ pathname }) => pathname)).toEqual(["/proxy/rest/ping.view", "/proxy/rest/getCoverArt.view"]);
  });

  it("maps artist art from artistImageUrl when the server sends an absolute URL", async () => {
    artistImageUrl = "https://img.example.test/artist.jpg";
    const result = await provider.search("歌手", 1);
    expect(result.artists?.[0]?.avatarUrl).toBe("https://img.example.test/artist.jpg");
  });

  it("proxies an absolute cover-art endpoint from the configured library without returning authentication", async () => {
    artistImageUrl = new URL("getCoverArt.view?id=ar-1&u=listener&s=fixture&t=fixture", serverUrl).href;
    const result = await provider.search("歌手", 1);
    expect(result.artists?.[0]?.avatarUrl).toBe("/api/music/subsonic/cover?id=ar-1");
  });

  it.each([
    "https://img.example.test/art.jpg?u=listener&s=fixture&t=fixture",
    "https://listener:fixture@img.example.test/art.jpg",
  ])("uses the opaque cover when an artist URL includes authentication", async (url) => {
    artistImageUrl = url;
    const result = await provider.search("歌手", 1);
    expect(result.artists?.[0]?.avatarUrl).toBe("/api/music/subsonic/cover?id=ar-1");
  });

  it("handles absolute cover URLs through the provider's profile cover path", async () => {
    await expect(provider.getProfileCover(new URL("avatar.png", serverUrl).href)).resolves.toBeNull();
    expect(urls).toHaveLength(0);
  });

  it("falls back to coverArt when artistImageUrl only carries an opaque id", async () => {
    artistImageUrl = "ar-1";
    const result = await provider.search("歌手", 1);
    expect(result.artists?.[0]?.avatarUrl).toBe("/api/music/subsonic/cover?id=ar-1");
  });

  it("coalesces concurrent pings, caches successes for 60 seconds, and always tests explicit credentials", async () => {
    const config = { serverUrl, username: "listener", password };
    const client = new SubsonicProvider(config);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const statuses = await Promise.all([client.getAuthStatus(), client.getAuthStatus()]);
      expect(statuses).toEqual([{ loggedIn: true }, { loggedIn: true }]);
      vi.advanceTimersByTime(59_999);
      await expect(client.getAuthStatus()).resolves.toEqual({ loggedIn: true });
      expect(urls).toHaveLength(1);

      await expect(client.testConnection({ ...config, password: "wrong" })).resolves.toMatchObject({ ok: false });
      await expect(client.getAuthStatus()).resolves.toEqual({ loggedIn: true });
      expect(urls).toHaveLength(2);

      vi.advanceTimersByTime(1);
      await expect(client.getAuthStatus()).resolves.toEqual({ loggedIn: true });
      expect(urls).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("expires failed pings after 10 seconds and forgets them when settings change", async () => {
    const config = { serverUrl, username: "listener", password };
    const client = new SubsonicProvider({ ...config, password: "wrong" });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await expect(client.getAuthStatus()).resolves.toEqual({ loggedIn: false });
      vi.advanceTimersByTime(9_999);
      await expect(client.getAuthStatus()).resolves.toEqual({ loggedIn: false });
      expect(urls).toHaveLength(1);
      vi.advanceTimersByTime(1);
      await expect(client.getAuthStatus()).resolves.toEqual({ loggedIn: false });
      expect(urls).toHaveLength(2);

      client.configure(config);
      await expect(client.getAuthStatus()).resolves.toEqual({ loggedIn: true });
      expect(urls).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not use the result of a ping from the previous configuration", async () => {
    const config = { serverUrl, username: "listener", password };
    const client = new SubsonicProvider(config);
    let completeOldPing!: (value: { ok: boolean }) => void;
    vi.spyOn(client, "testConnection").mockImplementationOnce(() => new Promise((resolve) => {
      completeOldPing = resolve;
    }));
    const oldStatus = client.getAuthStatus();
    client.configure({ ...config, password: "wrong" });
    await expect(client.getAuthStatus()).resolves.toEqual({ loggedIn: false });
    completeOldPing({ ok: true });
    await oldStatus;
    await expect(client.getAuthStatus()).resolves.toEqual({ loggedIn: false });
    expect(urls).toHaveLength(1);
  });

  it("does not request metadata or playlists for blank searches", async () => {
    await expect(provider.search("")).resolves.toEqual({ songs: [], albums: [], artists: [], playlists: [] });
    await expect(provider.search(" \t ")).resolves.toEqual({ songs: [], albums: [], artists: [], playlists: [] });
    expect(urls).toHaveLength(0);
  });

  it("keeps successful search results and logs a sanitized playlist failure", async () => {
    const debug = vi.fn();
    const client = new SubsonicProvider({ serverUrl, username: "listener", password }, { debug });
    playlistFailure = true;
    const result = await client.search(" 歌手 ");
    expect(result.songs).not.toHaveLength(0);
    expect(result.albums).not.toHaveLength(0);
    expect(result.artists).not.toHaveLength(0);
    expect(result.playlists).toEqual([]);
    expect(debug).toHaveBeenCalledExactlyOnceWith(
      { endpoint: "getPlaylists", reason: "Subsonic 账户无权执行此操作" },
      "Subsonic playlist search degraded",
    );
    expect(urls.find((url) => url.pathname.endsWith("/search3.view"))?.searchParams.get("query")).toBe("歌手");
  });

  it("uses standard counts and offsets for search3", async () => {
    const first = await provider.search("歌手", 2);
    const second = await provider.search("歌手", 2, 2);
    expect(first.songs.map(({ id }) => id)).toEqual(["track-0", "track-1"]);
    expect(second.songs.map(({ id }) => id)).toEqual(["track-2", "track-3"]);
    expect(first.albums[0]).toMatchObject({ platform: "subsonic", coverUrl: "/api/music/subsonic/cover?id=al-1" });
    expect(first.artists).toEqual([{
      id: artist.id, name: artist.name, albumCount: 2, avatarUrl: "/api/music/subsonic/cover?id=ar-1", platform: "subsonic",
    }]);
    expect(second.artists).toEqual([]);
    const searches = urls.filter((url) => url.pathname.endsWith("search3.view"));
    expect(searches.map(({ searchParams }) => [
      searchParams.get("query"), searchParams.get("songCount"), searchParams.get("songOffset"),
      searchParams.get("artistCount"), searchParams.get("artistOffset"),
    ])).toEqual([["歌手", "2", "0", "2", "0"], ["歌手", "2", "2", "2", "2"]]);
    expect((await provider.search("同步")).playlists[0]).toMatchObject({ id: "list/一", platform: "subsonic" });
    expect(urls.filter(({ pathname }) => pathname.endsWith("/getPlaylists.view"))).toHaveLength(1);
  });

  it("bounds the search wait on a cold playlist cache and refreshes it in the background", async () => {
    playlistDelay = 950;
    const searches = await Promise.all([provider.search("同步"), provider.search("同步")]);
    for (const result of searches) {
      expect(result.songs).not.toHaveLength(0);
      expect(result.playlists).toEqual([]);
    }
    await vi.waitFor(async () => {
      expect((await provider.search("同步")).playlists).toMatchObject([{ id: "list/一" }]);
    }, { timeout: 2_000 });
    expect(urls.filter(({ pathname }) => pathname.endsWith("/getPlaylists.view"))).toHaveLength(1);

    provider.configure({ serverUrl, username: "listener", password: "incorrect" });
    await expect(provider.search("同步")).rejects.toThrow("Subsonic 用户名或密码错误");
    await vi.waitFor(() => expect(urls.filter(({ pathname }) => pathname.endsWith("/getPlaylists.view"))).toHaveLength(2));
  });

  it("returns the latest albums in server order via getAlbumList2", async () => {
    await expect(provider.getLatestAlbums()).resolves.toEqual(artistAlbums.map((album) => ({
      id: album.id, name: album.name, artist: artist.name, songCount: album.songCount,
      coverUrl: album.coverArt ? `/api/music/subsonic/cover?id=${album.coverArt}` : "", platform: "subsonic",
    })));
    await expect(provider.getLatestAlbums(1)).resolves.toHaveLength(1);
    const requests = urls.map(({ pathname, searchParams }) => [pathname, searchParams.get("type"), searchParams.get("size")]);
    expect(requests).toEqual([
      ["/proxy/rest/getAlbumList2.view", "newest", "12"],
      ["/proxy/rest/getAlbumList2.view", "newest", "1"],
    ]);
  });

  it("caps the latest-album request at the OpenSubsonic limit", async () => {
    await provider.getLatestAlbums(900);
    expect(urls[0].searchParams.get("size")).toBe("500");
  });

  it("loads an artist, albums and top songs through standard endpoints", async () => {
    const [detail, albums, top] = await Promise.all([
      provider.getArtistDetail(artist.id), provider.getArtistAlbums(artist.id, 1), provider.getArtistSongs(artist.id, 3),
    ]);
    expect(detail).toMatchObject({ id: artist.id, name: artist.name, albumCount: 2, description: "艺人介绍" });
    expect(albums).toEqual([expect.objectContaining({ id: "album-1", artist: artist.name, platform: "subsonic" })]);
    expect(top).toEqual([expect.objectContaining({ id: "top-1", platform: "subsonic" })]);
    const getArtist = urls.filter((url) => url.pathname.endsWith("/getArtist.view"));
    expect(getArtist.map((url) => url.searchParams.get("id"))).toEqual([artist.id]);
    const getTopSongs = urls.find((url) => url.pathname.endsWith("/getTopSongs.view"));
    expect(getTopSongs?.searchParams.get("id")).toBe(artist.id);
    expect(getTopSongs?.searchParams.get("artist")).toBe(artist.name);
    expect(getTopSongs?.searchParams.get("count")).toBe("3");
    await expect(provider.getArtistDetail("missing")).resolves.toBeNull();
  });

  it("falls back to the requested artist's albums if a name lookup returns someone else's songs", async () => {
    const result = await provider.getArtistSongs("same-name");
    expect(result.map(({ id }) => id)).toEqual([song.id, "track-2"]);
  });

  it("accepts tracks without redundant artist metadata when the server honors artist IDs", async () => {
    topSongsByArtistId = true;
    expect((await provider.getArtistSongs("same-name")).map(({ id }) => id)).toEqual(["without-artist-id"]);
  });

  it("shares extension probes and caches positive and negative results for the current connection", async () => {
    const probeCount = () => urls.filter(({ pathname }) => pathname.endsWith("/getOpenSubsonicExtensions.view")).length;
    const getTracks = async () => (await provider.getArtistSongs("same-name")).map(({ id }) => id);
    topSongsByArtistId = true;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await provider.getArtistSongs(artist.id);
      expect(probeCount()).toBe(0);
      expect(await Promise.all([getTracks(), getTracks()])).toEqual([["without-artist-id"], ["without-artist-id"]]);
      expect(probeCount()).toBe(1);

      topSongsByArtistId = false;
      vi.advanceTimersByTime(59_999);
      expect(await getTracks()).toEqual(["without-artist-id"]);
      expect(probeCount()).toBe(1);
      vi.advanceTimersByTime(1);
      expect(await getTracks()).toEqual([song.id, "track-2"]);

      topSongsByArtistId = true;
      expect(await getTracks()).toEqual([song.id, "track-2"]);
      expect(probeCount()).toBe(2);
      provider.configure({ serverUrl, username: "listener", password });
      expect(await getTracks()).toEqual(["without-artist-id"]);
      expect(probeCount()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a failed extension probe after 10 seconds", async () => {
    const getTracks = async () => (await provider.getArtistSongs("same-name")).map(({ id }) => id);
    topSongsByArtistId = true;
    extensionProbeFailure = true;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      expect(await getTracks()).toEqual([song.id, "track-2"]);
      extensionProbeFailure = false;
      vi.advanceTimersByTime(9_999);
      expect(await getTracks()).toEqual([song.id, "track-2"]);
      vi.advanceTimersByTime(1);
      expect(await getTracks()).toEqual(["without-artist-id"]);
      expect(urls.filter(({ pathname }) => pathname.endsWith("/getOpenSubsonicExtensions.view"))).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([["offset-early", 1.25], ["offset-late", 1.75]] as const)(
    "applies the structured lyric offset for %s", async (id, time) => {
      await expect(provider.getLyrics(id)).resolves.toEqual([{ time, text: "歌词" }]);
    },
  );

  it("preserves untimed structured lyrics and verse breaks in legacy lyrics", async () => {
    await expect(provider.getLyrics("plain")).resolves.toEqual([
      { time: 0, text: "Unsynchronized lyrics", synced: false },
      { time: 0, text: "Next line", synced: false },
    ]);
    expect(urls).toHaveLength(1);
    await expect(provider.getLyrics("legacy-plain")).resolves.toEqual([
      { time: 0, text: "First", synced: false }, { time: 0, text: "", synced: false },
      { time: 0, text: "Second", synced: false },
    ]);
  });

  it("submits a scrobble against the original configured library only", async () => {
    const report = provider.createScrobble(song.id);
    await report(false);
    await report(true);
    expect(urls.map(({ pathname, searchParams }) => [pathname, searchParams.get("id"), searchParams.get("submission")]))
      .toEqual([["/proxy/rest/scrobble.view", song.id, "false"], ["/proxy/rest/scrobble.view", song.id, "true"]]);
    const beforeReconfigure = provider.createScrobble(song.id);
    provider.configure({ serverUrl, username: "listener", password: "new-account" });
    await beforeReconfigure(true);
    expect(urls).toHaveLength(2);
  });

  it("keeps local songs and artist detail available without external metadata", async () => {
    await expect(provider.getArtistDetail("fallback")).resolves.toMatchObject({ name: "Local Artist" });
    const tracks = await provider.getArtistSongs("fallback", 3);
    expect(tracks.map(({ id }) => id)).toEqual([song.id, "track-2"]);
  });

  it("loads albums, playlists, song details and both lyric APIs", async () => {
    await expect(provider.getSongDetail("missing")).resolves.toBeNull();
    const detail = await provider.getSongDetail(song.id);
    expect(detail).toMatchObject({
      id: song.id, name: song.title, platform: "subsonic", duration: 190, coverUrl: "/api/music/subsonic/cover?id=tr-123",
    });
    await expect(provider.getAlbumSongs("album-1")).resolves.toEqual([detail]);
    await expect(provider.getPlaylistSongs("list/一")).resolves.toEqual([detail]);
    await expect(provider.getPlaylistDetail("list/一")).resolves.toMatchObject({ description: "说明", songCount: 1 });
    await expect(provider.getLyrics(song.id)).resolves.toEqual([{ time: 1.5, text: "歌词" }]);
    await expect(provider.getLyrics("legacy")).resolves.toEqual([{ time: 2.5, text: "旧版歌词" }]);
  });

  it("opens the authenticated stream with a Range request and serves only image covers", async () => {
    const stream = await provider.getSongUrl(song.id);
    expect(stream?.quality).toBe("direct");
    const defaults = new URL(stream!.url).searchParams;
    expect(defaults.has("format")).toBe(false);
    expect(defaults.has("maxBitRate")).toBe(false);
    expect(urls).toHaveLength(0);
    const response = await fetch(stream!.url, { headers: {
      Range: "bytes=0-4", "User-Agent": stream!.httpHeaders.userAgent, Accept: stream!.httpHeaders.accept,
    } });
    expect(response.status).toBe(206);
    expect(await response.text()).toBe("audio");
    expect(urls[0].searchParams.get("id")).toBe(song.id);
    await expect(provider.getCover("tr-123")).resolves.toMatchObject({ contentType: "image/png", data: Buffer.from("cover bytes") });
    await expect(provider.getCover("html")).resolves.toBeNull();
    const requestCount = urls.length;
    await expect(provider.getCover("al-https://example.test/cover.jpg")).resolves.toBeNull();
    expect(urls).toHaveLength(requestCount);
  });

  it("accepts image/jpg covers", async () => {
    await expect(provider.getCover("jpg")).resolves.toMatchObject({ contentType: "image/jpg" });
  });

  it.each([
    ["standard", "mp3", "128"],
    ["higher", "mp3", "192"],
    ["exhigh", "mp3", "320"],
    ["lossless", "flac", "0"],
    ["hires", "raw", "0"],
    ["jymaster", "raw", "0"],
  ])("maps %s to standard stream parameters", async (quality, format, maxBitRate) => {
    const client = new SubsonicProvider({ serverUrl, username: "listener", password });
    client.setQuality(quality);
    client.setQuality("unsupported");
    expect(client.getQuality()).toBe(quality);
    const stream = await client.getSongUrl(song.id);
    expect(stream?.quality).toBe(quality);
    const params = new URL(stream!.url).searchParams;
    expect(params.get("format")).toBe(format);
    expect(params.get("maxBitRate")).toBe(maxBitRate);
  });

  it("honors an explicit stream quality without changing the provider setting", async () => {
    const client = new SubsonicProvider({ serverUrl, username: "listener", password });
    client.setQuality("exhigh");
    const renewed = await client.getSongUrl(song.id, "standard");
    expect(renewed?.quality).toBe("standard");
    expect(new URL(renewed!.url).searchParams.get("maxBitRate")).toBe("128");
    expect(client.getQuality()).toBe("exhigh");
  });
});
