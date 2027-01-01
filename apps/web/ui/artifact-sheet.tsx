import { ShieldQuestion } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import { ArtifactView } from './artifact-view';
import type { Ports } from './hooks';
import type { Workspace } from './workspace';
import type { Panels } from './workspace-panels';

export interface Waiting {
  label: string;
  open: () => void;
}

/** A question or approval of the conversation in view, which a covering view hides. */
export function requestInView(ws: Workspace, panels: Panels): Waiting | undefined {
  const first = ws.board.loose[0] ?? ws.board.tasks.flatMap((task) => task.approvals)[0];
  if (!first) return undefined;
  return {
    label: `Waiting for ${first.kind === 'permission' ? 'approval' : 'an answer'}`,
    open: panels.showTasks,
  };
}

/** The text or file that covers a phone, over a conversation that can be read. */
export function coveringArtifact(ws: Workspace, panels: Panels, setup: boolean) {
  return panels.sheet && ws.viewed && !setup ? ws.artifact.open : undefined;
}

/**
 * The text or file over the whole phone screen: header, history and input line wait underneath.
 * What must not wait stays on it, the call and an open request.
 */
export function ArtifactSheet({
  ports,
  ws,
  panels,
  artifact,
  callBar,
  callRequest,
}: {
  ports: Ports;
  ws: Workspace;
  panels: Panels;
  /** Absent while nothing covers the conversation. */
  artifact: Artifact | undefined;
  callBar: ReactNode;
  /** A request of the call, where the call is in another conversation. */
  callRequest: Waiting | undefined;
}) {
  if (!artifact) return null;
  const waiting = requestInView(ws, panels) ?? callRequest;
  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-side pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]">
      <ArtifactView
        ports={ports}
        artifact={artifact}
        control={ws.artifact}
        texts={ws.texts}
        sheet
      />
      {/* Present from the start, so that a new request is announced. */}
      <div role="status" className="shrink-0">
        {waiting && (
          <button
            type="button"
            className="flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 border-t border-line text-sm font-medium text-warn"
            onClick={waiting.open}
          >
            <ShieldQuestion className="size-4" aria-hidden="true" />
            {waiting.label}
          </button>
        )}
      </div>
      {callBar}
    </div>
  );
}
