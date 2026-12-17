<template>
  <details class="room" @toggle="toggle">
    <summary>房间播放设置{{ isAdmin ? '与诊断' : '' }}</summary>
    <div v-if="room" class="options">
      <label>
        <input type="checkbox" v-model="room.settings.fairQueue" />
        <span>公平点歌<small>按点歌人轮流排队，手动插入下一首优先。</small></span>
      </label>
      <label>
        <input type="checkbox" v-model="room.settings.loudnessNormalization" />
        <span>响度均衡<small>使用 FFmpeg 调整不同曲目的响度，从下次解码起生效。可能增加 CPU 占用，Spotify 直通音频除外。</small></span>
      </label>
      <label class="autoplay">
        <span>播完后自动续播<small>{{ room.savedQueuesEnabled ? '选择共享播放清单。主动停止时不会续播。' : '请先在「播放与音质」开启保存/加载播放清单。' }}</small></span>
        <select v-model="room.settings.autoplayQueueId" :disabled="!room.savedQueuesEnabled">
          <option :value="null">关闭</option>
          <option v-for="q in room.queues" :key="q.id" :value="q.id">{{ q.name }} · {{ q.songCount }} 首</option>
        </select>
      </label>
      <div class="actions">
        <button class="primary" :disabled="busy" @click="save">保存房间设置</button>
        <button v-if="isAdmin" :disabled="busy" @click="check">检查播放状态</button>
        <button :disabled="busy" @click="load">重新加载</button>
      </div>
    </div>
    <div v-if="report && isAdmin" class="report">
      <strong>{{ diagnose(report) }}</strong>
      <div class="stats">
        <span>TeamSpeak · {{ report.connected ? '已连接' : '未连接' }}</span>
        <span>FFmpeg · {{ report.ffmpegAvailable ? '可用' : '异常' }}</span>
        <span>最近音源 · {{ report.source.platform || '未检查' }}</span>
        <span>语音加密 · {{ report.encryptedVoice ? '已开' : '未开' }}</span>
        <span>音量 · {{ report.volume }}%</span>
        <span>近 10 秒 · 解码 {{ report.last10s.decoded }} 帧 / 提交 {{ report.last10s.accepted }} 帧</span>
      </div>
      <div class="actions">
        <button :disabled="busy || !report.connected || report.playing || report.paused || report.toneActive" @click="testTone">发送 3 秒测试音</button>
        <button @click="copy">复制脱敏报告</button>
      </div>
      <details><summary>预览报告</summary><pre>{{ preview }}</pre></details>
    </div>
    <p v-if="notice" role="status">{{ notice }}</p>
  </details>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import axios from 'axios';
import { useSession } from '../composables/useSession.js';
import { diagnose, type Report } from './roomDiagnostics.js';
const props = defineProps<{ botId: string; name: string }>();
const { isAdmin } = useSession();
type Room = {
  settings: { fairQueue: boolean; loudnessNormalization: boolean; autoplayQueueId: number | null };
  savedQueuesEnabled: boolean;
  queues: { id: number; name: string; songCount: number }[];
};
const room = ref<Room>();
const busy = ref(false);
const notice = ref('');
const report = ref<Report>();
const url = '/api/bot/' + encodeURIComponent(props.botId) + '/room';
const preview = computed(() => JSON.stringify(report.value, null, 2));

function toggle(event: Event) {
  if ((event.target as HTMLDetailsElement).open && !busy.value) void load();
}
async function load() {
  busy.value = true;
  notice.value = '';
  report.value = undefined;
  try {
    const { data } = await axios.get<Room>(url);
    if (!data.savedQueuesEnabled) data.settings.autoplayQueueId = null;
    room.value = data;
  } catch { room.value = undefined; notice.value = '无法读取设置，请重新加载。'; }
  finally { busy.value = false; }
}
async function save() {
  if (!room.value) return;
  busy.value = true;
  try {
    room.value = (await axios.put<Room>(url, room.value.settings)).data;
    notice.value = '已保存到「' + props.name + '」。';
  } catch { notice.value = '无法保存，请检查权限和共享清单是否有效。'; }
  finally { busy.value = false; }
}
async function check() {
  busy.value = true;
  notice.value = '';
  report.value = undefined;
  try { report.value = (await axios.get<Report>(url + '/diagnostics')).data; }
  catch { notice.value = '暂时无法检查播放状态。'; }
  finally { busy.value = false; }
}
async function testTone() {
  if (!confirm('在「' + props.name + '」所在频道发送 3 秒低音量测试音？频道内所有人都可能听到。')) return;
  busy.value = true;
  notice.value = '正在试音…';
  try {
    await axios.post(url + '/test-tone', { confirmed: true });
    notice.value = '已发送，请让频道中的听众确认是否听到。';
  } catch { notice.value = '试音未完成，请确认机器人已连接且空闲，重新检查播放状态。'; }
  finally { busy.value = false; }
}
async function copy() {
  try { await navigator.clipboard.writeText(preview.value); notice.value = '已复制脱敏报告。'; }
  catch { notice.value = '请展开预览，手动复制报告。'; }
}
</script>

<style scoped>
.room { padding: 8px 12px; font-size: 14px; }
summary { cursor: pointer; font-weight: 600; padding: 6px 0; }
.options, .report { display: grid; gap: 16px; margin: 12px 0; }
.report { padding: 16px; background: var(--bg-secondary); border-radius: 12px; line-height: 1.6; }
.stats { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,180px),1fr)); gap: 6px; font-size: 13px; }
label, .actions { display: flex; align-items: center; gap: 12px; }
.actions, .autoplay { flex-wrap: wrap; }
.autoplay { justify-content: space-between; }
input { width: 18px; height: 18px; flex-shrink: 0; accent-color: var(--color-primary); }
small { display: block; margin-top: 4px; color: var(--text-secondary); line-height: 1.6; }
button, select { background: var(--hover-bg); border-radius: 8px; color: inherit; font-size: 13px; padding: 8px 12px; max-width: 100%; }
option { background: var(--bg-secondary); }
button.primary { background: var(--color-primary); color: white; }
:disabled { opacity: .5; cursor: not-allowed; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
p { font-size: 13px; margin: 10px 0; }
</style>
