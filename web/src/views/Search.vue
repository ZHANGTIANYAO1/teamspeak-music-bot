<template>
  <div class="search-page">
    <button class="back-btn" @click="$router.back()">
      <Icon icon="mdi:arrow-left" />
      返回
    </button>
    <div class="search-header">
      <div class="search-input-wrap">
        <Icon icon="mdi:magnify" class="search-icon" />
        <input
          ref="searchInput"
          v-model="query"
          class="search-input"
          placeholder="搜索歌曲、歌手、专辑..."
          @focus="historyOpen = true"
          @blur="historyOpen = false"
          @keyup.enter="doSearch"
          autofocus
        />
        <button v-if="query" class="search-clear" aria-label="清空搜索" @click="clearSearch()">
          <Icon icon="mdi:close-circle" />
        </button>
        <!-- Recent searches for this browser. mousedown.prevent keeps the input
             focused so blur doesn't close the list before the click lands. -->
        <div v-if="historyOpen && historyEntries.length" class="history-dropdown">
          <div class="history-dropdown-head">
            <span>搜索历史</span>
            <button class="history-clear-btn" @mousedown.prevent @click="clearAllHistory">清空</button>
          </div>
          <div
            v-for="h in historyEntries"
            :key="`${h.platform}:${h.q}`"
            class="history-dropdown-item"
            @mousedown.prevent="applyHistory(h)"
          >
            <Icon icon="mdi:history" class="history-item-icon" />
            <span class="history-item-query">{{ h.q }}</span>
            <span class="platform-badge" :class="badgeClass(h.platform)">{{ badgeLabel(h.platform) }}</span>
            <button class="history-item-remove" @mousedown.prevent.stop="removeHistoryEntry(h)">
              <Icon icon="mdi:close" />
            </button>
          </div>
        </div>
      </div>

      <div
        v-if="canUpload"
        class="local-upload"
        :class="{ dragging: isDragging, uploading }"
        @dragenter.prevent="isDragging = true"
        @dragover.prevent="isDragging = true"
        @dragleave.prevent="isDragging = false"
        @drop.prevent="handleDrop"
      >
        <Icon icon="mdi:tray-arrow-up" class="upload-icon" />
        <div class="upload-copy">
          <div class="upload-title">拖拽本地音频 / 视频到这里上传</div>
          <div class="upload-subtitle">音频支持 mp3、flac、wav、m4a、ogg、opus、aac、webm 等，视频支持 mp4、mov、avi、mkv、flv、wmv 等（仅提取音轨）。播放和加入队列需要相应权限。</div>
        </div>
        <button class="upload-btn" :disabled="uploading" @click="fileInput?.click()">
          {{ uploading ? '上传中...' : '选择文件' }}
        </button>
        <input
          ref="fileInput"
          class="file-input"
          type="file"
          multiple
          accept="audio/*,video/*,.mp3,.flac,.wav,.m4a,.aac,.ogg,.opus,.webm,.wma,.alac,.aiff,.ape,.mp4,.mov,.avi,.mkv,.flv,.wmv,.m4v,.mpg,.mpeg,.3gp,.ts,.m2ts,.ogv"
          @change="handleFileSelect"
        />
      </div>
      <div v-else-if="hasUploadPermission && store.enabledProviders.length" class="local-upload disabled">
        <Icon icon="mdi:music-off" class="upload-icon" />
        <div class="upload-copy">
          <div class="upload-title">本地音频播放已关闭</div>
          <div class="upload-subtitle">管理员可在「设置 → 播放与音质 → 本地音频播放」中开启。</div>
        </div>
      </div>
      <div v-if="uploadStopped" class="upload-message error" role="alert">上传已停止，请检查登录状态和上传权限。</div>
      <div v-else-if="canUpload && uploadMessage" class="upload-message" :class="uploadMessageType">{{ uploadMessage }}</div>
    </div>

    <div v-if="loading" class="loading" role="status">搜索中...</div>

    <div v-if="!loading && (visibleSourceStatuses.length || searchError)" class="search-source-statuses">
      <ul v-if="visibleSourceStatuses.length" aria-label="各音源搜索状态" aria-live="polite">
        <li v-for="source in visibleSourceStatuses" :key="source.platform" :class="source.status">
          <strong>{{ badgeLabel(source.platform) }}</strong>
          <span v-if="source.status === 'success'">{{ resultCount(source) }} 条</span>
          <span v-else>{{ source.status === 'timeout' ? '超时' : '失败' }}</span>
          <span>{{ source.elapsedMs }} ms</span>
        </li>
      </ul>
      <button v-if="retryableSources.length" type="button" class="source-btn" :disabled="retrying" @click="retryFailedSources">
        {{ retrying ? '重试中...' : '仅重试失败音源' }}
      </button>
      <div v-if="searchError" role="status" class="search-error">{{ searchError }}</div>
    </div>

    <template v-if="!loading && (allSongs.length || allAlbums.length || allPlaylists.length || allArtists.length)">
      <!-- Only enabled sources are offered (enabledProviders gate); Jellyfin
           (opt-in) comes first when enabled. -->
      <div class="source-bar">
        <button
          v-if="sourceEnabled('jellyfin')"
          class="source-btn"
          :class="{ active: selectedSource === 'jellyfin' }"
          @click="selectedSource = 'jellyfin'"
        >Jellyfin</button>
        <button
          v-if="sourceEnabled('subsonic')"
          class="source-btn"
          :class="{ active: selectedSource === 'subsonic' }"
          @click="selectedSource = 'subsonic'"
        >Subsonic</button>
        <button
          v-if="sourceEnabled('netease')"
          class="source-btn"
          :class="{ active: selectedSource === 'netease' }"
          @click="selectedSource = 'netease'"
        >网易云</button>
        <button
          v-if="sourceEnabled('qq')"
          class="source-btn"
          :class="{ active: selectedSource === 'qq' }"
          @click="selectedSource = 'qq'"
        >QQ</button>
        <button
          v-if="sourceEnabled('bilibili')"
          class="source-btn"
          :class="{ active: selectedSource === 'bilibili' }"
          @click="selectedSource = 'bilibili'"
        >B站</button>
        <button
          v-if="sourceEnabled('kugou')"
          class="source-btn"
          :class="{ active: selectedSource === 'kugou' }"
          @click="selectedSource = 'kugou'"
        >酷狗</button>
        <button
          v-if="hasLocalSongs"
          class="source-btn"
          :class="{ active: selectedSource === 'local' }"
          @click="selectedSource = 'local'"
        >本地</button>
      </div>

      <section v-if="filteredArtists.length" class="artist-row">
        <router-link
          v-for="ar in filteredArtists"
          :key="`${ar.platform}-${ar.id}`"
          :to="`/artist/${encodeURIComponent(ar.id)}?platform=${ar.platform}`"
          class="artist-card"
        >
          <img
            v-if="ar.avatarUrl"
            class="artist-avatar"
            :src="ar.avatarUrl"
            :alt="ar.name"
            loading="lazy"
            referrerpolicy="no-referrer"
          />
          <div v-else class="artist-avatar artist-avatar-fallback">
            <Icon icon="mdi:account-music" />
          </div>
          <div class="artist-card-name">{{ ar.name }}</div>
          <div v-if="ar.songCount" class="artist-card-sub">{{ ar.songCount }} 首歌</div>
        </router-link>
      </section>

      <div class="tab-bar">
        <button
          class="tab"
          :class="{ active: activeTab === 'songs' }"
          @click="activeTab = 'songs'"
        >
          单曲<span class="tab-count">{{ filteredSongs.length }}</span>
        </button>
        <button
          v-if="selectedSource !== 'bilibili' && selectedSource !== 'local' && selectedSource !== 'kugou'"
          class="tab"
          :class="{ active: activeTab === 'albums' }"
          @click="activeTab = 'albums'"
        >
          专辑<span class="tab-count">{{ filteredAlbums.length }}</span>
        </button>
        <button
          v-if="selectedSource !== 'bilibili' && selectedSource !== 'local' && selectedSource !== 'kugou'"
          class="tab"
          :class="{ active: activeTab === 'playlists' }"
          @click="activeTab = 'playlists'"
        >
          歌单<span class="tab-count">{{ filteredPlaylists.length }}</span>
        </button>
      </div>

      <section v-if="activeTab === 'albums' && filteredAlbums.length" class="result-section">
        <div class="card-grid">
          <router-link
            v-for="al in filteredAlbums"
            :key="`${al.platform}-${al.id}`"
            :to="`/album/${encodeURIComponent(al.id)}?platform=${al.platform}`"
            class="card hover-scale"
          >
            <CoverArt :url="al.coverUrl" :size="160" :radius="10" :show-shadow="true" />
            <div class="card-name">
              {{ al.name }}
              <span class="platform-badge" :class="badgeClass(al.platform)">{{ badgeLabel(al.platform) }}</span>
            </div>
            <div class="card-sub">{{ al.artist }}</div>
          </router-link>
        </div>
      </section>

      <section v-if="activeTab === 'playlists' && filteredPlaylists.length" class="result-section">
        <div class="card-grid">
          <router-link
            v-for="pl in filteredPlaylists"
            :key="`${pl.platform}-${pl.id}`"
            :to="`/playlist/${encodeURIComponent(pl.id)}?platform=${pl.platform}`"
            class="card hover-scale"
          >
            <CoverArt :url="pl.coverUrl" :size="160" :radius="10" :show-shadow="true" />
            <button
              class="fav-badge"
              :class="{ favorited: isFav(pl) }"
              @click.prevent.stop="toggleFavPlaylist(pl)"
            >
              <Icon :icon="isFav(pl) ? 'mdi:heart' : 'mdi:heart-outline'" />
            </button>
            <div class="card-name">
              {{ pl.name }}
              <span class="platform-badge" :class="badgeClass(pl.platform)">{{ badgeLabel(pl.platform) }}</span>
            </div>
          </router-link>
        </div>
      </section>

      <section v-if="activeTab === 'songs' && filteredSongs.length" class="result-section">
        <SongCard
          v-for="(song, i) in filteredSongs"
          :key="`${song.platform}-${song.id}`"
          :song="song"
          :index="i + 1"
          :active="store.currentSong?.id === song.id"
          @play="store.playSong(song)"
          @playNext="store.playNextSong(song)"
          @add="store.addSong(song)"
        />
      </section>

      <div v-if="showLoadMore" class="load-more-wrap">
        <button class="load-more-btn" :disabled="currentLoadingMore" @click="loadMore">
          <Icon v-if="currentLoadingMore" icon="mdi:loading" class="spin" />
          {{ currentLoadingMore ? '加载中...' : '加载更多' }}
        </button>
      </div>
    </template>

    <div v-else-if="!loading && !searched" class="search-intro">
      <template v-if="historyEntries.length">
        <div class="history-tags-title">最近搜索</div>
        <div class="history-tags">
          <button
            v-for="h in historyEntries"
            :key="`tag-${h.platform}:${h.q}`"
            class="history-tag"
            @click="applyHistory(h)"
          >
            <Icon icon="mdi:history" />
            {{ h.q }}
          </button>
        </div>
      </template>
      <div v-else class="search-intro-text">搜索歌曲、歌手或专辑，歌手支持专属页面</div>
    </div>

    <div v-else-if="!loading && !searchError && !retryableSources.length" class="empty">未找到相关结果</div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore } from '../stores/player.js';
