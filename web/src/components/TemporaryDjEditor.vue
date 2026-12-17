<template>
  <section class="dj-editor" aria-label="临时 DJ 授权">
    <p class="dj-hint">限时允许成员在一台已可访问的机器人上控制播放和整理队列。</p>
    <p v-if="activeGrant" class="dj-status" role="status">
      {{ bots.find(bot => bot.id === activeGrant?.botId)?.name ?? activeGrant.botId }}
      · {{ new Date(activeGrant.expiresAt).toLocaleString() }} 到期
    </p>
    <p v-else-if="loading">加载授权中…</p>
    <p v-else-if="!loadFailed">当前没有临时授权。</p>
    <form v-if="!loading && !loadFailed" class="dj-form" @submit.prevent="grantDj">
      <label>
        机器人
        <select v-model="botId" :disabled="busy || eligibleBots.length === 0" required>
          <option value="" disabled>{{ eligibleBots.length ? '选择机器人' : '成员暂无可访问的机器人' }}</option>
          <option v-for="bot in eligibleBots" :key="bot.id" :value="bot.id">{{ bot.name }}</option>
        </select>
      </label>
      <label>
        时长（分钟）
        <input v-model.number="minutes" type="number" min="1" max="1440" step="1" :disabled="busy" required />
      </label>
      <button type="submit" class="primary" :disabled="busy || !canSubmit">
        {{ activeGrant ? '更新授权' : '授予临时 DJ' }}
      </button>
      <button v-if="activeGrant" type="button" :disabled="busy" @click="revokeDj">撤销授权</button>
    </form>
    <p v-if="error" class="dj-error" role="alert">{{ error }}</p>
    <button v-if="loadFailed" type="button" @click="load">重新加载</button>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';

interface DjGrant {
  botId: string;
  expiresAt: number;
}

interface DjGrantResponse {
  grant: DjGrant | null;
  bots: 'all' | string[];
  serverTime: number;
}

const props = defineProps<{ memberId: string; bots: Array<{ id: string; name: string }> }>();
const endpoint = `/api/users/${encodeURIComponent(props.memberId)}/dj-grant`;
const activeGrant = ref<DjGrant | null>(null);
const botAccess = ref<'all' | string[]>([]);
const botId = ref('');
const minutes = ref(30);
const busy = ref(false);
const loading = ref(true);
const loadFailed = ref(false);
const error = ref('');
const abort = new AbortController();
let expiryTimer: ReturnType<typeof setTimeout> | undefined;

const eligibleBots = computed(() => {
  const access = botAccess.value;
  return props.bots.filter(bot => access === 'all' || access.includes(bot.id));
});
const canSubmit = computed(() => eligibleBots.value.some(bot => bot.id === botId.value)
  && Number.isSafeInteger(minutes.value) && minutes.value >= 1 && minutes.value <= 1440);

function showGrant(grant: DjGrant | null, serverTime = Date.now()) {
  clearTimeout(expiryTimer);
  activeGrant.value = grant;
  if (grant) {
    expiryTimer = setTimeout(() => { activeGrant.value = null; }, Math.max(0, grant.expiresAt - serverTime));
  }
}

async function send(method: 'GET' | 'PUT' | 'DELETE', body?: { botId: string; durationMinutes: number }) {
  const res = await fetch(endpoint, {
    method,
    signal: abort.signal,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new Error(detail.error ?? `HTTP ${res.status}`);
  }
  return res.status === 204 ? null : await res.json() as DjGrantResponse;
}

async function load() {
  loading.value = true;
  loadFailed.value = false;
  error.value = '';
  try {
    const data = await send('GET');
    if (!data || abort.signal.aborted) return;
    botAccess.value = data.bots;
    showGrant(data.grant, data.serverTime);
    botId.value = data.grant?.botId ?? eligibleBots.value[0]?.id ?? '';
  } catch {
    if (abort.signal.aborted) return;
    loadFailed.value = true;
    error.value = '加载临时 DJ 授权失败。';
  } finally {
    loading.value = false;
  }
}

async function grantDj() {
  if (!canSubmit.value || busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    const data = await send('PUT', { botId: botId.value, durationMinutes: minutes.value });
    if (data && !abort.signal.aborted) {
      botAccess.value = data.bots;
      showGrant(data.grant, data.serverTime);
    }
  } catch (err) {
    if (!abort.signal.aborted) error.value = `授予失败 · ${(err as Error).message}`;
  } finally {
    busy.value = false;
  }
}

async function revokeDj() {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await send('DELETE');
    if (!abort.signal.aborted) showGrant(null);
  } catch (err) {
    if (!abort.signal.aborted) error.value = `撤销失败 · ${(err as Error).message}`;
  } finally {
    busy.value = false;
  }
}

onMounted(load);
onUnmounted(() => {
  abort.abort();
  clearTimeout(expiryTimer);
});
</script>

<style scoped>
.dj-editor {
  display: grid;
  gap: 10px;
  padding: 14px 16px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-secondary);
  font-size: 13px;
}

.dj-editor p { margin: 0; }
.dj-hint { color: var(--text-secondary); }
.dj-status { font-weight: 600; }
.dj-error { color: #e45d5d; }

.dj-form {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 10px;
}

.dj-form label {
  display: grid;
  gap: 4px;
  font-weight: 500;
}

.dj-editor :is(select, input, button) {
  padding: 7px 11px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font: inherit;
}

.dj-form input { width: 100px; }
.dj-editor button { width: fit-content; }
.dj-editor button.primary {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: var(--color-on-primary);
}

.dj-editor button:disabled { opacity: .5; cursor: default; }
</style>
