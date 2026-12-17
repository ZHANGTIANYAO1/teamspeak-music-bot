import router from '../router/index.js';
import { useSession } from '../composables/useSession.js';
import axios from 'axios';

let installed = false;
const nativeFetch: typeof window.fetch = window.fetch.bind(window);

/**
 * Wraps fetch so every call:
 *   - sends cookies (`credentials: 'same-origin'`)
 *   - on 401 from /api/*: clear local session, redirect to /login
 *
 * Always uses the captured native fetch, never the (possibly wrapped) global.
 */
export function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const merged: RequestInit = {
    credentials: 'same-origin',
    ...init,
    headers: { ...(init.headers ?? {}) },
  };
  return nativeFetch(input, merged).then(async (res) => {
    if (res.status === 401 && shouldTriggerRefresh(input)) {
      const session = useSession();
      await session.refresh();
      const current = router.currentRoute.value;
      if (current.name !== 'login' && current.name !== 'first-run') {
        await router.replace({ name: 'login', query: { next: current.fullPath } });
      }
    }
    return res;
  });
}

function shouldTriggerRefresh(input: RequestInfo | URL): boolean {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  return url.startsWith('/api/') && !url.startsWith('/api/session/');
}

/**
 * Replaces window.fetch with apiFetch so existing call sites do not need to be touched.
 * Call once at app startup.
 */
export function installApiClient(): void {
  if (installed) return;
  installed = true;
  axios.interceptors.response.use(undefined, (error) => {
    const req = error.config;
    if (error.response?.status === 403 && req?.method !== 'get'
      && /^\/api\/(player|saved-queues)\//.test(req?.url ?? '')) {
      const session = useSession();
      if (session.currentUser.value?.temporaryDj) {
        void session.refreshPermissions().catch(() => {});
      }
    }
    return Promise.reject(error);
  });
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    return apiFetch(input, init ?? {});
  }) as typeof window.fetch;
  (window as unknown as { __originalFetch?: typeof fetch }).__originalFetch = nativeFetch;
}
