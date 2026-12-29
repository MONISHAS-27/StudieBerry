import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';

export function useData<T>(path: string | null, timeoutMs?: number) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: string; errorStatus?: number }>({ path });
  const [version, setVersion] = useState(0);
  const update = useCallback((data: T) => setState({ path, data }), [path]);
  useEffect(() => {
    if (!path) return;
    let active = true;
    const controller = timeoutMs === undefined ? undefined : new AbortController();
    const timeout = controller && window.setTimeout(() => controller.abort(), timeoutMs);
    api<T>(path, { signal: controller?.signal }).then(
      (data) => { if (active) setState({ path, data }); },
      (error: Error) => {
        if (active) setState(controller?.signal.aborted ? { path, error: 'This request took too long.' }
          : { path, error: error.message, errorStatus: error instanceof ApiError ? error.status : undefined });
      },
    ).finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller?.abort();
    };
  }, [path, timeoutMs, version]);
  return {
    ...(state.path === path ? state : { path }),
    retry: () => { setState({ path }); setVersion((value) => value + 1); },
    update,
  };
}
