import type { LivePreferences } from './live-preferences';
import { Button } from './button';

/** One loading and one failure state for every model list, with one retry button. */
export function CatalogStatus({
  preferences,
  unavailable,
  empty,
}: {
  preferences: LivePreferences;
  /** This picker's own list could not be read. */
  unavailable: boolean;
  /** The list loaded but offers nothing to choose. Shown as this text. */
  empty?: string | undefined;
}) {
  if (preferences.catalog === 'loading')
    return (
      <p role="status" className="text-sm text-muted">
        Loading models…
      </p>
    );
  if (unavailable)
    return (
      <div className="space-y-2">
        <p role="status" className="text-sm text-muted">
          Couldn’t load the model list. Your current choice stays in effect.
        </p>
        <Button onClick={() => void preferences.refreshCatalog()}>Try again</Button>
      </div>
    );
  return empty ? (
    <p role="status" className="text-sm text-muted">
      {empty}
    </p>
  ) : null;
}
