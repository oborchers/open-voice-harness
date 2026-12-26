import { Button } from './button';

/** One loading and one failure state for every model list, with one retry button. */
export function CatalogStatus({
  loading,
  retry,
  unavailable,
  empty,
  reason,
}: {
  loading: boolean;
  retry: () => void;
  /** This picker's own list could not be read. */
  unavailable: boolean;
  /** The list loaded but offers nothing to choose. Shown as this text. */
  empty?: string | undefined;
  /** Why it failed and what to do, where OVH knows it. Replaces the general line. */
  reason?: string | undefined;
}) {
  if (loading)
    return (
      <p role="status" className="sr-only">
        Loading models…
      </p>
    );
  if (unavailable)
    return (
      <div className="space-y-2">
        <p role="status" className={reason ? 'text-sm text-warn' : 'text-sm text-muted'}>
          {reason ?? 'Couldn’t load the model list. Your current choice stays in effect.'}
        </p>
        <Button onClick={retry}>Try again</Button>
      </div>
    );
  return empty ? (
    <p role="status" className="text-sm text-muted">
      {empty}
    </p>
  ) : null;
}
