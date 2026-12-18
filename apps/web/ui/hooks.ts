import { useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { darkQuery } from '../platform/browser';
import { callResume } from '../platform/call-resume';
import { ApiError, type Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import type { Call } from '../platform/call';
import type { CallDiagnostics } from '../platform/call-diagnostics';
import type { MobileCall } from '../platform/mobile-call';
import type { connectEvents, EventConsumer } from '../platform/events';

import { inCall, type CallState } from '../state/call';
import { emptySession, sessionReducer } from '../state/session';
import type {
  Conversation,
  ConversationPage,
  JsonValue,
  TranscriptEntry,
} from '@ovh/core/contracts';

/** Everything with a browser effect, injected so the interface runs on fakes. */
export interface Ports {
  api: Api;
  device?: { mobile: MobileCall; diagnostics: CallDiagnostics };
  env: BrowserEnv;
  createCall: (changed: (state: CallState) => void) => Call;
  warmVoiceDetector?(): void | (() => void);
  subscribe: (consumer: EventConsumer) => ReturnType<typeof connectEvents>;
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
  'live.transportRenewed',
  'provider.close_requested',
  'config.changed',
]);

/** `generation` restarts the stream after the selected conversation changed. */
export function useSession(
  ports: Ports,
  generation: number,
  switched: () => void,
  titled: (conversation: Conversation) => void,
) {
  const [session, dispatch] = useReducer(sessionReducer, emptySession);
  const [notice, setNotice] = useState<string>();
  const [callRevision, setCallRevision] = useState(0);
  const [inboxRevision, setInboxRevision] = useState(0);
  const inboxVersion = useRef<number | undefined>(undefined);
  useEffect(() => {
    let active = true;
    let sessionId: string | undefined;
    const disconnect = ports.subscribe({
      snapshot: (snapshot, recovered = false) => {
        if (!active) return;
        sessionId = snapshot.session.id;
        dispatch({ type: 'snapshot', snapshot, recovered });
        // A new stream starts at the server's current event, so changes made while no
        // stream was open are never replayed. Read the inbox again when its version moved.
        const previous = inboxVersion.current;
        inboxVersion.current = snapshot.inboxVersion;
        if (recovered || (previous !== undefined && previous !== snapshot.inboxVersion))
          setInboxRevision((value) => value + 1);
        setNotice((previous) => (previous === signInNotice ? undefined : previous));
        // Read on every connection; changes arrive as events afterwards.
        ports.api.approvalMode().then(
          (mode) => active && dispatch({ type: 'mode', mode }),
          () => {},
        );
      },
      reconnected: () => active && setInboxRevision((value) => value + 1),
      event: (event) => {
        if (!active) return;
        if (event.type === 'inbox.changed') {
          inboxVersion.current = event.seq;
          setInboxRevision((value) => value + 1);
          return;
        }
        if (callStatusEvents.has(event.type) || event.type.startsWith('idle.'))
          setCallRevision(event.seq);
        if (event.type === 'conversation.title') {
          const conversation = titledConversation(event.data);
          if (conversation) titled(conversation);
          return;
        }
        if (event.type !== 'conversation.selected') dispatch({ type: 'event', event });
        else if (event.sessionId !== sessionId) {
          active = false;
          dispatch({ type: 'selection' });
          switched();
        }
      },
      signIn: () => setNotice(signInNotice),
      reload: () => setNotice(reloadNotice),
    });
    const unlisten = ports.env.onPageHide(disconnect);
    return () => {
      active = false;
      unlisten();
      disconnect();
    };
  }, [ports, generation, switched, titled]);
  return { session, notice, callRevision, inboxRevision, signInRequired: notice === signInNotice };
}

function titledConversation(value: JsonValue): Conversation | undefined {
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value['id'] === 'string' &&
    typeof value['title'] === 'string' &&
    (value['titleSource'] === 'manual' || value['titleSource'] === 'model')
  )
    return value as unknown as Conversation;
}

export function useConversations(
  { api }: Pick<Ports, 'api'>,
  revision: string,
  folderId?: number,
  archived = false,
) {
  const [page, setPage] = useState<ConversationPage>();
  const [failed, setFailed] = useState(false);
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    let current = true;
    api.conversations(undefined, folderId, archived).then(
      (next) => {
        if (!current) return;
        setPage(next);
        setFailed(false);
      },
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [api, revision, folderId, archived, reloads]);
  const loadMore = useCallback(() => {
    if (page?.nextCursor === undefined) return;
    api.conversations(page.nextCursor, folderId, archived).then(
      (next) =>
        // A list reloaded in the meantime wins over this older page.
        setPage((current) =>
          current === page
            ? {
                ...next,
                conversations: [
                  ...new Map(
                    [...page.conversations, ...next.conversations].map((entry) => [
                      entry.id,
                      entry,
                    ]),
                  ).values(),
                ],
              }
            : current,
        ),
      () => setFailed(true),
    );
  }, [api, page, folderId, archived]);
  const updateFolder = (updated: Conversation) => {
    setPage(
      (current) =>
        current && {
          ...current,
          conversations: current.conversations.map((entry) => {
            if (entry.id !== updated.id) return entry;
            const next = { ...entry };
            if (updated.conversationFolder) next.conversationFolder = updated.conversationFolder;
            else delete next.conversationFolder;
            return next;
          }),
        },
    );
  };
  return {
    page,
    failed,
    loadMore,
    updateFolder,
    revision,
    reload: () => setReloads((count) => count + 1),
  };
}

export type HistoryTarget = { sequence?: number; from: 'search' | 'inbox' };

export interface History {
  id: string;
  conversation?: Conversation;
  entries: TranscriptEntry[];
  failed: boolean;
  missing?: boolean;
  /** The session ended, so nothing can be said about this conversation yet. */
  unauthorized?: boolean;
  target: HistoryTarget | undefined;
}
export function useHistory(
  { api }: Ports,
  id: string | undefined,
  revision: string,
  target: HistoryTarget | undefined,
  /** Counts stream snapshots. A failed read is tried again at the next one. */
  retry = 0,
) {
  const [history, setHistory] = useState<History>();
  const latest = useRef(history);
  latest.current = history;
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (latest.current?.failed) setAttempt((count) => count + 1);
  }, [retry]);
  useEffect(() => {
    if (!id) return;
    let current = true;
    api.view(id, { includeAttachmentStatus: true }).then(
      (view) => current && setHistory({ id, target, ...view, failed: false }),
      (error: unknown) => {
        if (!current) return;
        const status = error instanceof ApiError ? error.status : undefined;
        // Unknown and not allowed look alike, and neither keeps content that was shown before.
        const missing = status === 404 || status === 403;
        setHistory((shown) => ({
          ...(shown?.id === id && !missing ? shown : { entries: [] }),
          id,
          target,
          failed: true,
          missing,
          unauthorized: status === 401,
        }));
      },
    );
    return () => {
      current = false;
    };
  }, [api, id, revision, target, attempt]);
  return history && history.id === id && history.target === target ? history : undefined;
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

export function usePreference({ env }: Ports, key: string, fallback: boolean) {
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
