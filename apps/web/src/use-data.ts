import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, ApiError } from './api';
import { cachedState, invalidateCachedRead, loadCachedRead, readCacheKey, subscribeToRead, updateCachedRead, type ReadState } from './read-cache';

export interface DataRead<T> extends ReadState<T> {
  retry: () => void;
  update: (data: T) => void;
}

export function useData<T>(path: string | null, timeoutMs?: number, accountId?: string): DataRead<T> {
  const key = path && readCacheKey(path, accountId ?? '');
  const [state, setState] = useState<ReadState<T> & { key: string | null }>({ key });
  const [version, setVersion] = useState(0);
  const revision = useRef(0);
  const update = useCallback((data: T) => {
    revision.current++;
    setState({ key, data, receivedAt: Date.now() });
  }, [key]);
  const retry = useCallback(() => {
    revision.current++;
    setState({ key });
    setVersion((value) => value + 1);
  }, [key]);
  useEffect(() => {
    if (!path) {
      setState({ key });
      return;
    }
    let active = true;
    const requestRevision = revision.current;
    const controller = timeoutMs === undefined ? undefined : new AbortController();
    const timeout = controller && window.setTimeout(() => controller.abort(), timeoutMs);
    api<T>(path, { signal: controller?.signal, accountId }).then(
      (data) => { if (active && revision.current === requestRevision) setState({ key, data, receivedAt: Date.now() }); },
      (error: Error) => {
        if (active && revision.current === requestRevision) setState(controller?.signal.aborted ? { key, error: 'This request took too long.' }
          : { key, error: error.message, errorStatus: error instanceof ApiError ? error.status : undefined });
      },
    ).finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller?.abort();
    };
  }, [path, key, accountId, timeoutMs, version]);
  return { ...(state.key === key ? state : {}), retry, update };
}

export function preloadStudyRead(path: string, scope: string) {
  loadCachedRead(readCacheKey(path, scope), (signal) => api(path, { signal }));
}

export function useStudyRead<T>(path: string | null, scope: string, accountId?: string): DataRead<T> {
  const key = path && readCacheKey(path, scope);
  const subscribe = useCallback((listener: () => void) => subscribeToRead(key, listener), [key]);
  const snapshot = useSyncExternalStore(subscribe, () => cachedState<T>(key));
  useEffect(() => {
    if (key && path && !snapshot.error) {
      loadCachedRead(key, (signal) => api<T>(path, { signal, accountId }));
    }
  }, [key, path, accountId, snapshot]);
  const retry = useCallback(() => { if (key) invalidateCachedRead(key); }, [key]);
  const update = useCallback((data: T) => { if (key) updateCachedRead(key, data); }, [key]);
  return { ...snapshot, retry, update };
}
