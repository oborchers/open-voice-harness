import type {
  Event,
  Request,
  Snapshot,
  Task,
  TranscriptEntry,
  TypedMessage,
} from '@ovh/core/contracts';
import { fields } from './json';

/** The public conversation ID is the documented mapping of the session ID. */
export function conversationOf(sessionId: string): string {
  return sessionId.replace(/^ses_/, 'conv_');
}

export interface SessionState {
  /** Counts stream (re)connections; history read before one of them may have gaps. */
  snapshots: number;
  sessionId?: string;
  conversationId?: string;
  folder?: string;
  approvalMode?: 'ask' | 'auto';
  tasks: Record<string, Task>;
  requests: Record<string, Request>;
  /** Entries observed on the event stream, keyed by their stable sequence. */
  entries: Record<number, TranscriptEntry>;
  /** Processing state of typed messages, from the event stream. */
  typed: Record<string, TypedMessage>;
}
export type SessionAction =
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'event'; event: Event }
  | { type: 'mode'; mode: 'ask' | 'auto' };

export const emptySession: SessionState = {
  snapshots: 0,
  tasks: {},
  requests: {},
  entries: {},
  typed: {},
};

const byId = <T extends { id: string }>(values: T[]) =>
  Object.fromEntries(values.map((value) => [value.id, value]));

function applySnapshot(state: SessionState, snapshot: Snapshot): SessionState {
  const { id, folder } = snapshot.session;
  return {
    ...state,
    snapshots: state.snapshots + 1,
    sessionId: id,
    conversationId: conversationOf(id),
    folder,
    tasks: byId(snapshot.tasks),
    requests: byId(snapshot.requests),
    entries: state.sessionId === id ? state.entries : {},
  };
}
function applyRecord(state: SessionState, data: unknown): SessionState {
  const record = fields(data);
  const id = record['id'];
  if (typeof id !== 'string') return state;
  if (id.startsWith('task_')) return { ...state, tasks: { ...state.tasks, [id]: data as Task } };
  if (id.startsWith('req_'))
    return { ...state, requests: { ...state.requests, [id]: data as Request } };
  return state;
}
function applyEvent(state: SessionState, event: Event): SessionState {
  if (event.type === 'record.changed') return applyRecord(state, event.data);
  if (event.type === 'approvals.mode_changed')
    return { ...state, approvalMode: fields(event.data)['mode'] === 'auto' ? 'auto' : 'ask' };
  if (event.type === 'conversation.message') {
    const message = event.data as unknown as TypedMessage;
    return { ...state, typed: { ...state.typed, [message.id]: message } };
  }
  if (event.type !== 'conversation.transcript') return state;
  const entry = event.data as unknown as TranscriptEntry;
  return { ...state, entries: { ...state.entries, [entry.sequence]: entry } };
}
export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  if (action.type === 'mode') return { ...state, approvalMode: action.mode };
  return action.type === 'snapshot'
    ? applySnapshot(state, action.snapshot)
    : applyEvent(state, action.event);
}
