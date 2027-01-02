import type { ReactNode } from 'react';

/** How far the user looks from: the card, or its parts on the workbench. */
export type Distance = 'card' | 'bench';

/**
 * What the user looks at, inside the stage. Its one transform is the camera; the elements inside
 * are the same at every distance.
 */
export function World({ distance, children }: { distance: Distance; children: ReactNode }) {
  return (
    <div className="world flex flex-col" data-distance={distance}>
      {children}
    </div>
  );
}
