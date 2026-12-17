<template>
  <section class="listening">
    <div class="tools-heading">
      <h2>{{ mode === 'recap' ? '本场回顾' : '智能歌单' }}</h2>
      <button :disabled="busy" @click="refresh">刷新</button>
    </div>
    <p v-if="notice" role="status">{{ notice }}</p>
    <template v-if="mode === 'recap'">
      <p>按实际播放顺序保留最近 200 次开播。主动停止后，下次开播会开启新一场。重启后清空。</p>
      <p v-if="!entries.length && !busy">本场还没有播出歌曲。</p>
      <div v-for="(item, i) in entries" :key="i" class="recap">
        <time>{{ new Date(item.startedAt).toLocaleTimeString() }}</time>
        <div class="track"><strong>{{ item.name }}</strong><small>{{ item.artist }} · {{ item.platform }}</small></div>
        <span>{{ Math.floor(item.playedMs / 60000) }}:{{ String(Math.floor(item.playedMs / 1000) % 60).padStart(2, '0') }}</span>
        <span class="state" :class="{ live: item.outcome === 'playing' }">{{ labels[item.outcome] }}</span>
      </div>
    </template>
    <template v-else>
      <p>保存筛选规则，每次生成时读取最新曲目。仅自己可见，自动排除已停用的音源和临时上传。</p>
      <div class="saved">
        <button v-for="item in rules" :key="item.id" :class="{ chosen: name === item.name }" :disabled="busy" @click="select(item)">{{ item.name }}</button>
      </div>
      <fieldset :disabled="busy">
        <label>曲目来自
          <select v-model="rule.from" @change="rule.playlistId = ''; rule.platform = ''; ifSubsonic()">
            <option value="history">本房间最近 500 首</option>
            <option v-if="shared.length || rule.from === 'shared'" value="shared">共享播放清单</option>
            <option v-if="subsonic || rule.from === 'subsonic'" value="subsonic">Subsonic 歌单</option>
          </select>
        </label>
        <label v-if="rule.from !== 'history'">选择清单
          <select v-model="rule.playlistId">
            <option disabled value="">请选择</option>
            <option v-for="list in (rule.from === 'shared' ? shared : library)" :key="list.id" :value="String(list.id)">{{ list.name }}</option>
          </select>
        </label>
        <label v-if="rule.from !== 'subsonic'">音源
          <select v-model="rule.platform">
            <option value="">全部已启用</option>
            <option v-for="p in platforms" :key="p" :value="p">{{ platformNames[p] || p }}</option>
          </select>
        </label>
        <label>歌手包含<input v-model="rule.artist" placeholder="不限" maxlength="100" /></label>
        <label>过滤近期播放
          <select v-model="rule.excludeHours">
            <option :value="0">不排除</option>
            <option :value="24">跳过最近 24 小时</option>
            <option :value="168">跳过最近 7 天</option>
            <option :value="720">跳过最近 30 天</option>
          </select>
        </label>
        <label>最多几首<input type="number" min="1" max="50" v-model.number="rule.limit" /></label>
        <label>歌单名称<input v-model.trim="name" maxlength="60" placeholder="保存时填写" /></label>
      </fieldset>
      <div class="actions">
        <button class="primary" :disabled="busy || invalid" @click="generate">生成歌单</button>
        <button :disabled="busy || !name || invalid" @click="save">{{ existing ? '更新规则' : '保存规则' }}</button>
        <button v-if="existing" :disabled="busy" @click="remove">删除规则</button>
        <button v-if="songs.length && store.canUsePlayback('player.queue')" :disabled="busy" @click="enqueue">全部加入队列（{{ songs.length }}）</button>
      </div>
      <p v-if="generated && !songs.length">暂无匹配曲目。可以放宽筛选条件，再次生成。</p>
      <SongCard v-for="(song, i) in songs" :key="song.platform + ':' + song.id" :song="song" :index="i + 1"
        @play="store.playSong(song)" @playNext="store.playNextSong(song)" @add="store.addSong(song)" />
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted, watch } from 'vue';
import axios from 'axios';
import { usePlayerStore, type Song } from '../stores/player.js';
import SongCard from './SongCard.vue';
const props = defineProps<{ botId: string; mode: 'recap' | 'smart' }>();
const store = usePlayerStore();
const labels = { playing: '播放中', finished: '已播完', skipped: '已跳过', stopped: '已停止', failed: '中断' };
const platformNames: Record<string, string> = { netease: '网易云', qq: 'QQ 音乐', bilibili: '哔哩哔哩', kugou: '酷狗音乐', youtube: 'YouTube', jellyfin: 'Jellyfin', subsonic: 'Subsonic', spotify: 'Spotify' };
const platforms = computed(() => store.enabledProviders.filter(p => p !== 'local'));
type Rule = { from: 'history' | 'shared' | 'subsonic'; playlistId: string; artist: string; platform: string; excludeHours: number; limit: number };
type Named = { id: number; name: string; rule: Rule };
type Choice = { id: number | string; name: string };
type Entry = Pick<Song, 'name'|'artist'|'platform'> & { startedAt: number; playedMs: number; outcome: keyof typeof labels };
const rule = ref<Rule>({ from: 'history', playlistId: '', artist: '', platform: '', excludeHours: 0, limit: 20 });
const name = ref('');
const rules = ref<Named[]>([]);
const existing = computed(() => rules.value.find(r => r.name === name.value));
const shared = ref<Choice[]>([]);
const library = ref<Choice[]>([]);
const subsonic = ref(false);
const entries = ref<Entry[]>([]);
const songs = ref<Song[]>([]);
const generated = ref(false);
const notice = ref('');
const busy = ref(false);
const invalid = computed(() => !Number.isInteger(rule.value.limit) || rule.value.limit < 1 || rule.value.limit > 50 ||
  (rule.value.from !== 'history' && !rule.value.playlistId));
