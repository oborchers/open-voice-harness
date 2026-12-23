import type { ReactNode } from 'react';
import { ArtifactOpener } from './artifact-card';
import { ArtifactView } from './artifact-view';
import type { Ports } from './hooks';
import { useLayer } from './layers';
import type { Workspace } from './workspace';
import type { Panels } from './workspace-panels';

/**
 * The conversation with the text shown over it on a phone. Only the history is covered, so
 * the call keys and the input field below stay in reach. On a desktop the text is a side area.
 */
export function ArtifactLayer({
  env,
  ws,
  panels,
  hidden,
  children,
}: {
  env: Ports['env'];
  ws: Workspace;
  panels: Panels;
  hidden: boolean;
  children: ReactNode;
}) {
  const { artifact: control } = ws;
  const shown = panels.narrow ? control.open : undefined;
  const close = () => shown && control.close(shown.id);
  // Whatever lies over the conversation takes Back first.
  useLayer(close, !!shown && !hidden && !panels.drawer && !panels.area);
  return (
    <ArtifactOpener
      value={(id) => {
        panels.showText();
        control.show(id);
      }}
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col" inert={!!shown}>
          {children}
        </div>
        {control.failed === 'open' && (
          <p role="alert" className="px-4 py-1 text-center text-sm text-warn">
            Couldn’t open the text. Try again.
          </p>
        )}
        {shown && (
          <div className="absolute inset-0 flex flex-col">
            <ArtifactView
              key={shown.id}
              env={env}
              artifact={shown}
              failed={control.failed === 'close'}
              close={close}
            />
          </div>
        )}
      </div>
    </ArtifactOpener>
  );
}
