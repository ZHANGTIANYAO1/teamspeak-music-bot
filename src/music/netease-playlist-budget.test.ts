import { CanceledError, type AxiosInstance, type AxiosResponse, type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NeteaseProvider } from "./netease.js";

interface Summary {
  id: number;
  name: string;
  trackCount: number;
  cloudTrackCount?: number;
  trackIds?: { id: number }[];
}

interface DetailRequest {
  id: string;
  config: InternalAxiosRequestConfig;
  signal?: AbortSignal;
  complete(count: number): void;
  fail(): void;
}

const fixtures: { close(): void }[] = [];

// Replace only the external HTTP boundary; keep Axios cancellation and the
// provider's account selection, detail mapping and card mapping real.
function boundary(rows: Summary[]) {
  const provider = new NeteaseProvider("http://netease.invalid");
  provider.setCookie("MUSIC_U=owner");
  const requests: DetailRequest[] = [];
  const active = new Set<DetailRequest>();
  let peak = 0;
  let closed = false;
  const api = (provider as unknown as { api: AxiosInstance }).api;
  api.defaults.adapter = (config) => {
    const response = (data: unknown): AxiosResponse => ({
      data, config, status: 200, statusText: "OK", headers: {},
    });
    switch (config.url) {
      case "/login/status": return Promise.resolve(response({ data: { profile: { userId: 1 } } }));
      case "/user/playlist": return Promise.resolve(response({ playlist: rows }));
      case "/personalized": return Promise.resolve(response({ result: rows }));
      case "/cloudsearch": return Promise.resolve(response({ result: { playlists: rows } }));
      case "/playlist/detail": return new Promise((resolve, reject) => {
        if (closed) return reject(new Error("Fixture closed"));
        const signal = config.signal as AbortSignal | undefined;
        const finish = (error?: Error, count = 0) => {
          if (!active.delete(request)) return;
          signal?.removeEventListener("abort", abort);
          if (error) reject(error);
          else resolve(response({ playlist: {
            id: config.params.id,
            trackCount: 999,
            trackIds: Array.from({ length: count }, (_, id) => ({ id })),
          } }));
        };
        const abort = () => finish(new CanceledError("Request aborted"));
        const request: DetailRequest = {
          id: String(config.params.id), config, signal,
          complete: (count) => finish(undefined, count),
          fail: () => finish(new Error("Upstream unavailable")),
        };
        requests.push(request);
        active.add(request);
        peak = Math.max(peak, active.size);
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      });
      default: return Promise.reject(new Error(`Unexpected endpoint ${config.url}`));
    }
  };
  const fixture = {
    provider, requests, active,
    get peak() { return peak; },
    request(id: string) {
      const request = requests.find((request) => request.id === id);
      if (!request) throw new Error(`Detail ${id} has not started`);
      return request;
    },
    close() {
      closed = true;
      for (const request of active) request.fail();
    },
  };
  fixtures.push(fixture);
  return fixture;
}

function cloud(id: number): Summary {
  return { id, name: `Playlist ${id}`, trackCount: id, cloudTrackCount: 1 };
}

describe("NetEase playlist card enrichment budget", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(async () => {
    for (const fixture of fixtures.splice(0)) fixture.close();
    await vi.runAllTimersAsync();
    vi.useRealTimers();
  });

  it("runs independent lookups concurrently within a four-request bound and keeps card order", async () => {
    const fixture = boundary([
      cloud(1), cloud(2), cloud(3), cloud(4), cloud(5), cloud(6), cloud(7),
      { id: 8, name: "Ordinary", trackCount: 8 },
      { ...cloud(9), trackIds: [{ id: 90 }, { id: 91 }] },
    ]);
    const cards = fixture.provider.getUserPlaylists();
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.requests.map((request) => request.id)).toEqual(["1", "2", "3", "4"]);

    // The remaining workers must continue with the account that supplied the list.
    fixture.provider.setCookie("MUSIC_U=other");
    fixture.request("4").complete(40);
    await vi.advanceTimersByTimeAsync(0);
    fixture.request("2").complete(0);
    await vi.advanceTimersByTimeAsync(0);
    fixture.request("5").fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.requests.map((request) => request.id)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
    expect(fixture.peak).toBe(4);
    expect(fixture.requests.every((request) => request.config.params.cookie === "MUSIC_U=owner")).toBe(true);

    fixture.request("7").complete(70);
    fixture.request("1").complete(10);
    fixture.request("6").complete(60);
    fixture.request("3").complete(30);
    expect((await cards).map((card) => [card.id, card.songCount])).toEqual([
      ["1", 10], ["2", 0], ["3", 30], ["4", 40], ["5", 5],
      ["6", 60], ["7", 70], ["8", 8], ["9", 2],
    ]);
    expect(fixture.active.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["library", "recommendations", "search"])("returns %s cards at the overall deadline, aborting active requests and skipping queued cards", async (entry) => {
    const fixture = boundary([cloud(1), cloud(2), cloud(3), cloud(4), cloud(5), cloud(6), cloud(7)]);
    const provider = fixture.provider;
    const result = entry === "library" ? provider.getUserPlaylists()
      : entry === "recommendations" ? provider.getRecommendPlaylists()
      : provider.search("music").then((result) => result.playlists);
    let settled = false;
    void result.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(1000);
    fixture.request("1").complete(0);
    await vi.advanceTimersByTimeAsync(3999);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect((await result).map((card) => card.songCount)).toEqual([0, 2, 3, 4, 5, 6, 7]);
    expect(fixture.active.size).toBe(0);
    expect(fixture.requests.filter((request) => request.signal?.aborted).map((request) => request.id)).toEqual(["1", "2", "3", "4", "5"]);
    expect(fixture.requests).toHaveLength(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves standalone detail requests on the normal timeout without an enrichment signal", async () => {
    const fixture = boundary([cloud(1)]);
    const result = fixture.provider.getPlaylistDetail("1");
    let settled = false;
    void result.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(5000);
    expect(settled).toBe(false);
    expect(fixture.request("1").signal).toBeUndefined();
    expect(fixture.request("1").config.timeout).toBe(10000);
    fixture.request("1").complete(2);
    expect((await result)?.songCount).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