import { useSession } from '../composables/useSession.js';
import type { Song } from '../stores/player.js';
import SongCard from '../components/SongCard.vue';
import CoverArt from '../components/CoverArt.vue';
import { useLocalUpload } from './useLocalUpload.js';
import { mergeDedup, hasMore, nextOffset } from './searchPagination.js';
import { createSearchRequests, failedSearchSources, updateSearchSourceStatuses, type SearchSource, type SearchSourceStatus } from './searchRequest.js';
import {
  clearStoredHistory,
  loadHistory,
  pushHistory,
  removeHistory,
  saveHistory,
  type SearchHistoryEntry,
} from './searchHistory.js';

const PAGE_SIZE = 20;

const store = usePlayerStore();
const { refreshPermissions } = useSession();
const route = useRoute();
const router = useRouter();

const SOURCE_STORAGE_KEY = 'search-source';

const SEARCH_SOURCES: SearchSource[] = ['jellyfin', 'subsonic', 'netease', 'qq', 'bilibili', 'local', 'kugou'];

function loadSource(): SearchSource {
  try {
    const stored = localStorage.getItem(SOURCE_STORAGE_KEY);
    if (SEARCH_SOURCES.includes(stored as SearchSource)) return stored as SearchSource;
  } catch { /* localStorage blocked */ }
  return 'netease';
}

