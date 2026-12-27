import { useMemo } from 'react';
import type { ReactNode } from 'react';
import { ArtifactOpener } from './artifact-card';
import { ArtifactView } from './artifact-view';
import type { Ports } from './hooks';
import { useLayer } from './layers';
import { useTextRead } from './use-text-read';
import type { Workspace } from './workspace';
import type { Panels } from './workspace-panels';

/**
 * The conversation with the text shown over it on a phone. Only the history is covered, so
 * the call keys and the input field below stay in reach. On a desktop the text is a side area.
 */
export function ArtifactLayer({
  ports,
  ws,
  panels,
  hidden,
  children,
}: {
  ports: Ports;
  ws: Workspace;
  panels: Panels;
  hidden: boolean;
  children: ReactNode;
}) {
  const { artifact: control } = ws;
  const shown = panels.sheet ? control.open : undefined;
  const close = () => shown && control.close(shown.id);
  const uncovered = !hidden && !panels.drawer && !panels.area;
  // Whatever lies over the conversation takes Back first.
  useLayer(close, !!shown && uncovered);
  // On a desktop the side area beside the conversation shows the same text. A file counts
  // as read only once its content was on screen, never for its sheet alone.
  const readable = control.open?.data.file && control.rendered !== control.open.id;
  // Neither does a text that came up at one passage.
  const read = readable || control.passage ? undefined : control.open;
  useTextRead(ports, read, panels.sheet ? uncovered : panels.textInFront && !hidden);
  const files = useMemo(
    () => new Map(ws.texts.list?.flatMap(({ id, file }) => (file ? [[file.id, id]] : []))),
    [ws.texts.list],
  );
  const topics = useMemo(
    () => new Map(ws.texts.list?.flatMap(({ id, topic }) => (topic ? [[id, topic]] : []))),
    [ws.texts.list],
  );
  return (
    <ArtifactOpener
      value={{
        files,
        topics,
        open: (id) => {
          panels.showText();
          control.show(id);
        },
      }}
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col" inert={!!shown}>
          {children}
        </div>
        {control.failed === 'open' && !control.open && (
          <p role="alert" className="px-4 py-1 text-center text-sm text-warn">
            Couldn’t open the text. Try again.
          </p>
        )}
        {/* Above what the history floats over itself, such as its button to the newest entry. */}
        {shown && (
          <div className="absolute inset-0 z-20 flex flex-col bg-bg px-2 pb-2">
            <ArtifactView ports={ports} artifact={shown} control={control} texts={ws.texts} sheet />
          </div>
        )}
      </div>
    </ArtifactOpener>
  );
}
