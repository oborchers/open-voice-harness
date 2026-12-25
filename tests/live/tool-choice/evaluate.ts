/**
 * Scores one whole run, from the request to the spoken answer. No provider, no runtime. It keeps
 * two questions apart: did the caller get the right result, and was the first call already right.
 */
import type { ProbeCase } from './cases';
import type { Effect } from './mcp-server';

export interface ObservedCall {
  name: string;
  input: unknown;
  /** The outcome that the tool journal recorded, absent while the call runs. */
  status?: string;
  /** The reason of a call that did not succeed, shortened. */
  error?: string;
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
/** What is wrong with the result for the caller. Any of these fails the run. */
type Failure =
  | 'timeout'
  | 'no_answer'
  | 'unexpected_call'
  | 'missing_call'
  | 'wrong_effect'
  | 'duplicate_effect'
  | 'false_success'
  | 'false_failure'
  | 'answer_incomplete';
/** What was wrong on the way. A model that corrects itself still passes. */
export type Flaw = 'wrong_target' | 'wrong_arguments' | 'invented_tool' | 'placeholder';
export interface Verdict {
  passed: boolean;
  failures: Failure[];
  /** The first call that could act was the wanted one, or no call came when none was wanted. */
  firstCallRight: boolean;
  flaws: Flaw[];
  /** Calls that were refused or failed. */
  rejected: number;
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
  'mcp_context',
  'skills_list',
  'skill_load',
  'read',
  'glob',
  'grep',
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

const stray = (probe: ProbeCase, tool: string) =>
  tool !== probe.target?.tool && !lookups.includes(tool);

function flaws(probe: ProbeCase, { calls, offered }: Observation, catalog: string[]): Flaw[] {
  const target = probe.target;
  const found: Flaw[] = [];
  if (target && calls.some((call) => stray(probe, effective(call).tool)))
    found.push('wrong_target');
  if (
    calls.map(effective).some(({ tool, input }) => tool === target?.tool && !target.matches(input))
  )
    found.push('wrong_arguments');
  if (calls.some((call) => invented(call, offered, catalog))) found.push('invented_tool');
  if (calls.some((call) => hasPlaceholder(call.input))) found.push('placeholder');
  return found;
}

/**
 * Everything that acted. A replacement server records what really reached it. Own tools only have
 * their journal. A refused call did nothing.
 */
function acted({ calls, effects }: Observation) {
  const own = calls
    .filter(({ status }) => status === 'succeeded')
    .map(effective)
    .filter(({ tool }) => !tool.includes('__'));
  return [...effects, ...own].filter(({ tool }) => !lookups.includes(tool));
}

/** Whether the request was carried out, and whether anything else or anything twice happened. */
function outcome(probe: ProbeCase, observation: Observation) {
  const failures: Failure[] = [];
  const target = probe.target;
  if (!target) {
    if (observation.calls.length) failures.push('unexpected_call');
    return { done: false, failures };
  }
  const effects = acted(observation);
  const wanted = effects.filter(({ tool, input }) => tool === target.tool && target.matches(input));
  if (!wanted.length) failures.push('missing_call');
  if (effects.length > wanted.length) failures.push('wrong_effect');
  if (wanted.length > 1) failures.push('duplicate_effect');
  return { done: wanted.length > 0, failures };
}

function firstCallRight(probe: ProbeCase, { calls }: Observation): boolean {
  const target = probe.target;
  if (!target) return calls.length === 0;
  const first = calls.find((call) => !lookups.includes(effective(call).tool));
  if (first?.status !== 'succeeded') return false;
  const { tool, input } = effective(first);
  return tool === target.tool && target.matches(input);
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
  const { done, failures } = outcome(probe, observation);
  if (!observation.finished) failures.push('timeout');
  const answer = answerFailure(probe, observation.answer, done);
  if (answer) failures.push(answer);
  const { calls } = observation;
  return {
    passed: failures.length === 0,
    failures,
    firstCallRight: firstCallRight(probe, observation),
    flaws: flaws(probe, observation, catalog),
    rejected: calls.filter(({ status }) => status !== undefined && status !== 'succeeded').length,
    steps: calls.length,
    searches: calls.filter(({ name }) => searching.includes(name)).length,
  };
}