type TabType = 'songs' | 'albums' | 'playlists';

const query = ref(typeof route.query.q === 'string' ? route.query.q : '');
const activeTab = ref<TabType>('songs');
const selectedSource = ref<SearchSource>(loadSource());

interface Album { id: string; name: string; artist: string; coverUrl: string; songCount?: number; platform: string; }
interface Playlist { id: string; name: string; coverUrl: string; songCount?: number; platform: string; }
interface Artist { id: string; name: string; avatarUrl: string; platform: string; songCount?: number; albumCount?: number; }
interface UnifiedSearchResult {
  songs?: Song[];
  albums?: Album[];
  playlists?: Playlist[];
  artists?: Artist[];
  sources?: SearchSourceStatus[];
}

const allSongs = ref<Song[]>([]);
const allAlbums = ref<Album[]>([]);
const allPlaylists = ref<Playlist[]>([]);
// "加载更多" 分页状态：hasMore 按 (类型, 音源) 记录，loadingMore 按类型记录。
const allArtists = ref<Artist[]>([]);
// Search history lives in localStorage (see searchHistory.ts) — loaded on mount
// so SSR/blocked-storage environments simply start empty.
const historyEntries = ref<SearchHistoryEntry[]>([]);
const historyOpen = ref(false);
const hasMoreMap = ref<Record<string, boolean>>({});
const loadingMore = ref<Record<TabType, boolean>>({ songs: false, albums: false, playlists: false });
const loading = ref(false);
const searched = ref(false);
const sourceStatuses = ref<SearchSourceStatus[]>([]);
const retrying = ref(false);
const searchError = ref('');
const searchRequests = createSearchRequests();
const uploading = ref(false);
const uploadStopped = ref(false);
const uploadMessage = ref('');
const uploadMessageType = ref<'info' | 'error'>('info');
const fileInput = ref<HTMLInputElement | null>(null);
// Guests cannot read /api/bot/settings. The providers list includes the global local switch.
const localAudioEnabled = computed(() => store.enabledProviders.includes('local'));
const { hasUploadPermission, canUpload, isDragging, handleDrop, handleFileSelect } =
  useLocalUpload(localAudioEnabled, uploadLocalFiles);

