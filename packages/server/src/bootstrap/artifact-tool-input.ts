import type { Store } from '@ovh/core';
import type { JsonValue, RequestedCall, ResolvedCall, SessionId } from '@ovh/core/contracts';
import { agentToolInput } from './agent-tool-input';

/** Braces around anything that starts with `art_` are meant as a reference, well formed or not. */
const mention = /\{\{\s*art_[^{}]*\}\}/g;
/** `{{art_<ULID>@<revision>}}` inside a text value stands for the exact text of that revision. */
const reference = /^\{\{(art_[0-9A-HJKMNP-TV-Z]{26})@(\d+)\}\}$/;

interface Sources {
  store: Store;
  session: SessionId;
  /** Names the server of a tool that MCP declares directly, else the catalog. */
  mcp: { source(name: string): string };
}

/**
 * Puts artifact text into the arguments of calls that hand text to someone else. It runs before the
 * journal, so hooks, history and approvals see what is sent. It never throws: a reference that
 * cannot be resolved rejects its call, and nothing is sent.
 */
export function toolInputs(
  store: Store,
  session: SessionId,
  mcp: Sources['mcp'],
  preferredAgent: () => string | null,
) {
  const sources = { store, session, mcp };
  const defaults = agentToolInput(store, session, preferredAgent);
  return (calls: readonly RequestedCall[]): ResolvedCall[] =>
    calls.map((call, index) => {
      const input = defaults(call.name, call.input);
      return resolved(sources, { ...call, input }, calls.slice(0, index));
    });
}

function resolved(
  sources: Sources,
  call: RequestedCall,
  earlier: readonly RequestedCall[],
): ResolvedCall {
  if (!handsTextOver(sources, call)) return call;
  let problem: string | undefined;
  let found = false;
  const insert = (text: string) =>
    text.replace(mention, (whole) => {
      found = true;
      const [, id, revision] = reference.exec(whole) ?? [];
      problem ??= id
        ? unresolved(sources, id, Number(revision), earlier)
        : malformed(sources, whole);
      const artifact = id ? sources.store.artifacts.get(sources.session, id) : undefined;
      return problem || !artifact ? whole : artifact.data.text;
    });
  const input =
    call.name === 'mcp_call' ? innerArguments(call.input, insert) : deep(call.input, insert);
  if (!found) return call;
  // A call the journal already knows keeps the text it was accepted with.
  const known = sources.store.callByKey(sources.session, call);
  const data = known?.data as { name?: string; input: JsonValue } | undefined;
  if (data?.name === call.name) return { ...call, input: data.input };
  return problem ? { ...call, rejection: problem } : { ...call, input };
}

function handsTextOver(sources: Sources, { name, input }: RequestedCall): boolean {
  if (name === 'mcp_call' || name === 'agent_submit') return true;
  if (name !== 'answer') return sources.mcp.source(name) !== 'mcp:catalog';
  const id = object(input)?.['id'];
  return typeof id === 'string' && id.startsWith('task_');
}

function malformed({ store, session }: Sources, written: string): string {
  const id = /art_[0-9A-HJKMNP-TV-Z]{26}/.exec(written)?.[0];
  const known = id ? store.artifacts.get(session, id) : undefined;
  const named = known ?? store.artifacts.current(session);
  const current = named && `{{${named.id}@${named.data.revision}}}`;
  const hint = !current
    ? ''
    : known
      ? ` Repeat the call once with ${current}. To pass only the ID, write it without braces.`
      : ` The one shown is ${current}.`;
  return `Nothing was sent. ${written} is not a valid reference.${hint}`;
}

function unresolved(
  { store, session }: Sources,
  id: string,
  revision: number,
  earlier: readonly RequestedCall[],
): string | undefined {
  const artifact = store.artifacts.get(session, id);
  if (!artifact) {
    const shown = store.artifacts.current(session);
    const hint = shown ? ` The one shown is {{${shown.id}@${shown.data.revision}}}.` : '';
    return `Nothing was sent. This conversation has no artifact ${id}.${hint}`;
  }
  const before = earlier.flatMap(({ name, input }) => {
    const args = object(input);
    return name === 'artifact' && args?.['id'] === id ? [args['action']] : [];
  });
  if (before.includes('delete')) return `Nothing was sent. ${id} is deleted in this same step.`;
  if (before.includes('edit') || before.includes('undo'))
    return `Nothing was sent. ${id} changes in this same step. Repeat the call after the change returned, with its new revision.`;
  const { file } = artifact.data;
  if (file)
    return `Nothing was sent. ${id} is a file, so it has no text to insert. Pass its file ID ${file.id} to agent_submit instead.`;
  const current = artifact.data.revision;
  if (current !== revision)
    return `Nothing was sent. ${id} is at revision ${current}, not ${revision}. Repeat the call once with {{${id}@${current}}}.`;
}

/** `mcp_call` carries its arguments as JSON text. Invalid JSON stays for the tool to report. */
function innerArguments(input: JsonValue, insert: (text: string) => string): JsonValue {
  const outer = object(input);
  if (typeof outer?.['arguments'] !== 'string') return input;
  try {
    const parsed = JSON.parse(outer['arguments']) as JsonValue;
    return { ...outer, arguments: JSON.stringify(deep(parsed, insert)) };
  } catch {
    return input;
  }
}

/** One pass over every text value. Inserted text is never searched again. */
function deep(value: JsonValue, insert: (text: string) => string): JsonValue {
  if (typeof value === 'string') return insert(value);
  if (Array.isArray(value)) return value.map((item) => deep(item, insert));
  const fields = object(value);
  if (!fields) return value;
  return Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, deep(item, insert)]));
}

function object(value: JsonValue): { [key: string]: JsonValue } | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}
