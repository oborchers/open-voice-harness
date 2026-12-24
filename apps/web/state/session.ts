import { activeVoiceTool } from '@ovh/core/contracts';
import type {
  ActiveVoiceTool,
  Artifact,
  Call,
  Event,
  Request,
  Snapshot,
  Task,
  TranscriptEntry,
  TypedMessage,
  TypedMessageDelta,
} from '@ovh/core/contracts';
import { fields } from './json';

export interface SessionState {
  /** Counts stream (re)connections; history read before one of them may have gaps. */
  snapshots: number;
  /** Counts snapshots whose transcript version differs from the last confirmed one. */
  historyReloads: number;
  /** Last confirmed transcript version of the selected conversation. */
  historyVersion?: number;
  sessionId?: string;
  conversationId?: string;
  folder?: string;
  /** The last deletion of a text in another conversation, which reports nothing else. */
  removedElsewhere?: { conversationId: string; artifactId: string; seq: number };
  /** The open text of the selected conversation. */
  artifact?: Artifact | undefined;
  tasks: Record<string, Task>;
  requests: Record<string, Request>;
  activeVoiceTools: Record<string, ActiveVoiceTool>;
  /** Entries observed on the event stream, keyed by their stable sequence. */
  entries: Record<number, TranscriptEntry>;
  /** Processing state of typed messages, from the event stream. */
  typed: Record<string, TypedMessage>;
}
export type SessionAction =
  | { type: 'snapshot'; snapshot: Snapshot; recovered?: boolean }
  | { type: 'selection' }
  | { type: 'event'; event: Event };

export const emptySession: SessionState = {
  snapshots: 0,
  historyReloads: 0,
  tasks: {},
  requests: {},
  activeVoiceTools: {},
  entries: {},
  typed: {},
};

const byId = <T extends { id: string }>(values: T[]) =>
  Object.fromEntries(values.map((value) => [value.id, value]));

const unfinished = (message: TypedMessage) => ['queued', 'running'].includes(message.state);

/** A message the stream showed as unfinished but the server no longer lists as active. */
function typedSettled(state: SessionState, snapshot: Snapshot): boolean {
  const active = new Set((snapshot.typed ?? []).map(({ id }) => id));
  return (
    state.sessionId === snapshot.session.id &&
    snapshot.typed !== undefined &&
    Object.values(state.typed).some((message) => unfinished(message) && !active.has(message.id))
  );
}

/** Messages the server no longer lists as active are read again from the history. */
function retainedTyped(state: SessionState, snapshot: Snapshot) {
  if (!snapshot.typed) return state.typed;
  const active = new Set<string>(snapshot.typed.map(({ id }) => id));
  return Object.fromEntries(
    Object.entries(state.typed).filter(([id, message]) => !unfinished(message) || active.has(id)),
  );
}

function applySnapshot(state: SessionState, snapshot: Snapshot, recovered = false): SessionState {
  const { id, folder, conversationId } = snapshot.session;
  // An expired position may have dropped the latest change, and a message that ended while no
  // stream was open has no transcript change to reveal it. Both read the history again.
  const reread =
    recovered ||
    state.sessionId !== id ||
    state.historyVersion !== snapshot.historyVersion ||
    typedSettled(state, snapshot);
  return {
    ...state,
    snapshots: state.snapshots + 1,
    historyReloads: reread ? state.historyReloads + 1 : state.historyReloads,
    historyVersion: snapshot.historyVersion,
    sessionId: id,
    conversationId,
    folder,
    artifact: snapshot.artifact,
    tasks: byId(snapshot.tasks),
    requests: byId(snapshot.requests),
    activeVoiceTools: byId(snapshot.activeVoiceTools ?? []),
    entries: state.sessionId === id ? state.entries : {},
    typed: {
      ...(state.sessionId === id ? retainedTyped(state, snapshot) : {}),
      ...byId(snapshot.typed ?? []),
    },
  };
}
/** Opening one text closes the other, so only the open one is kept. */
function applyArtifact(state: SessionState, artifact: Artifact): SessionState {
  if (artifact.state === 'open') return { ...state, artifact };
  return state.artifact?.id === artifact.id ? { ...state, artifact: undefined } : state;
}
function applyRecord(state: SessionState, data: unknown): SessionState {
  const record = fields(data);
  const id = record['id'];
  if (typeof id !== 'string') return state;
  if (id.startsWith('art_')) return applyArtifact(state, data as Artifact);
  if (id.startsWith('task_')) return { ...state, tasks: { ...state.tasks, [id]: data as Task } };
  if (id.startsWith('call_')) {
    const active = activeVoiceTool(data as Call);
    if (!active && !state.activeVoiceTools[id]) return state;
    const activeVoiceTools = { ...state.activeVoiceTools };
    if (active) activeVoiceTools[id] = active;
    else delete activeVoiceTools[id];
    return { ...state, activeVoiceTools };
  }
  if (id.startsWith('req_'))
    return { ...state, requests: { ...state.requests, [id]: data as Request } };
  return state;
}
/** A deleted text closes. Another conversation reports nothing else, so it is noted instead. */
function applyDeletion(state: SessionState, { sessionId, seq, data }: Event): SessionState {
  if (sessionId !== state.sessionId) {
    const conversationId = sessionId.replace(/^ses_/, 'conv_');
    const artifactId = String(fields(data)['id']);
    return { ...state, removedElsewhere: { conversationId, artifactId, seq } };
  }
  return state.artifact?.id === fields(data)['id'] ? { ...state, artifact: undefined } : state;
}
function applyEvent(state: SessionState, event: Event): SessionState {
  if (event.type === 'artifact.deleted') return applyDeletion(state, event);
  if (event.sessionId !== state.sessionId) return state;
  if (event.type === 'record.changed') return applyRecord(state, event.data);
  if (event.type === 'conversation.message') {
    const message = event.data as unknown as TypedMessage;
    return { ...state, typed: { ...state.typed, [message.id]: message } };
  }
  if (event.type === 'conversation.message_delta') {
    const { id, position, text } = event.data as unknown as TypedMessageDelta;
    const message = state.typed[id];
    if (message?.state !== 'running' || position > (message.response?.length ?? 0)) return state;
    return {
      ...state,
      typed: {
        ...state.typed,
        [id]: { ...message, response: (message.response ?? '').slice(0, position) + text },
      },
    };
  }
  if (event.type !== 'conversation.transcript') return state;
  const entry = event.data as unknown as TranscriptEntry;
  return {
    ...state,
    historyVersion: event.seq,
    entries: { ...state.entries, [entry.sequence]: entry },
  };
}
export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  if (action.type === 'selection')
    return {
      ...emptySession,
      snapshots: state.snapshots,
      historyReloads: state.historyReloads,
    };
  return action.type === 'snapshot'
    ? applySnapshot(state, action.snapshot, action.recovered)
    : applyEvent(state, action.event);
}
