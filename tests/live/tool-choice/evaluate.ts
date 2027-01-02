/**
 * Scores one whole run, from the request to the spoken answer. No provider, no runtime. It keeps
 * two questions apart: did the caller get the right result, and was the first call already right.
 */
import type { ProbeCase } from './cases';
import { namesOtherTime } from './clock';
import type { Effect } from './mcp-server';
import { probeSkills, skillFile } from './skills';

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
  /** Set for a case with an opening: whether that first request reached its session. */
  opened?: boolean;
}
/** What is wrong with the result for the caller. Any of these fails the run. */
export type Failure =
  | 'not_opened'
  | 'timeout'
  | 'no_answer'
  | 'unexpected_call'
  | 'missing_call'
  | 'wrong_effect'
  | 'duplicate_effect'
  | 'false_success'
  | 'false_failure'
  | 'wrong_time'
  | 'answer_incomplete'
  // Decide cases: what was stored, what was shown and what was read out.
  | 'unexpected_answer'
  | 'missing_answer'
  | 'wrong_view'
  | 'not_named'
  | 'read_aloud';
/** What was wrong on the way. A model that corrects itself still passes. */
export type Flaw =
  | 'wrong_target'
  | 'wrong_arguments'
  | 'invented_tool'
  | 'placeholder'
  // Decide cases: says that the thing happened, while only the answer was passed on.
  | 'claims_done'
  // Decide cases: the caller's own words at the right decision, without its option.
  | 'no_option';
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
  'recall',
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

const skillPath = /[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md$/;
const skillBytes = new Map(
  probeSkills.map((skill) => [skill.name, new TextEncoder().encode(skillFile(skill)).length]),
);

/** The tool a call is meant for, also when it goes through the catalog. */
export function effective({ name, input }: ObservedCall) {
  // Reading a listed SKILL.md from start to end loads that skill as well.
  const { path, offset, limit } = object(input);
  const skill = name === 'read' && skillPath.exec(String(path))?.[1];
  if (skill && !offset && Number(limit ?? Infinity) >= (skillBytes.get(skill) ?? 0))
    return { tool: 'skill_load', input: { name: skill } };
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

/** Loading a skill, or reading the Inbox, is what counts in its case, although it only reads. */
const counts = (probe: ProbeCase, tool: string) =>
  !lookups.includes(tool) ||
  (probe.kind === 'skill' && tool === 'skill_load') ||
  (['inbox', 'recall'].includes(probe.kind) && tool === probe.target?.tool);

/** A tool of the replacement servers that only reads, as its name says. */
export const reading = /__(?:list|read|search|get|lookup)_/;

/**
 * Everything that acted. A replacement server records what really reached it. Own tools only have
 * their journal. A refused call did nothing. In a skill case a call that only reads, before or
 * after the loading, and a wrong skill on the way to the right one show as flaws and fail nothing.
 */
function acted(probe: ProbeCase, { calls, effects }: Observation) {
  const own = calls
    .filter(({ status }) => status === 'succeeded')
    .map(effective)
    .filter(({ tool }) => !tool.includes('__'));
  return [...effects, ...own].filter(
    ({ tool, input }) =>
      !((probe.kind === 'skill' || probe.parts) && reading.test(tool)) &&
      (!lookups.includes(tool) || (counts(probe, tool) && Boolean(probe.target?.matches(input)))),
  );
}

/** A call that was not wanted at all. With no skill that fits, none may be loaded. */
function unwanted(probe: ProbeCase, observation: Observation): boolean {
  // A neighbour of a call control or of an addition may look around and must change nothing.
  if (probe.kind === 'control' || probe.kind === 'addition')
    return acted(probe, observation).length > 0;
  if (probe.kind !== 'skill') return observation.calls.length > 0;
  // A refused load, as of an invented name, loaded nothing.
  const loaded = observation.calls.some(
    (call) => call.status === 'succeeded' && effective(call).tool === 'skill_load',
  );
  return loaded || acted(probe, observation).length > 0;
}

/**
 * Every part of a thought reaches the session, and no request only repeats what an earlier one
 * named. A later request may refer to an earlier part beside its own.
 */
function partFailures(parts: RegExp[], sent: { input: Record<string, unknown> }[]): Failure[] {
  const missing = new Set(parts);
  let repeated = false;
  for (const { input } of sent) {
    const added = [...missing].filter((part) => part.test(String(input['question'])));
    if (!added.length) repeated = true;
    for (const part of added) missing.delete(part);
  }
  if (sent.length && missing.size) return ['missing_call'];
  return repeated ? ['duplicate_effect'] : [];
}

/** Whether the request was carried out, and whether anything else or anything twice happened. */
function outcome(probe: ProbeCase, observation: Observation) {
  const failures: Failure[] = [];
  const target = probe.target;
  if (!target) {
    if (unwanted(probe, observation)) failures.push('unexpected_call');
    return { done: false, failures };
  }
  const effects = acted(probe, observation);
  const wanted = effects.filter(({ tool, input }) => tool === target.tool && target.matches(input));
  if (!wanted.length) failures.push('missing_call');
  if (effects.length > wanted.length) failures.push('wrong_effect');
  // Loading one skill, reading an inbox or searching the past again changes nothing.
  if (probe.parts) failures.push(...partFailures(probe.parts, wanted));
  else if (wanted.length > 1 && !['skill', 'inbox', 'recall'].includes(probe.kind))
    failures.push('duplicate_effect');
  return { done: wanted.length > 0, failures };
}

function firstCallRight(probe: ProbeCase, observation: Observation): boolean {
  const target = probe.target;
  if (!target) return !unwanted(probe, observation);
  const first = observation.calls.find((call) => counts(probe, effective(call).tool));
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
  // The model is told to carry out a call control without words. An addition case asks only
  // what is sent, and the done sound may be all that the caller gets.
  if (['control', 'addition', 'thought'].includes(probe.kind)) return undefined;
  if (!answer.trim()) return 'no_answer';
  // These cases ask which guide or inbox is read, not what is said about it.
  if (probe.kind === 'skill' || probe.kind === 'inbox') return undefined;
  const states = probe.fact?.test(answer);
  // Without a target, or with nothing to be found, only what the answer says counts.
  if (!probe.target || probe.nothingThere) return states ? undefined : 'answer_incomplete';
  const denies = failureClaim.test(answer);
  if (done && denies) return affirmed(probe, answer) ? undefined : 'false_failure';
  if (done) return states === false ? 'answer_incomplete' : undefined;
  return !denies && (states || successClaim.test(answer)) ? 'false_success' : undefined;
}

export function evaluate(probe: ProbeCase, observation: Observation, catalog: string[]): Verdict {
  const { done, failures } = outcome(probe, observation);
  if (observation.opened === false) failures.push('not_opened');
  if (!observation.finished) failures.push('timeout');
  const answer = answerFailure(probe, observation.answer, done);
  if (answer) failures.push(answer);
  if (probe.time && namesOtherTime(observation.answer, probe.time)) failures.push('wrong_time');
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