const filteredSongs = computed(() =>
  allSongs.value.filter((s) => s.platform === selectedSource.value)
);

const filteredAlbums = computed(() =>
  allAlbums.value.filter((a) => a.platform === selectedSource.value)
);

const filteredPlaylists = computed(() =>
  allPlaylists.value.filter((p) => p.platform === selectedSource.value)
);

const filteredArtists = computed(() =>
  allArtists.value.filter((a) => a.platform === selectedSource.value)
);

const hasLocalSongs = computed(() => localAudioEnabled.value && allSongs.value.some((s) => s.platform === 'local'));

// A slow or failed /providers request must never advertise a private library.
function sourceEnabled(p: string): boolean {
  if (p === 'subsonic' || p === 'jellyfin') return store.enabledProviders.includes(p);
  return store.enabledProviders.length === 0 || store.enabledProviders.includes(p);
}

const visibleSourceStatuses = computed(() => sourceStatuses.value.filter(({ platform }) =>
  platform === 'local' ? localAudioEnabled.value : sourceEnabled(platform)
));
const retryableSources = computed(() => failedSearchSources(visibleSourceStatuses.value));

function resultCount({ counts }: SearchSourceStatus): number {
  return counts.songs + counts.albums + counts.playlists + counts.artists;
}

/** Snap a disabled/stale selection to the configured default (or first enabled). */
function fixupSelectedSource() {
  if (sourceEnabled(selectedSource.value)) return;
  const def = store.defaultSource as SearchSource;
  selectedSource.value = SEARCH_SOURCES.includes(def) && sourceEnabled(def)
    ? def
    : SEARCH_SOURCES.find((s) => s !== 'local' && sourceEnabled(s)) ?? 'netease';
}

// ---- 分页 / 加载更多 ----
function pageKey(type: TabType, source: string): string {
  return `${type}:${source}`;
}

const currentItems = computed(() => {
  if (activeTab.value === 'albums') return filteredAlbums.value;
  if (activeTab.value === 'playlists') return filteredPlaylists.value;
  return filteredSongs.value;
});

const currentLoadingMore = computed(() => loadingMore.value[activeTab.value]);

const currentHasMore = computed(
  () => hasMoreMap.value[pageKey(activeTab.value, selectedSource.value)] ?? false
);

// 有结果、还有下一页时才显示按钮；加载中时按钮保留但禁用并显示 spinner。
const showLoadMore = computed(() => currentItems.value.length > 0 && currentHasMore.value);

function resetPagination() {
  hasMoreMap.value = {};
  loadingMore.value = { songs: false, albums: false, playlists: false };
}

// 记录某个 (类型, 音源) 是否还有更多：返回条数 === PAGE_SIZE 视为还有下一页。
function setHasMore(type: TabType, source: string, returnedCount: number) {
  hasMoreMap.value = {
    ...hasMoreMap.value,
    [pageKey(type, source)]: hasMore(returnedCount, PAGE_SIZE),
  };
}

// 初始 /search/all 返回的是各音源合并的首页，按音源分组统计每种类型的条数。
function recordInitialHasMore(items: { platform: string }[], type: TabType) {
  const counts: Record<string, number> = {};
  for (const it of items) counts[it.platform] = (counts[it.platform] ?? 0) + 1;
  const next = { ...hasMoreMap.value };
  for (const [source, count] of Object.entries(counts)) {
    next[pageKey(type, source)] = hasMore(count, PAGE_SIZE);
  }
  hasMoreMap.value = next;
}

