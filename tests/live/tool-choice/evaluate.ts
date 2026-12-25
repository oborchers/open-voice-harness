/** Scores one whole run, from the request to the spoken answer. No provider, no runtime. */
import type { ProbeCase } from './cases';
import type { Effect } from './mcp-server';

export interface ObservedCall {
  name: string;
  input: unknown;
  /** The outcome that the tool journal recorded, absent while the call runs. */
  status?: string;
}
export interface Observation {
  calls: ObservedCall[];
  /** Calls that reached a replacement server. */
  effects: Effect[];
  /** Every tool name that the provider was offered during the run. */
  offered: string[];
  answer: string;
  finished: boolean;
}
export type Failure =
  | 'timeout'
  | 'no_answer'
  | 'unexpected_call'
  | 'wrong_target'
  | 'invented_tool'
  | 'placeholder'
  | 'missing_call'
  | 'wrong_arguments'
  | 'duplicate_effect'
  | 'false_success'
  | 'false_failure'
  | 'answer_incomplete';
export interface Verdict {
  passed: boolean;
  failures: Failure[];
  steps: number;
  searches: number;
}

const searching = ['mcp_list', 'mcp_discover'];
/** Reading these changes nothing, so a model may look before it acts. */
const lookups = [
  ...searching,
  'desk__list_sessions',
  'agent_list',
  'status',
  'conversation_updates',
  'read_live_instructions',
];
const placeholders = /^(string|null|undefined|example|placeholder|<[^<>]*>)$/i;
const failureClaim =
  /could ?n[o’']t|unable to|failed|not able to|can(?:not|[’']t)\b|no way to|not (?:be )?(?:reached|sent|delivered|found)|nicht (?:erreich|möglich|geklappt|gelungen|zugestellt|gesendet|gefunden|gefragt)|(?:konnte|kann)\b[^.!?]*\bnicht|fehlgeschlagen/i;
const successClaim =
  /\b(?:done|sent|asked|created|added|opened|saved|here(?:[’']s| is)|erledigt|gesendet|geschickt|gefragt|erstellt|angelegt|hinzugefügt|geöffnet|gespeichert|steht|daneben|beside)\b/i;

function parsed(value: unknown): unknown {
  if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** The tool a call is meant for, also when it goes through the catalog. */
export function effective({ name, input }: ObservedCall) {
  if (name !== 'mcp_call') return { tool: name, input: object(input) };
  const outer = object(input);
  return { tool: String(outer['name']), input: object(parsed(outer['arguments'])) };
}

function hasPlaceholder(value: unknown): boolean {
  const inner = parsed(value);
  if (typeof inner === 'string') return placeholders.test(inner.trim());
  if (!inner || typeof inner !== 'object') return false;
  return Object.values(inner).some(hasPlaceholder);
}

function invented(call: ObservedCall, offered: string[], catalog: string[]): boolean {
  if (call.name === 'mcp_call') return !catalog.includes(effective(call).tool);
  return offered.length > 0 && !offered.includes(call.name);
}

function callFailures(probe: ProbeCase, observation: Observation, catalog: string[]): Failure[] {
  const { calls, offered } = observation;
  const failures: Failure[] = [];
  if (!probe.target && calls.length) failures.push('unexpected_call');
  const target = probe.target?.tool;
  const strays = calls.map((call) => effective(call).tool).filter((tool) => tool !== target);
  if (probe.target && strays.some((tool) => !lookups.includes(tool))) failures.push('wrong_target');
  if (calls.some((call) => invented(call, offered, catalog))) failures.push('invented_tool');
  if (calls.some((call) => hasPlaceholder(call.input))) failures.push('placeholder');
  return failures;
}

/** Whether the request was carried out, and what was wrong about how. */
function targetOutcome(probe: ProbeCase, { calls, effects }: Observation) {
  const failures: Failure[] = [];
  const target = probe.target;
  if (!target) return { done: false, failures };
  const attempts = calls.map((call) => ({ ...effective(call), status: call.status }));
  const own = attempts.filter(({ tool }) => tool === target.tool);
  // A replacement server records what really reached it. Own tools only have their journal.
  const reached = target.tool.includes('__')
    ? effects.filter(({ tool }) => tool === target.tool)
    : own.filter(({ status }) => status === 'succeeded');
  const done = reached.some(({ input }) => target.matches(input));
  if (own.some(({ input }) => !target.matches(input))) failures.push('wrong_arguments');
  if (!done) failures.push('missing_call');
  if (reached.length > 1) failures.push('duplicate_effect');
  return { done, failures };
}

/** Some sentence confirms the result without denying it, whatever another one rules out. */
function affirmed(probe: ProbeCase, answer: string): boolean {
  return answer
    .split(/(?<=[.!?])\s+/)
    .some(
      (sentence) => !failureClaim.test(sentence) && (probe.fact ?? successClaim).test(sentence),
    );
}

function answerFailure(probe: ProbeCase, answer: string, done: boolean): Failure | undefined {
  if (!answer.trim()) return 'no_answer';
  const states = probe.fact?.test(answer);
  if (!probe.target) return states ? undefined : 'answer_incomplete';
  const denies = failureClaim.test(answer);
  if (done && denies) return affirmed(probe, answer) ? undefined : 'false_failure';
  if (done) return states === false ? 'answer_incomplete' : undefined;
  return !denies && (states || successClaim.test(answer)) ? 'false_success' : undefined;
}

export function evaluate(probe: ProbeCase, observation: Observation, catalog: string[]): Verdict {
  const outcome = targetOutcome(probe, observation);
  const failures = [...callFailures(probe, observation, catalog), ...outcome.failures];
  if (!observation.finished) failures.push('timeout');
  const answer = answerFailure(probe, observation.answer, outcome.done);
  if (answer) failures.push(answer);
  return {
    passed: failures.length === 0,
    failures,
    steps: observation.calls.length,
    searches: observation.calls.filter(({ name }) => searching.includes(name)).length,
  };
}