const controller = new AbortController();
const opts = { signal: controller.signal };
const url = '/api/bot/' + encodeURIComponent(props.botId) + '/room/';
watch(rule, () => { generated.value = false; songs.value = []; notice.value = ''; }, { deep: true, flush: 'sync' });
async function perform(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  notice.value = '';
  try { await action(); }
  catch (e) {
    notice.value = axios.isAxiosError(e) && e.response?.data?.error ? e.response.data.error : '操作未完成，请刷新重试。';
  } finally { busy.value = false; }
}
async function fetchLibrary() {
  library.value = [];
  if (rule.value.from === 'subsonic') {
    if (!subsonic.value) { notice.value = 'Subsonic 音源已停用。'; return; }
    library.value = (await axios.get('/api/music/user/playlists?platform=subsonic', opts)).data.playlists;
  }
}
function ifSubsonic() { void perform(fetchLibrary); }
function refresh() {
  return perform(async () => {
    if (props.mode === 'recap') {
      entries.value = (await axios.get(url + 'recap', opts)).data.entries;
    } else {
      const { data } = await axios.get(url + 'smart', opts);
      rules.value = data.rules;
      shared.value = data.shared;
      subsonic.value = data.subsonic;
      songs.value = [];
      generated.value = false;
      await fetchLibrary();
    }
  });
}
function select(item: Named) {
  name.value = item.name;
  rule.value = { ...item.rule };
  void perform(async () => { await fetchLibrary(); await preview(); });
}
async function preview() {
  songs.value = [];
  generated.value = false;
  songs.value = (await axios.post(url + 'smart/preview', { rule: rule.value }, opts)).data.songs;
  generated.value = true;
}
function generate() { void perform(preview); }
function save() {
  void perform(async () => {
    rules.value = (await axios.put(url + 'smart', { rule: rule.value, name: name.value }, opts)).data.rules;
    notice.value = '已保存，下次选择时会自动更新曲目。';
  });
}
function remove() {
  const item = existing.value;
  if (!item || !confirm('删除「' + item.name + '」的规则？')) return;
  void perform(async () => {
    await axios.delete(url + 'smart/' + item.id, opts);
    rules.value = rules.value.filter(r => r.id !== item.id);
    name.value = '';
  });
}
function enqueue() {
  void perform(async () => {
    let added = 0;
    const songsToAdd = songs.value;
    for (const song of songsToAdd) {
      if (controller.signal.aborted || store.activeBotId !== props.botId || !store.canUsePlayback('player.queue')) break;
      try {
        await axios.post('/api/player/' + encodeURIComponent(props.botId) + '/add-song', { song }, opts);
        added++;
      } catch { break; }
    }
    notice.value = '已加入 ' + added + ' / ' + songsToAdd.length + ' 首' + (added < songsToAdd.length ? '，其余未加入，请检查权限和音源。' : '。');
  });
}
onMounted(refresh);
onUnmounted(() => controller.abort());
</script>

<style scoped>
.listening { padding-bottom: 24px; }
.tools-heading, .actions, .saved, .recap { display: flex; gap: 10px; align-items: center; }
.tools-heading { justify-content: space-between; }
h2 { font-size: 18px; }
p, small, time { color: var(--text-secondary); font-size: 13px; line-height: 1.6; }
p, .actions, .saved { margin: 14px 0; }
.actions, .saved { flex-wrap: wrap; }
fieldset { border: none; display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,195px),1fr)); gap: 14px; padding: 0; min-width: 0; }
label { display: grid; gap: 6px; font-size: 13px; min-width: 0; }
button, select, input { background: var(--bg-secondary); padding: 10px 14px; border: 1px solid var(--border-color); color: inherit; font-size: 14px; border-radius: 10px; min-width: 0; max-width: 100%; overflow-wrap: anywhere; }
.chosen { border-color: var(--color-primary); }
.primary { background: var(--color-primary); color: white; }
:disabled { opacity: .55; }
.recap { border-bottom: 1px solid var(--border-color); padding: 12px 0; font-size: 14px; }
.track { min-width: 0; flex: 1; }
.track > * { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.live { color: var(--color-online); }
@media (max-width: 520px) { time { display: none; } }
</style>
