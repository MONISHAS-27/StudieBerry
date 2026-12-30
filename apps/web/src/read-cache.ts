export interface ReadState<T> {
  data?: T;
  error?: string;
  errorStatus?: number;
  receivedAt?: number;
}

interface Entry {
  state: ReadState<unknown>;
  expiresAt: number;
  pending?: AbortController;
}

const empty: ReadState<never> = {};
const entries = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
const lifetime = 30_000;

export function readCacheKey(path: string, scope: string) {
  return `${path}\n${scope}`;
}

export function cachedState<T>(key: string | null): ReadState<T> {
  return (key ? entries.get(key)?.state as ReadState<T> | undefined : undefined) ?? empty;
}

export function subscribeToRead(key: string | null, listener: () => void) {
  if (!key) return () => {};
  const subscribers = listeners.get(key) ?? new Set();
  listeners.set(key, subscribers);
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
    if (!subscribers.size) listeners.delete(key);
  };
}

function notify(key: string) {
  for (const listener of listeners.get(key) ?? []) listener();
}

export function updateCachedRead<T>(key: string, data: T) {
  entries.get(key)?.pending?.abort();
  const receivedAt = Date.now();
  entries.set(key, { state: { data, receivedAt }, expiresAt: receivedAt + lifetime });
  notify(key);
}

export function invalidateCachedRead(key: string) {
  entries.get(key)?.pending?.abort();
  if (listeners.has(key)) entries.set(key, { state: {}, expiresAt: 0 });
  else entries.delete(key);
  notify(key);
}

export function invalidateStudyReads(matches: (path: string) => boolean = () => true) {
  for (const key of entries.keys()) {
    if (matches(key.slice(0, key.indexOf('\n')))) invalidateCachedRead(key);
  }
}

export function loadCachedRead<T>(key: string, load: (signal: AbortSignal) => Promise<T>) {
  const now = Date.now();
  for (const [otherKey, entry] of entries) {
    if (otherKey !== key && !entry.pending && entry.expiresAt <= now && !listeners.has(otherKey)) entries.delete(otherKey);
  }
  const previous = entries.get(key);
  if (previous?.pending || (previous && previous.expiresAt > now)) return;
  const controller = new AbortController();
  let timedOut = false;
  const timeout = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 15_000);
  const entry: Entry = { state: previous?.state ?? empty, expiresAt: 0, pending: controller };
  entries.set(key, entry);
  void load(controller.signal).then(
    (data) => { if (entries.get(key) === entry) updateCachedRead(key, data); },
    (error: Error & { status?: number }) => {
      if (entries.get(key) !== entry) return;
      entry.pending = undefined;
      entry.state = { error: timedOut ? 'This request took too long.' : error.message, errorStatus: error.status };
      notify(key);
    },
  ).finally(() => window.clearTimeout(timeout));
}
