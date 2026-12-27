import { useState } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import type { Ports } from './hooks';

/**
 * The step on screen: the user's tap at once, then what the server holds for every device.
 */
export function useStep(
  api: Ports['api'],
  shown: Artifact | undefined,
  keep: (answer: Artifact) => void,
  failed: () => void,
) {
  const [tapped, setTapped] = useState<{ id: string; step: number }>();
  const held = shown?.data.place?.step;
  if (tapped && (tapped.id !== shown?.id || tapped.step === held)) setTapped(undefined);
  return {
    step: tapped && tapped.id === shown?.id ? tapped.step : (held ?? 1),
    go: (id: string, step: number) => {
      setTapped({ id, step });
      api.artifact(id, { action: 'open', step }).then(keep, () => {
        setTapped(undefined);
        failed();
      });
    },
  };
}
