import type { ReactNode } from 'react';
import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { Button } from '../button';

export type Read<T> = { data: T | undefined; error: unknown; refetch: () => unknown };

type LoadProps<T> = {
  signIn: string;
  children: (value: T, reload: () => void) => ReactNode;
};

/** Loads what one page needs, so a failed request never blocks the other pages. */
export function Loaded<T, K extends readonly unknown[]>({
  query,
  ...props
}: LoadProps<T> & { query: UseQueryOptions<T, Error, T, K> }) {
  return <LoadResult {...props} state={useQuery(query)} />;
}

export function LoadResult<T>({
  state: { data, error, refetch },
  children,
  signIn,
}: LoadProps<T> & { state: Read<T> }) {
  const status = (error as { status?: number } | null | undefined)?.status;
  const reload = () => void refetch();
  if (status === 401)
    return (
      <a href={signIn} className="inline-flex min-h-11 items-center text-sm text-accent underline">
        Sign in to view these settings
      </a>
    );
  // A failed read keeps what is shown, so an unsaved draft is not lost with it.
  if (status === 403 || (error && data === undefined))
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-bad">
          {status === 403
            ? 'This browser may not view these settings.'
            : 'Settings could not be loaded.'}
        </p>
        <Button onClick={reload}>Try again</Button>
      </div>
    );
  if (data === undefined)
    return (
      <p role="status" className="text-sm text-muted">
        Loading settings…
      </p>
    );
  return children(data, reload);
}
