import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { fitVisualViewport } from '../platform/visual-viewport';
import { ActiveCall, useActiveCall } from './active-call';
import { CallDock, finishCall } from './call-dock';
import { ConversationDetails } from './conversation-usage';
import { CostWarningNotice, costWarningNotice, useCostWarnings } from './cost-warnings';
import { dockState } from './dock-state';
import type { HomeAuth } from './home';
import type { Ports } from './hooks';
import type { Workspace } from './workspace';

type Reading = ReturnType<typeof useActiveCall>;

function titledCall(reading: Reading, ws: Workspace): Reading {
  const title = reading.call && ws.titleOf(reading.call.conversationId);
  return reading.call && title
    ? {
        ...reading,
        call: { ...reading.call, title: title.title, titleSource: title.titleSource! },
      }
    : reading;
}

/** The time and cost of the conversation the call belongs to, opened from the dock. */
function usageDetails(ports: Ports, ws: Workspace, authorized: boolean, id: string | undefined) {
  if (!authorized || !id) return undefined;
  return (trigger: ReactNode) => (
    <ConversationDetails
      key={`usage:${id}`}
      ports={ports}
      id={id}
      calling
      revision={ws.callStatusRevision}
      trigger={trigger}
    />
  );
}

export function useCallDock({
  ports,
  ws,
  auth,
  inSettings,
  costSettingsOpen,
  openCostSettings,
}: {
  ports: Ports;
  ws: Workspace;
  auth: HomeAuth;
  inSettings: boolean;
  costSettingsOpen: boolean;
  openCostSettings: (path: string) => void;
}) {
  const authorized = !ws.signInRequired && (auth === 'signed-in' || auth === 'none');
  const activeCall = titledCall(useActiveCall(ports, authorized, ws.callStatusRevision), ws);
  const costs = costWarningNotice(useCostWarnings(ports, authorized && !costSettingsOpen));
  const reported = activeCall.call;
  const fitted = ws.calling || !!reported;
  const workspace = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (fitted && workspace.current) return fitVisualViewport(workspace.current);
  }, [fitted]);
  const local = ws.calling && !!reported && reported.conversationId === ws.live;
  const open = (id: string) => {
    ws.open(id);
    if (inSettings) ports.env.route.home();
  };
  const model = dockState(
    {
      calling: ws.calling,
      live: ws.live,
      viewed: ws.viewed,
      muted: ws.muted,
      state: ws.state,
    },
    { call: reported, stale: activeCall.stale, ending: activeCall.ending },
  );
  const notice = <CostWarningNotice reading={costs} open={openCostSettings} />;
  return {
    /** Above the page content, and on the settings pages. */
    notice,
    /** Settings has no dock, so it keeps a slim line for the call. */
    settingsStatus: (
      <>
        <ActiveCall
          env={ports.env}
          status={activeCall}
          local={local}
          viewed={ws.viewed}
          hangUpLocal={
            local && reported
              ? {
                  finish: () => finishCall(reported, activeCall, ws, true),
                  ending: ws.state.phase === 'ending',
                }
              : undefined
          }
          open={open}
        />
        {notice}
      </>
    ),
    dock: model && (
      <CallDock
        model={model}
        status={activeCall}
        ws={ws}
        env={ports.env}
        details={usageDetails(ports, ws, authorized, model.conversationId)}
      />
    ),
    displayedCall: activeCall.stale ? null : reported,
    fitted,
    workspace,
    activeConversation: reported?.conversationId,
  };
}
