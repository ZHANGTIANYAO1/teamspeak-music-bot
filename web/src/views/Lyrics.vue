<template>
  <div class="lyrics-page" :style="bgStyle">
    <div class="lyrics-overlay" />
    <button class="back-btn" @click="goBack">
      <Icon icon="mdi:arrow-left" />
      返回
    </button>

    <div v-if="currentSong" class="lyrics-content">
      <div class="lyrics-left">
        <CoverArt :url="currentSong.coverUrl" :size="280" :radius="14" :show-shadow="true" />
        <div class="song-meta">
          <div class="song-name">{{ currentSong.name }}</div>
          <div class="song-artist">{{ currentSong.artist }}</div>
        </div>
      </div>

      <div class="lyrics-right" :class="{ 'lyrics-untimed': unsynced }">
        <div v-if="loading" class="lyrics-loading">加载歌词中...</div>
        <div v-else-if="lines.length === 0" class="lyrics-empty">暂无歌词</div>
        <div v-else-if="unsynced" class="lyrics-plain">{{ plainLyrics }}</div>
        <div v-else class="lyrics-scroll" ref="scrollContainer">
          <div class="lyrics-inner" :style="{ transform: `translateY(${scrollOffset}px)`, transition: 'transform 0.6s cubic-bezier(0.25, 0.1, 0.25, 1)' }">
            <div class="lyrics-spacer" />
            <div
              v-for="(line, i) in lines"
              :key="i"
              :ref="el => { if (el) lineRefs[i] = el as HTMLElement }"
              class="lyrics-line"
              :class="{ active: i === activeLine }"
              @click="seekToLine(i)"
            >
              <div class="lyrics-text">{{ line.text }}</div>
              <div v-if="line.translation" class="lyrics-translation">{{ line.translation }}</div>
            </div>
            <div class="lyrics-spacer" />
          </div>
        </div>
      </div>
    </div>

    <div v-else class="no-song">
      当前没有正在播放的歌曲
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import axios from 'axios';
import { usePlayerStore } from '../stores/player.js';
import CoverArt from '../components/CoverArt.vue';

const router = useRouter();
const store = usePlayerStore();
const currentSong = computed(() => store.currentSong);

function goBack() {
  if (window.history.length > 1) {
    router.back();
  } else {
    router.push('/');
  }
}

interface LyricLine {
  time: number;
  text: string;
  translation?: string;
  synced?: boolean;
}

const lines = ref<LyricLine[]>([]);
const unsynced = computed(() => lines.value[0]?.synced === false);
const plainLyrics = computed(() => lines.value.map((line) => line.text).join('\n'));
const activeLine = ref(-1);
const loading = ref(false);
const scrollContainer = ref<HTMLElement | null>(null);
const lineRefs = ref<Record<number, HTMLElement>>({});
const scrollOffset = ref(0);
let syncTimer: ReturnType<typeof setInterval> | null = null;

const bgStyle = computed(() => {
  if (currentSong.value?.coverUrl) {
    return {
      backgroundImage: `url(${currentSong.value.coverUrl})`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
    };
  }
  return {};
});

async function fetchLyrics() {
  if (!currentSong.value) return;
  loading.value = true;
  lines.value = [];
  activeLine.value = -1;
  scrollOffset.value = 0;

  try {
    const res = await axios.get(`/api/music/lyrics/${encodeURIComponent(currentSong.value.id)}`, {
      params: { platform: currentSong.value.platform },
    });
    lines.value = res.data.lyrics || [];
  } catch {
    lines.value = [];
  } finally {
    loading.value = false;
  }
}

function findActiveLine(elapsed: number): number {
  if (lines.value.length === 0) return -1;
  // Find the last line whose time <= elapsed
  let idx = -1;
  for (let i = 0; i < lines.value.length; i++) {
    if (lines.value[i].time <= elapsed) {
      idx = i;
    } else {
      break;
    }
  }
  return idx;
}

function scrollToActiveLine(idx: number) {
  const el = lineRefs.value[idx];
  const container = scrollContainer.value;
  if (!el || !container) return;

  // Use CSS transform for smooth, jank-free scrolling
  const containerHeight = container.clientHeight;
  const lineTop = el.offsetTop;
  const lineHeight = el.offsetHeight;
  const targetOffset = -(lineTop - containerHeight / 2 + lineHeight / 2);
  scrollOffset.value = targetOffset;
}

