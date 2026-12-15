import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../../platform/api';
import { Button } from '../button';

export function useLoaded<T>(load: () => Promise<T>, enabled = true, refreshKey = '') {
  const loader = useRef(load);
  const revision = useRef(0);
  const [data, setData] = useState<{ value: T }>();
  const [failed, setFailed] = useState<{ status: number | undefined }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const request = revision.current;
    setFailed(undefined);
    void loader.current().then(
      (value) => current && request === revision.current && setData({ value }),
      (error: unknown) =>
        current &&
        request === revision.current &&
        setFailed({ status: error instanceof ApiError ? error.status : undefined }),
    );
    return () => {
      current = false;
    };
  }, [attempt, enabled, refreshKey]);
  const reload = () => setAttempt((previous) => previous + 1);
  const replace = useCallback((value: T) => {
    revision.current++;
    setFailed(undefined);
    setData({ value });
  }, []);
  return { data, failed, reload, replace };
}

type LoadProps<T> = {
  signIn: string;
  children: (value: T, reload: () => void) => ReactNode;
};

/** Loads what one page needs, so a failed request never blocks the other pages. */
export function Loaded<T>({ load, ...props }: LoadProps<T> & { load: () => Promise<T> }) {
  const state = useLoaded(load);
  return <LoadResult {...props} state={state} />;
}

export function LoadResult<T>({
  state: { data, failed, reload },
  children,
  signIn,
}: LoadProps<T> & { state: ReturnType<typeof useLoaded<T>> }) {
  if (failed?.status === 401)
    return (
      <a href={signIn} className="inline-flex min-h-11 items-center text-sm text-accent underline">
        Sign in to view these settings
      </a>
    );
  if (failed)
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-bad">
          {failed.status === 403
            ? 'This browser may not view these settings.'
            : 'Settings could not be loaded.'}
        </p>
        <Button onClick={reload}>Try again</Button>
      </div>
    );
  if (!data)
    return (
      <p role="status" className="text-sm text-muted">
        Loading settings…
      </p>
    );
  return children(data.value, reload);
}
