export type SearchSource = 'jellyfin' | 'subsonic' | 'netease' | 'qq' | 'bilibili' | 'local' | 'kugou';

export interface SearchSourceStatus {
  platform: SearchSource;
  status: 'success' | 'error' | 'timeout';
  elapsedMs: number;
  counts: { songs: number; albums: number; playlists: number; artists: number };
}

export function failedSearchSources(statuses: SearchSourceStatus[]): SearchSource[] {
  return statuses.filter(({ status }) => status === 'error' || status === 'timeout').map(({ platform }) => platform);
}

/** Update only the retried sources, dropping any the server no longer has enabled. */
export function updateSearchSourceStatuses(
  existing: SearchSourceStatus[],
  requested: SearchSource[],
  incoming: SearchSourceStatus[],
): SearchSourceStatus[] {
  const retried = new Map(incoming.map((source) => [source.platform, source]));
  return existing.flatMap((source) => {
    if (!requested.includes(source.platform)) return [source];
    const latest = retried.get(source.platform);
    return latest ? [latest] : [];
  });
}

/** The initial search, its retries, and its pages all belong to one submitted query. */
export function createSearchRequests() {
  let active: { controller: AbortController; query: string } | undefined;

  return {
    start(query: string) {
      active?.controller.abort();
      const controller = new AbortController();
      active = { controller, query };
      return { query, signal: controller.signal };
    },
    current() {
      if (!active) return undefined;
      return { query: active.query, signal: active.controller.signal };
    },
    cancel() {
      active?.controller.abort();
      active = undefined;
    },
  };
}