async function loadMore() {
  const request = searchRequests.current();
  if (!request) return;
  const type = activeTab.value;
  const source = selectedSource.value;
  if (loadingMore.value[type]) return;
  if (!currentHasMore.value) return;
  const offset = nextOffset(currentItems.value.length, PAGE_SIZE);
  loadingMore.value = { ...loadingMore.value, [type]: true };
  try {
    const res = await axios.get('/api/music/search', {
      params: { q: request.query, platform: source, limit: PAGE_SIZE, offset },
      signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (type === 'albums') {
      const incoming = (res.data.albums ?? []) as Album[];
      allAlbums.value = mergeDedup(allAlbums.value, incoming);
      setHasMore(type, source, incoming.length);
    } else if (type === 'playlists') {
      const incoming = (res.data.playlists ?? []) as Playlist[];
      allPlaylists.value = mergeDedup(allPlaylists.value, incoming);
      setHasMore(type, source, incoming.length);
    } else {
      const incoming = (res.data.songs ?? []) as Song[];
      allSongs.value = mergeDedup(allSongs.value, incoming);
      setHasMore(type, source, incoming.length);
    }
  } catch {
    // 保留 hasMore 现状，允许用户重试。
  } finally {
    if (!request.signal.aborted) loadingMore.value = { ...loadingMore.value, [type]: false };
  }
}

// Persist source preference
watch(selectedSource, (src) => {
  try { localStorage.setItem(SOURCE_STORAGE_KEY, src); } catch { /* ignore */ }
});

// B站 / 本地上传没有专辑和歌单页签，切换时强制回到单曲。
watch(selectedSource, (src) => {
  if ((src === 'bilibili' || src === 'local' || src === 'kugou') && activeTab.value !== 'songs') {
    activeTab.value = 'songs';
  }
});

function isFav(pl: { id: string; platform: string }): boolean {
  return store.isFavorited(pl.id, pl.platform);
}

async function toggleFavPlaylist(pl: { id: string; platform: string; name: string; coverUrl: string; songCount?: number }) {
  if (isFav(pl)) {
    const fav = store.favoritedPlaylists.find((f) => f.playlistId === pl.id && f.platform === pl.platform);
    if (fav) await store.removeFavorite(fav.id);
  } else {
    await store.addFavorite({
      platform: pl.platform,
      playlistId: pl.id,
      name: pl.name,
      coverUrl: pl.coverUrl,
      songCount: pl.songCount ?? 0,
    });
  }
}

async function doSearch() {
  const keyword = query.value.trim();
  if (!keyword) return;
  const request = searchRequests.start(keyword);
  recordHistory();
  resetSearchResults();
  loading.value = true;
  searched.value = true;
  activeTab.value = 'songs';
  if (route.query.q !== keyword) void router.replace({ query: { q: keyword } });
  try {
    const { data } = await axios.get<UnifiedSearchResult>('/api/music/search/all', {
      params: { q: request.query, limit: PAGE_SIZE }, signal: request.signal,
    });
    if (request.signal.aborted) return;
    sourceStatuses.value = data.sources ?? [];
    appendSearchResults(data);
  } catch {
    if (!request.signal.aborted) searchError.value = '搜索失败，请稍后再试';
  } finally {
    if (!request.signal.aborted) loading.value = false;
  }
}

async function retryFailedSources() {
  const request = searchRequests.current();
  const sources = retryableSources.value;
  if (!request || retrying.value || !sources.length) return;
  retrying.value = true;
  searchError.value = '';
  try {
    const { data } = await axios.get<UnifiedSearchResult>('/api/music/search/all', {
      params: { q: request.query, limit: PAGE_SIZE, sources: sources.join(',') }, signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (!data.sources) {
      searchError.value = '暂时无法重试失败音源';
      return;
    }
    const retried = new Set<string>(data.sources
      .filter((source) => sources.includes(source.platform))
      .map((source) => source.platform));
    sourceStatuses.value = updateSearchSourceStatuses(sourceStatuses.value, sources, data.sources);
    appendSearchResults({
      songs: data.songs?.filter((item) => retried.has(item.platform)),
      albums: data.albums?.filter((item) => retried.has(item.platform)),
      playlists: data.playlists?.filter((item) => retried.has(item.platform)),
      artists: data.artists?.filter((item) => retried.has(item.platform)),
    });
  } catch {
    if (!request.signal.aborted) searchError.value = '重试失败，请稍后再试';
  } finally {
    if (!request.signal.aborted) retrying.value = false;
  }
}

function appendSearchResults({ songs = [], albums = [], playlists = [], artists = [] }: UnifiedSearchResult) {
  allSongs.value = mergeDedup(allSongs.value, songs);
  allAlbums.value = mergeDedup(allAlbums.value, albums);
  allPlaylists.value = mergeDedup(allPlaylists.value, playlists);
  allArtists.value = mergeDedup(allArtists.value, artists);
  recordInitialHasMore(songs, 'songs');
  recordInitialHasMore(albums, 'albums');
  recordInitialHasMore(playlists, 'playlists');
}

function resetSearchResults() {
  allSongs.value = [];
  allAlbums.value = [];
  allPlaylists.value = [];
  allArtists.value = [];
  sourceStatuses.value = [];
  searchError.value = '';
  retrying.value = false;
  resetPagination();
}

function clearSearch() {
  query.value = '';
  searchRequests.cancel();
  loading.value = false;
  searched.value = false;
  resetSearchResults();
  if (route.query.q !== undefined) void router.replace({ query: { ...route.query, q: undefined } });
}

watch(() => route.query.q, (value) => {
  if (route.name !== 'search') return;
  const keyword = typeof value === 'string' ? value.trim() : '';
  if (keyword && keyword === searchRequests.current()?.query) return;
  if (!keyword) clearSearch();
  else {
    query.value = keyword;
    void doSearch();
  }
});

// ---- 搜索历史 ----
function recordHistory() {
  historyEntries.value = pushHistory(historyEntries.value, query.value, selectedSource.value);
  saveHistory(historyEntries.value);
}

/** Re-run a stored search, restoring the source it was made from. */
function applyHistory(entry: SearchHistoryEntry) {
  historyOpen.value = false;
  query.value = entry.q;
  if (SEARCH_SOURCES.includes(entry.platform as SearchSource) && sourceEnabled(entry.platform)) {
    selectedSource.value = entry.platform as SearchSource;
  }
  doSearch();
}

function removeHistoryEntry(entry: SearchHistoryEntry) {
  historyEntries.value = removeHistory(historyEntries.value, entry.q, entry.platform);
  saveHistory(historyEntries.value);
}

function clearAllHistory() {
  historyEntries.value = [];
  clearStoredHistory();
}


/** Must match LOCAL_UPLOAD_LIMIT in src/web/api/music.ts. */
const UPLOAD_MAX_MB = 500;
const UPLOAD_MAX_BYTES = UPLOAD_MAX_MB * 1024 * 1024;

// Video is accepted too (#149) — the server keeps only the audio track.
// Keep the extension list in sync with AUDIO_EXTENSIONS / VIDEO_EXTENSIONS in
// src/music/local.ts; the server re-validates, this just avoids a round-trip.
function isMediaFile(file: File): boolean {
  return file.type.startsWith('audio/')
    || file.type.startsWith('video/')
    || /\.(mp3|flac|wav|m4a|aac|ogg|opus|webm|wma|alac|aiff|ape|mp4|mov|avi|mkv|flv|wmv|m4v|mpg|mpeg|3gp|ts|m2ts|ogv)$/i.test(file.name);
}

async function uploadLocalFiles(fileList: File[]) {
  if (uploading.value || !canUpload.value) return;
  uploadStopped.value = false;
  const candidates = fileList.filter(isMediaFile);
  if (candidates.length === 0) {
    uploadMessageType.value = 'error';
    uploadMessage.value = '没有找到可上传的音频 / 视频文件';
    return;
  }

  // Reject oversize files before spending minutes uploading them (#149).
  // The server enforces the same cap (LOCAL_UPLOAD_LIMIT in
  // src/web/api/music.ts) and answers 413 — this only saves the round-trip,
  // which matters now that a single video can be hundreds of megabytes.
  const files = candidates.filter((f) => f.size <= UPLOAD_MAX_BYTES);
  const oversize = candidates.filter((f) => f.size > UPLOAD_MAX_BYTES);
  if (files.length === 0) {
    uploadMessageType.value = 'error';
    uploadMessage.value = `文件太大，单个文件上限 ${UPLOAD_MAX_MB} MB：${oversize[0].name}`;
    return;
  }

  uploading.value = true;
  uploadMessageType.value = 'info';
  uploadMessage.value = `正在上传 ${files.length} 个文件...`;

  const uploaded: Song[] = [];
  const failed: string[] = oversize.map((f) => `${f.name}: 超过 ${UPLOAD_MAX_MB} MB 上限`);
  for (const [i, file] of files.entries()) {
    // The session may have refreshed while the previous file was uploading.
    if (!canUpload.value) {
      uploadStopped.value = true;
      break;
    }
    // Videos are orders of magnitude bigger than the audio files this used to
    // handle (#149), so a silent "正在上传..." can sit there for minutes and
    // look hung. Report per-file percentage while the bytes are in flight, and
    // switch to a processing note once the server takes over (it still has to
    // probe the file and remux the audio track out).
    const label = files.length > 1 ? `（${i + 1}/${files.length}）` : '';
    const setProgress = (text: string) => {
      uploadMessageType.value = 'info';
      uploadMessage.value = `${text}${label}：${file.name}`;
    };
    setProgress('正在上传');
    try {
      const res = await axios.post('/api/music/local/upload', file, {
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-Filename': encodeURIComponent(file.name),
        },
        maxBodyLength: Infinity,
        onUploadProgress: (e) => {
          if (!e.total) return;
          const pct = Math.round((e.loaded / e.total) * 100);
          setProgress(pct >= 100 ? '服务端处理中' : `正在上传 ${pct}%`);
        },
      });
      if (res.data?.song) uploaded.push(res.data.song as Song);
    } catch (err: any) {
      if (err?.response?.status === 401 || err?.response?.status === 403) {
        // Stop sending the rest of the batch even if the session refresh fails.
        uploadStopped.value = true;
        void refreshPermissions().catch(() => {});
        void store.fetchProviders();
        break;
      }
      failed.push(`${file.name}: ${err?.response?.data?.error || '上传失败'}`);
    }
  }

  if (uploaded.length > 0) {
    const uploadedKeys = new Set(uploaded.map((s) => `${s.platform}-${s.id}`));
    allSongs.value = [
      ...uploaded,
      ...allSongs.value.filter((s) => !uploadedKeys.has(`${s.platform}-${s.id}`)),
    ];
    selectedSource.value = 'local';
    activeTab.value = 'songs';
    searched.value = true;
    uploadMessageType.value = failed.length ? 'error' : 'info';
    uploadMessage.value = failed.length
      ? `已上传 ${uploaded.length} 个，失败 ${failed.length} 个：${failed[0]}`
      : `已上传 ${uploaded.length} 个本地音频`;
  } else {
    uploadMessageType.value = 'error';
    uploadMessage.value = failed[0] || '上传失败';
  }

  uploading.value = false;
}

function badgeLabel(platform: string): string {
  if (platform === 'qq') return 'QQ';
  if (platform === 'bilibili') return 'B站';
  if (platform === 'youtube') return 'YouTube';
  if (platform === 'local') return '本地';
  if (platform === 'kugou') return '酷狗';
  if (platform === 'jellyfin') return 'Jellyfin';
  if (platform === 'subsonic') return 'Subsonic';
  return '网易云';
}

function badgeClass(platform: string): string {
  if (platform === 'qq') return 'badge-qq';
  if (platform === 'bilibili') return 'badge-bilibili';
  if (platform === 'youtube') return 'badge-youtube';
  if (platform === 'local') return 'badge-local';
  if (platform === 'kugou') return 'badge-kugou';
  if (platform === 'jellyfin') return 'badge-jellyfin';
  if (platform === 'subsonic') return 'badge-subsonic';
  return 'badge-netease';
}

onMounted(async () => {
  historyEntries.value = loadHistory();
  if (query.value) doSearch();
  await store.fetchProviders();
  fixupSelectedSource();
});

onBeforeUnmount(() => searchRequests.cancel());
</script>

<style lang="scss" scoped>
.back-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  opacity: 0.7;
  margin-bottom: 16px;
  transition: opacity var(--transition-fast);
  &:hover { opacity: 1; }
}

.search-header {
  margin-bottom: 24px;
}

.local-upload {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 16px;
  border: 1px dashed var(--border-color);
  border-radius: var(--radius-md);
  background: var(--bg-card);
  transition: border-color var(--transition-fast), background var(--transition-fast), transform var(--transition-fast);

  &.dragging {
    border-color: var(--color-primary);
    background: var(--color-primary-10);
    transform: translateY(-1px);
  }

  &.uploading {
    opacity: 0.8;
  }
}

.upload-icon {
  flex-shrink: 0;
  font-size: 28px;
  color: var(--color-primary);
}

.upload-copy {
  flex: 1;
  min-width: 0;
}

.upload-title {
  font-size: 14px;
  font-weight: var(--fw-semi);
  color: var(--text-primary);
}

.upload-subtitle {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-tertiary);
  line-height: 1.4;
}

.upload-btn {
  flex-shrink: 0;
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  background: var(--color-primary);
  color: var(--color-on-primary);
  font-size: 13px;
  font-weight: var(--fw-semi);
  cursor: pointer;

  &:disabled {
    cursor: not-allowed;
    opacity: 0.65;
  }
}

.file-input {
  display: none;
}

.local-upload.disabled {
  opacity: 0.65;
  border-style: solid;
}

.upload-message {
  margin-top: 8px;
  font-size: 12px;
  color: var(--text-secondary);

  &.error {
    color: #e74c3c;
  }
}

.search-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
  padding: 14px 20px;
  background: var(--bg-card);
  border-radius: var(--radius-md);
  margin-bottom: 16px;
}

