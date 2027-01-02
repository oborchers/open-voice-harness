import { useCallback, useEffect, useReducer, useState, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Event, FolderEvent } from '@ovh/core/contracts';
import { darkQuery } from '../platform/browser';
import { callResume } from '../platform/call-resume';
import type { Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import type { Call } from '../platform/call';
import type { CallDiagnostics } from '../platform/call-diagnostics';
import type { MobileCall } from '../platform/mobile-call';
import type { EventChannel, EventConsumer } from '../platform/events';
import { refresh } from '../platform/server-state';
import { sendSeen } from './seen-reports';
import { notePresented } from './canvas/use-presented';
import { useConnection } from './use-connection';

import { inCall, type CallState } from '../state/call';
import { fields } from '../state/json';
import { emptySession, sessionReducer } from '../state/session';

/** Everything with a browser effect, injected so the interface runs on fakes. */
export interface Ports {
  api: Api;
  device?: { mobile: MobileCall; diagnostics: CallDiagnostics };
  env: BrowserEnv;
  createCall: (changed: (state: CallState) => void) => Call;
  warmVoiceDetector?(): void | (() => void);
  subscribe: (consumer: EventConsumer) => EventChannel;
}

export function useCall(ports: Ports) {
  const [state, setState] = useState<CallState>({ phase: 'idle', status: '' });
  const [call] = useState(() => ports.createCall(setState));
  useEffect(() => {
    const unwatch = call.watch?.();
    // A reload keeps the call recoverable. Closing the tab ends it after the server's short window.
    const unlisten = ports.env.onPageHide(() => (call.leave ?? call.finish)());
    const token = callResume.read();
    if (token) call.restore?.(token);
    return () => {
      unwatch?.();
      unlisten();
    };
  }, [call, ports]);
  const calling = inCall(state.phase);
  useEffect(() => {
    if (calling) return ports.env.preventCallOverscroll();
  }, [calling, ports]);
  return { state, call };
}

const signInNotice = 'Sign in again to receive updates.';
const reloadNotice = 'Updates could not be recovered. Fully reload this page to continue.';
const callStatusEvents = new Set([
  'call.started',
  'call.client',
  'session.voice',
  'live.ready',
  'provider.close_requested',
  'config.changed',
]);

/** Read again everything the browser shows from the server's stored state, and report again. */
function readAgain(client: QueryClient) {
  sendSeen(client);
  refresh(client, 'inbox');
  refresh(client, 'conversations');
  refresh(client, 'settings');
  refresh(client, 'texts');
  refresh(client, 'decisions');
  refresh(client, 'documents');
  refresh(client, 'canvas-places');
}

/** A text appeared or changed. Another conversation's text shows only as an inbox change. */
function textsChanged({ type, data }: Event) {
  if (type === 'inbox.changed' || type === 'artifact.deleted') return true;
  return type === 'record.changed' && String(fields(data)['id']).startsWith('art_');
}

/** Of the folder itself only the questions and sheets are shown. */
function folderChanged(client: QueryClient, event: FolderEvent) {
  const { type } = event;
  if (type === 'canvas.present') notePresented(client, event);
  if (type === 'decision.changed') refresh(client, 'decisions');
  // An answered question leaves the workbench without a command.
  if (type === 'canvas.changed' || type === 'decision.changed') refresh(client, 'canvas-places');
  // A text on the canvas may belong to a conversation whose events this screen does not get.
  if (type === 'canvas.changed') refresh(client, 'texts');
  // A sheet shows the state of the decisions that it names.
  if (type === 'decision.changed' || type === 'document.changed') refresh(client, 'documents');
}

/** `generation` restarts the stream after the selected conversation changed. */
export function useSession(ports: Ports, generation: number, switched: () => void) {
  const [session, dispatch] = useReducer(sessionReducer, emptySession);
  const [notice, setNotice] = useState<string>();
  const [callRevision, setCallRevision] = useState(0);
  const client = useQueryClient();
  const { env } = ports;
  const { lost, retry, report, channel } = useConnection(env);
  useEffect(
    () =>
      env.watchPage(() => {
        if (env.pageVisible()) readAgain(client);
      }),
    [env, client],
  );
  useEffect(() => {
    let active = true;
    let sessionId: string | undefined;
    const disconnect = ports.subscribe({
      connection: report,
      snapshot: (snapshot, recovered = false) => {
        if (!active) return;
        sessionId = snapshot.session.id;
        dispatch({ type: 'snapshot', snapshot, recovered });
        // A new stream starts at the server's current event, so changes made while no
        // stream was open are never replayed.
        readAgain(client);
        setNotice((previous) => (previous === signInNotice ? undefined : previous));
      },
      reconnected: () => active && readAgain(client),
      event: (event) => {
        if (!active) return;
        if (!('sessionId' in event)) return folderChanged(client, event);
        if (textsChanged(event)) refresh(client, 'texts');
        if (event.type === 'inbox.changed') return refresh(client, 'inbox');
        const callChanged = callStatusEvents.has(event.type) || event.type.startsWith('idle.');
        if (callChanged) setCallRevision(event.seq);
        // Saved settings, config.changed among them, and a call change what settings pages show.
        if (callChanged || event.type === 'approvals.mode_changed') refresh(client, 'settings');
        if (event.type === 'conversation.title' || event.type === 'conversations.changed')
          return refresh(client, 'conversations');
        if (event.type !== 'conversation.selected') dispatch({ type: 'event', event });
        else if (event.sessionId !== sessionId) {
          active = false;
          dispatch({ type: 'selection' });
          switched();
        }
      },
      signIn: () => {
        // Nothing read with the old sign-in stays.
        client.clear();
        setNotice(signInNotice);
      },
      reload: () => setNotice(reloadNotice),
    });
    channel.current = disconnect;
    const unlisten = ports.env.onPageHide(disconnect);
    return () => {
      active = false;
      unlisten();
      disconnect();
    };
  }, [ports, client, generation, switched, report, channel]);
  // An expired sign-in and an outdated page have their own message, which goes first.
  const connection = { lost: notice ? undefined : lost, retry };
  return { session, notice, callRevision, signInRequired: notice === signInNotice, connection };
}

export function useAuth({ api }: Ports) {
  const [auth, setAuth] = useState<'none' | 'signed-in' | 'signed-out'>();
  useEffect(() => {
    let current = true;
    api.auth().then(
      (value) => current && setAuth(value),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [api]);
  return auth;
}

export function useMedia({ env }: Ports, query: string): boolean {
  const subscribe = useCallback((changed: () => void) => env.watch(query, changed), [env, query]);
  return useSyncExternalStore(subscribe, () => env.matches(query));
}

export function usePreference({ env }: Pick<Ports, 'env'>, key: string, fallback: boolean) {
  const [value, setValue] = useState(() => {
    const stored = env.stored(key);
    return stored === undefined ? fallback : stored === 'true';
  });
  const set = useCallback(
    (next: boolean) => {
      env.store(key, String(next));
      setValue(next);
    },
    [env, key],
  );
  return [value, set] as const;
}

export function useTheme(ports: Ports) {
  const system = useMedia(ports, darkQuery);
  const [chosen, setChosen] = useState(() => ports.env.stored('ovh.theme'));
  const dark = chosen ? chosen === 'dark' : system;
  useEffect(() => ports.env.theme(dark), [ports, dark]);
  const toggle = () => {
    const next = dark ? 'light' : 'dark';
    ports.env.store('ovh.theme', next);
    setChosen(next);
  };
  /** The choice in Settings: light, dark, or whatever the device uses. */
  const choice: 'system' | 'light' | 'dark' =
    chosen === 'dark' || chosen === 'light' ? chosen : 'system';
  const choose = (next: 'system' | 'light' | 'dark') => {
    ports.env.store('ovh.theme', next === 'system' ? '' : next);
    setChosen(next === 'system' ? undefined : next);
  };
  return { dark, toggle, choice, choose };
}
