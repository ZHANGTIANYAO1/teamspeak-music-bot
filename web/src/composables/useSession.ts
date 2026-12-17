import { ref, computed, readonly } from "vue";

interface User {
  id: string;
  username: string;
  role: 'admin' | 'member' | 'guest';
  capabilities?: string[];
  bots?: "all" | string[];
  guest?: Record<string, boolean> | null;
  accentColor?: string | null;
  temporaryDj?: { botId: string; expiresAt: number } | null;
  serverTime?: number;
}

const currentUser = ref<User | null>(null);
const needsSetup = ref<boolean | null>(null); // null = unknown / not fetched yet
const guestAllowed = ref(false);
const ready = ref(false);

let pollTimer: ReturnType<typeof setInterval> | null = null;
let djExpiryTimer: ReturnType<typeof setTimeout> | null = null;
let djDeadline = 0;
let refreshSequence = 0;
let lastRefreshAt = 0;

function setCurrentUser(user: User | null) {
  if (djExpiryTimer !== null) clearTimeout(djExpiryTimer);
  djExpiryTimer = null;
  djDeadline = 0;
  currentUser.value = user;
  const grant = user?.temporaryDj;
  if (!user || !grant) return;
  const remaining = Math.max(0, grant.expiresAt - (user.serverTime ?? Date.now()));
  djDeadline = performance.now() + remaining;
  djExpiryTimer = setTimeout(() => {
    const current = currentUser.value;
    if (current?.id === user.id) setCurrentUser({ ...current, temporaryDj: null });
  }, remaining);
}

function refreshWhenVisible() {
  if (currentUser.value && !document.hidden) void refreshMe().catch(() => {});
}

function ensurePollStarted() {
  if (pollTimer !== null) return;
  pollTimer = setInterval(() => {
    const interval = currentUser.value?.role === 'member' ? 15_000 : 60_000;
    if (performance.now() - lastRefreshAt >= interval) refreshWhenVisible();
  }, 5_000);
  document.addEventListener('visibilitychange', refreshWhenVisible);
  window.addEventListener('focus', refreshWhenVisible);
}

function stopPoll() {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  document.removeEventListener('visibilitychange', refreshWhenVisible);
  window.removeEventListener('focus', refreshWhenVisible);
}

async function refreshNeedsSetup(): Promise<void> {
  const res = await fetch("/api/session/needs-setup", { credentials: "same-origin" });
  if (res.ok) {
    const body = await res.json();
    needsSetup.value = Boolean(body.needsSetup);
    guestAllowed.value = Boolean(body.guestAllowed);
  }
}

async function refreshMe(): Promise<void> {
  const sequence = ++refreshSequence;
  lastRefreshAt = performance.now();
  const res = await fetch("/api/session/me", { credentials: "same-origin" });
  if (!res.ok && res.status !== 401 && res.status !== 403) return;
  const user = res.ok ? (await res.json()) as User : null;
  if (refreshSequence === sequence) setCurrentUser(user);
}

async function refresh(): Promise<void> {
  await refreshNeedsSetup();
  if (needsSetup.value) {
    setCurrentUser(null);
  } else {
    await refreshMe();
  }
  ready.value = true;
  ensurePollStarted();
}

async function login(username: string, password: string): Promise<void> {
  const res = await fetch("/api/session/login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `login failed (${res.status})`);
  }
  setCurrentUser((await res.json()) as User);
  // Login response omits capabilities/bots; fetch the authoritative ones from /me.
  await refreshMe();
}

async function continueAsGuest(): Promise<void> {
  const res = await fetch("/api/session/guest", { method: "POST", credentials: "same-origin" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `guest entry failed (${res.status})`);
  }
  setCurrentUser((await res.json()) as User);
  await refreshMe(); // authoritative role + guest flags + bots
}

async function setup(username: string, password: string): Promise<void> {
  const res = await fetch("/api/session/setup", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `setup failed (${res.status})`);
  }
  setCurrentUser((await res.json()) as User);
  needsSetup.value = false;
  // Setup response omits capabilities/bots; fetch the authoritative ones from /me.
  await refreshMe();
}

async function logout(): Promise<void> {
  stopPoll();
  await fetch("/api/session/logout", { method: "POST", credentials: "same-origin" });
  refreshSequence++;
  setCurrentUser(null);
}

async function saveAccentColor(accentColor: string): Promise<void> {
  const userId = currentUser.value?.id;
  const res = await fetch('/api/session/preferences', {
    method: 'PUT', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accentColor }),
  });
  if (!res.ok) throw new Error('主题色保存失败，请稍后重试。');
  const saved = await res.json();
  if (currentUser.value?.id === userId && currentUser.value) {
    currentUser.value = { ...currentUser.value, accentColor: saved.accentColor };
  }
}

function can(cap: string): boolean {
  const u = currentUser.value;
  return !!u && (u.role === "admin" || (u.capabilities ?? []).includes(cap));
}

function guestCan(flag: string): boolean {
  const u = currentUser.value;
  return !!u && u.role === "guest" && !!u.guest && u.guest[flag] === true;
}

function canControlBot(botId: string): boolean {
  const u = currentUser.value;
  if (!u) return false;
  if (u.role === "admin" || u.bots === "all") return true;
  return Array.isArray(u.bots) && u.bots.includes(botId);
}

function hasTemporaryDjFor(botId: string | null): boolean {
  const user = currentUser.value;
  return botId !== null && user?.role === 'member' && user.temporaryDj?.botId === botId
    && performance.now() < djDeadline && canControlBot(botId);
}

function canUsePlayback(capability: 'player.control' | 'player.queue', botId: string | null): boolean {
  return botId !== null && canControlBot(botId) && (can(capability) || hasTemporaryDjFor(botId));
}

export function useSession() {
  return {
    currentUser: readonly(currentUser),
    needsSetup: readonly(needsSetup),
    guestAllowed: readonly(guestAllowed),
    isAuthenticated: computed(() => currentUser.value !== null),
    isAdmin: computed(() => currentUser.value?.role === 'admin'),
    isGuest: computed(() => currentUser.value?.role === 'guest'),
    ready: readonly(ready),
    refresh,
    refreshPermissions: refreshMe,
    login,
    logout,
    setup,
    continueAsGuest,
    saveAccentColor,
    can,
    guestCan,
    canControlBot,
    canUsePlayback,
    hasTemporaryDjFor,
  };
}