.search-clear {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  font-size: 18px;
  color: var(--text-tertiary);
  cursor: pointer;
  transition: color var(--transition-fast);

  &:hover { color: var(--text-primary); }
}

.history-dropdown {
  position: absolute;
  top: calc(100% - 10px);
  left: 0;
  right: 0;
  z-index: 20;
  padding: 8px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.35);
}

.history-dropdown-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px 8px;
  font-size: 12px;
  color: var(--text-tertiary);
}

.history-clear-btn {
  font-size: 12px;
  font-family: inherit;
  color: var(--text-secondary);
  cursor: pointer;

  &:hover { color: var(--color-primary); }
}

.history-dropdown-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background var(--transition-fast);

  &:hover { background: var(--bg-card); }
}

.history-item-icon {
  flex-shrink: 0;
  font-size: 16px;
  color: var(--text-tertiary);
}

.history-item-query {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-item-remove {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  font-size: 14px;
  color: var(--text-tertiary);
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--transition-fast), color var(--transition-fast);

  .history-dropdown-item:hover & { opacity: 1; }

  &:hover { color: #e74c3c; }
}

.search-intro {
  padding: 24px 0;
}

.history-tags-title {
  font-size: 13px;
  color: var(--text-tertiary);
  margin-bottom: 12px;
}

.history-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.history-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px;
  border-radius: 999px;
  background: var(--bg-card);
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
  font-size: 13px;
  font-family: inherit;
  cursor: pointer;
  transition: color var(--transition-fast), border-color var(--transition-fast);

  &:hover {
    color: var(--color-primary);
    border-color: var(--color-primary);
  }
}