function syncLyrics() {
  if (!store.isPlaying || unsynced.value || lines.value.length === 0) return;
  // liveElapsed() (action) is recomputed now; the cached `elapsed` getter only
  // refreshed on server pushes, leaving highlights ~half a line behind (#107).
  const elapsed = store.liveElapsed();
  const idx = findActiveLine(elapsed);
  // Only update when the active line actually changes
  if (idx !== activeLine.value && idx >= 0) {
    activeLine.value = idx;
    scrollToActiveLine(idx);
  }
}

function seekToLine(index: number) {
  // Can't actually seek server-side playback, just highlight
  activeLine.value = index;
  scrollToActiveLine(index);
}

function startSync() {
  stopSync();
  syncTimer = setInterval(syncLyrics, 500);
}

function stopSync() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}

watch(currentSong, () => {
  fetchLyrics();
  lineRefs.value = {};
});

watch(() => store.isPlaying, (playing) => {
  if (playing) startSync();
  else stopSync();
}, { immediate: true });

onMounted(() => {
  if (currentSong.value) fetchLyrics();
  if (store.isPlaying) startSync();
});

onUnmounted(() => {
  stopSync();
});
</script>

<style lang="scss" scoped>
.lyrics-page {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: flex;
  align-items: center;
  justify-content: center;
}

.lyrics-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.75);
  backdrop-filter: blur(60px);
  -webkit-backdrop-filter: blur(60px);
}

.back-btn {
  position: absolute;
  top: 24px;
  left: 24px;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  color: rgba(255, 255, 255, 0.7);
  transition: color var(--transition-fast);
  &:hover { color: white; }
}

.lyrics-content {
  position: relative;
  z-index: 1;
  display: flex;
  gap: 60px;
  max-width: 1000px;
  width: 100%;
  padding: 40px;
  height: 80vh;
}

.lyrics-left {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 24px;
  flex-shrink: 0;
}

.song-meta {
  text-align: center;
}

.song-name {
  font-size: 20px;
  font-weight: 700;
  color: white;
  margin-bottom: 4px;
}

.song-artist {
  font-size: 14px;
  color: rgba(255, 255, 255, 0.6);
}

.lyrics-right {
  flex: 1;
  overflow: hidden;
  position: relative;

  &:not(.lyrics-untimed) {
    mask-image: linear-gradient(transparent 0%, black 15%, black 85%, transparent 100%);
    -webkit-mask-image: linear-gradient(transparent 0%, black 15%, black 85%, transparent 100%);
  }
}

.lyrics-scroll {
  height: 100%;
  overflow: hidden;
  position: relative;
}

.lyrics-plain {
  height: 100%;
  overflow-y: auto;
  padding: 16px 0;
  color: rgba(255, 255, 255, 0.85);
  font-size: 18px;
  line-height: 1.8;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.lyrics-inner {
  will-change: transform;
}

.lyrics-spacer {
  height: 40%;
}

.lyrics-line {
  padding: 8px 0;
  cursor: pointer;
  transition: all 0.4s cubic-bezier(0.25, 0.1, 0.25, 1);

  .lyrics-text {
    font-size: 18px;
    line-height: 1.5;
    color: rgba(255, 255, 255, 0.3);
    transition: all 0.4s cubic-bezier(0.25, 0.1, 0.25, 1);
  }

  .lyrics-translation {
    font-size: 14px;
    line-height: 1.4;
    color: rgba(255, 255, 255, 0.15);
    margin-top: 2px;
    transition: all 0.4s cubic-bezier(0.25, 0.1, 0.25, 1);
  }

  &.active {
    .lyrics-text {
      font-size: 22px;
      font-weight: 600;
      color: white;
    }
    .lyrics-translation {
      color: rgba(255, 255, 255, 0.5);
    }
  }

  &:hover:not(.active) {
    .lyrics-text {
      color: rgba(255, 255, 255, 0.5);
    }
  }
}

.lyrics-loading,
.lyrics-empty {
  color: rgba(255, 255, 255, 0.5);
  font-size: 14px;
  text-align: center;
  padding: 60px 0;
}

.no-song {
  position: relative;
  z-index: 1;
  color: rgba(255, 255, 255, 0.5);
  font-size: 16px;
}
</style>
