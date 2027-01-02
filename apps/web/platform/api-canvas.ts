import type {
  Artifact,
  CanvasCommand,
  CanvasResult,
  Decision,
  DecisionAnswer,
  DecisionList,
  DecisionShown,
  Document as Sheet,
  DocumentList,
  FileDownloadTicket,
} from '@ovh/core/contracts';
import { ApiError, failure } from './api-http';

/** What the server made of an answer that it received. A lost answer throws instead. */
type AnswerOutcome =
  { accepted: true; decision: Decision } | { accepted: false; reason: string; decision?: Decision };

/** Done and closed decisions leave the list, so they are never asked for. */
const listed = ['open', 'clarifying', 'submitted', 'answered', 'failed']
  .map((state) => `state=${state}`)
  .join('&');

export interface CanvasApi {
  /** Every listed decision of the working folder, all pages read. */
  decisions(): Promise<Decision[]>;
  decision(id: string): Promise<Decision>;
  answerDecision(id: string, answer: DecisionAnswer): Promise<AnswerOutcome>;
  /** Tells which version of a decision is open on a visible page, or no longer. */
  shownDecision(id: string, shown: DecisionShown): Promise<void>;
  /** An artifact that a decision points to, read without opening or marking it. */
  referencedArtifact(id: string): Promise<Artifact>;
  /** A document that a decision points to, in whatever state it is. */
  document(id: string): Promise<Sheet>;
  /** A file of the working folder that a decision or sheet points to: its name and type. */
  basisFile(id: string): Promise<FileDownloadTicket>;
  /** The bytes of such a file. */
  basisBytes(id: string): Promise<Blob>;
  /** Every current document of the working folder, all pages read. */
  documents(): Promise<Sheet[]>;
  /** The user has dealt with this issue. */
  finishDocument(sheet: Sheet): Promise<void>;
  /**
   * Every item of the canvas with its places, and the topics in the order of their first use.
   * With `bench`, what lies on the workbench.
   */
  canvasItems(surface?: 'bench'): Promise<CanvasResult>;
  canvasCommand(command: CanvasCommand): Promise<CanvasResult>;
  /** A dropped or pasted file becomes an item of the canvas. */
  dropFile(file: File, name: string, place: DropPlace): Promise<CanvasResult>;
}

/** The topic and area that a dropped file takes, if the user is looking at one. */
export interface DropPlace {
  topic?: string | undefined;
  area?: string | undefined;
}

type Json = <T>(path: string) => Promise<T>;

/** Where the browser loads the bytes of a file of the working folder. */
export const basisAddress = (id: string) => `/v1/files/${encodeURIComponent(id)}/content`;

async function refusal(response: Response): Promise<AnswerOutcome> {
  const body = (await response
    .clone()
    .json()
    .catch(() => ({}))) as { decision?: Decision };
  const { message } = await failure(response);
  return {
    accepted: false,
    reason: message,
    ...(body.decision ? { decision: body.decision } : {}),
  };
}

async function dropFile(fetch: typeof globalThis.fetch, file: File, name: string, at: DropPlace) {
  const query = new URLSearchParams({
    name,
    ...(at.topic && { topic: at.topic }),
    ...(at.area && { area: at.area }),
  });
  const response = await fetch(`/v1/canvas/files?${query}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (!response.ok) throw await failure(response);
  return (await response.json()) as CanvasResult;
}

async function runCommand(fetch: typeof globalThis.fetch, command: CanvasCommand) {
  const response = await fetch('/v1/canvas/commands', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  if (!response.ok) throw await failure(response);
  return (await response.json()) as CanvasResult;
}

/** The list comes in parts; the first one holds the topics, which all parts share. */
async function allItems(json: Json, surface?: 'bench'): Promise<CanvasResult> {
  const path = surface ? `/v1/canvas?class=${surface}` : '/v1/canvas';
  const first: CanvasResult = await json(path);
  const items = [...first.items];
  let { next } = first;
  while (next) {
    const page: CanvasResult = await json(
      `${path}${surface ? '&' : '?'}after=${encodeURIComponent(next)}`,
    );
    items.push(...page.items);
    next = page.next;
  }
  const { seq, topics, recipients } = first;
  return { seq, ...(topics && { topics }), ...(recipients && { recipients }), items };
}

export function canvasApi(fetch: typeof globalThis.fetch, json: Json): CanvasApi {
  return {
    canvasItems: (surface) => allItems(json, surface),
    canvasCommand: (command) => runCommand(fetch, command),
    dropFile: (file, name, place) => dropFile(fetch, file, name, place),
    async decisions() {
      const all: Decision[] = [];
      let cursor: string | undefined;
      do {
        const from = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
        const page: DecisionList = await json(`/v1/decisions?${listed}${from}`);
        all.push(...page.decisions);
        cursor = page.next;
      } while (cursor);
      return all;
    },
    decision: (id) => json(`/v1/decisions/${encodeURIComponent(id)}`),
    async answerDecision(id, answer) {
      const response = await fetch(`/v1/decisions/${encodeURIComponent(id)}/answer`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(answer),
      });
      if (response.ok) return { accepted: true, decision: (await response.json()) as Decision };
      // A server fault leaves open whether the answer arrived, so it counts as not received.
      if (response.status >= 500) throw new ApiError(response.status);
      return refusal(response);
    },
    async shownDecision(id, shown) {
      const response = await fetch(`/v1/decisions/${encodeURIComponent(id)}/shown`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        // A page that is closed or hidden still says so.
        keepalive: true,
        body: JSON.stringify(shown),
      });
      if (!response.ok) throw await failure(response);
    },
    referencedArtifact: (id) => json(`/v1/artifacts/${encodeURIComponent(id)}`),
    document: (id) => json(`/v1/documents/${encodeURIComponent(id)}`),
    basisFile: (id) => json(`/v1/files/${encodeURIComponent(id)}`),
    async basisBytes(id) {
      const response = await fetch(basisAddress(id), { credentials: 'same-origin' });
      if (!response.ok) throw await failure(response);
      return response.blob();
    },
    async documents() {
      const all: Sheet[] = [];
      let cursor: string | undefined;
      do {
        const from = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
        const page: DocumentList = await json(`/v1/documents${from}`);
        all.push(...page.documents);
        cursor = page.next;
      } while (cursor);
      return all;
    },
    async finishDocument({ id, series, edition }) {
      const response = await fetch(`/v1/documents/${encodeURIComponent(id)}/finish`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ series, edition }),
      });
      if (!response.ok) throw await failure(response);
    },
  };
}