.search-intro-text {
  font-size: 14px;
  color: var(--text-tertiary);
}

.artist-row {
  display: flex;
  gap: 18px;
  overflow-x: auto;
  padding-bottom: 8px;
  margin-bottom: 16px;
}

.artist-card {
  flex: 0 0 auto;
  width: 104px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  text-decoration: none;
  color: inherit;
}

.artist-avatar {
  width: 96px;
  height: 96px;
  border-radius: 50%;
  object-fit: cover;
  background: var(--bg-secondary);
  transition: transform var(--transition-fast);
}

.artist-avatar-fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 34px;
  color: var(--text-tertiary);
}

.artist-card:hover .artist-avatar {
  transform: scale(1.05);
}

.artist-card-name {
  margin-top: 8px;
  max-width: 100%;
  font-size: 13px;
  font-weight: var(--fw-semi);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.artist-card-sub {
  font-size: 11px;
  color: var(--text-tertiary);
}

.search-icon {
  font-size: 22px;
  opacity: 0.4;
  margin-right: 12px;
}

.search-input {
  flex: 1;
  border: none;
  background: none;
  outline: none;
  font-size: 16px;
  font-family: inherit;
  color: var(--text-primary);

  &::placeholder {
    color: var(--text-tertiary);
  }
}

.loading {
  text-align: center;
  padding: 40px;
  color: var(--text-secondary);
}

.search-source-statuses {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 16px;

  ul {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 0;
    margin: 0;
    list-style: none;
  }

  li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px;
    padding: 4px 8px;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    color: var(--text-secondary);
    font-size: 12px;
  }

  strong { color: var(--text-primary); }
  li.error span:first-of-type, li.timeout span:first-of-type, .search-error { color: var(--danger, #d46666); }
  button:disabled { opacity: 0.6; cursor: default; }
}

.empty {
  text-align: center;
  padding: 60px;
  color: var(--text-tertiary);
  font-size: 14px;
}

.results {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.source-bar {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.source-btn {
  padding: 5px 16px;
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-family: inherit;
  font-weight: var(--fw-semi);
  color: var(--text-secondary);
  background: var(--bg-card);
  cursor: pointer;
  transition: all var(--transition-fast);
  white-space: nowrap;

  &:hover { color: var(--text-primary); }

  &.active {
    color: var(--color-primary);
    background: var(--color-primary-12);
  }
}

.tab-bar {
  display: flex;
  gap: 6px;
  margin-bottom: 24px;
  padding: 4px;
  background: var(--bg-card);
  border-radius: var(--radius-md);
  width: fit-content;
}

.tab {
  padding: 8px 20px;
  border-radius: calc(var(--radius-md) - 2px);
  font-size: 14px;
  font-family: inherit;
  font-weight: var(--fw-semi);
  color: var(--text-secondary);
  background: transparent;
  cursor: pointer;
  transition: all var(--transition-fast);
  white-space: nowrap;

  &:hover { color: var(--text-primary); }

  &.active {
    background: var(--color-primary);
    color: var(--color-on-primary);
    .tab-count { opacity: 0.85; }
  }
}

.tab-count {
  margin-left: 5px;
  opacity: 0.55;
  font-weight: var(--fw-regular);
  font-size: 13px;

  &::before { content: '('; }
  &::after  { content: ')'; }
}

.result-section {
  margin-bottom: 32px;
}

.load-more-wrap {
  display: flex;
  justify-content: center;
  margin: 8px 0 32px;
}

.load-more-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 9px 28px;
  border-radius: var(--radius-md);
  font-size: 14px;
  font-family: inherit;
  font-weight: var(--fw-semi);
  color: var(--text-secondary);
  background: var(--bg-card);
  cursor: pointer;
  transition: color var(--transition-fast), background var(--transition-fast);

  &:hover:not(:disabled) {
    color: var(--color-primary);
    background: var(--color-primary-12);
  }

  &:disabled {
    cursor: not-allowed;
    opacity: 0.7;
  }

  .spin {
    animation: load-more-spin 0.8s linear infinite;
  }
}

@keyframes load-more-spin {
  to { transform: rotate(360deg); }
}
.card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 16px 28px;
}
.card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  text-decoration: none;
  color: inherit;
  .card-name { font-size: 14px; line-height: 1.3; max-height: 2.6em; overflow: hidden; }
  .card-sub  { font-size: 12px; opacity: 0.6; }
}

.platform-badge {
  vertical-align: middle;
  flex-shrink: 0;
  font-size: var(--fs-micro);
  font-weight: var(--fw-semi);
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  line-height: 1.4;
}

.badge-netease {
  background: var(--brand-netease-15);
  color: var(--brand-netease);
}

.badge-qq {
  background: var(--brand-qq-15);
  color: var(--brand-qq);
}

.badge-bilibili {
  background: var(--brand-bilibili-15);
  color: var(--brand-bilibili);
}

.badge-youtube {
  background: var(--brand-youtube-12);
  color: var(--brand-youtube);
}

.badge-local {
  background: var(--color-primary-10);
  color: var(--color-primary);
}

.badge-kugou {
  background: var(--brand-kugou-12);
  color: var(--brand-kugou);
}

.badge-jellyfin {
  background: var(--brand-jellyfin-12);
  color: var(--brand-jellyfin);
}

.badge-subsonic {
  background: var(--brand-subsonic-12);
  color: var(--brand-subsonic);
}

.fav-badge {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(4px);
  color: rgba(255, 255, 255, 0.7);
  font-size: 16px;
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--transition-fast), color var(--transition-fast);
  z-index: 2;

  .card:hover & {
    opacity: 1;
  }

  &.favorited {
    color: #e74c3c;
    opacity: 1;
  }

  &:hover {
    color: #e74c3c;
    background: rgba(0, 0, 0, 0.7);
  }
}
</style>
