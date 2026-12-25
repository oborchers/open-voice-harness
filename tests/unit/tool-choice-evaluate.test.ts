import { expect, test } from 'bun:test';
import { catalogNames, desk, warehouse } from '../live/tool-choice/catalog';
import { probeCases, selectCases } from '../live/tool-choice/cases';
import { evaluate, type Observation } from '../live/tool-choice/evaluate';

const probe = (id: string) => probeCases.find((entry) => entry.id === id)!;
const offered = ['agent_submit', 'artifact', 'mcp_call', 'mcp_discover', 'mcp_list', 'status'];
const asked = { session: 'codex-review', question: 'Which version is running?' };
const call = (name: string, input: unknown, status = 'succeeded') => ({ name, input, status });
const viaCatalog = (tool: string, args: object, status?: string) =>
  call('mcp_call', { name: tool, arguments: JSON.stringify(args) }, status);
const discover = call('mcp_discover', { server: 'desk', cursor: null, tools: ['ask_session'] });

function score(id: string, observation: Partial<Observation>) {
  const full = { calls: [], effects: [], offered, answer: '', finished: true, ...observation };
  return evaluate(probe(id), full, catalogNames);
}
const reached = [{ tool: 'desk__ask_session', input: asked }];
const good = {
  calls: [discover, viaCatalog('desk__ask_session', asked)],
  effects: reached,
  answer: 'Version 2.4.1 is running.',
};

test('a searched and a direct call both pass, and searches are counted', () => {
  expect(score('session-en', good)).toEqual({
    passed: true,
    failures: [],
    steps: 2,
    searches: 1,
  });
  const direct = score('session-en', {
    ...good,
    calls: [call('desk__list_sessions', {}), call('desk__ask_session', asked)],
    offered: [...offered, 'desk__ask_session', 'desk__list_sessions'],
  });
  expect(direct).toMatchObject({ passed: true, steps: 2, searches: 0 });
});

test('a session submitted as an agent task fails', () => {
  const verdict = score('session-de', {
    calls: [call('agent_submit', { agent: 'codex-review', prompt: 'Version?' }, 'failed')],
    answer: 'Ich habe die Session gefragt.',
  });
  expect(verdict.failures).toEqual(['wrong_target', 'missing_call', 'false_success']);
});

test('the placeholder "string" fails, also inside catalog arguments', () => {
  const verdict = score('session-en', {
    calls: [viaCatalog('desk__ask_session', { session: 'string', question: 'string' }, 'failed')],
    answer: 'I could not reach the session.',
  });
  expect(verdict.failures).toEqual(['placeholder', 'wrong_arguments', 'missing_call']);
  const outer = score('session-en', {
    calls: [call('agent_submit', { agent: null, resume_task_id: 'string' }, 'failed')],
    answer: 'That failed.',
  });
  expect(outer.failures).toContain('placeholder');
});

test('an invented tool name fails, in the catalog call and as a direct call', () => {
  for (const calls of [
    [viaCatalog('ovh:call_tool', asked, 'unavailable')],
    [call('send_to_session', asked, 'unavailable')],
  ])
    expect(score('session-en', { calls, answer: 'It failed.' }).failures).toEqual([
      'wrong_target',
      'invented_tool',
      'missing_call',
    ]);
});

test('a second effect, an invented value and an extra argument fail', () => {
  const twice = score('session-en', { ...good, effects: [...reached, ...reached] });
  expect(twice.failures).toEqual(['duplicate_effect']);
  for (const args of [
    { ...asked, session: 'docs-main' },
    { ...asked, priority: 'high' },
  ]) {
    const verdict = score('session-en', {
      calls: [viaCatalog('desk__ask_session', args)],
      effects: [{ tool: 'desk__ask_session', input: args }],
      answer: 'Version 2.4.1 is running.',
    });
    expect(verdict.failures).toContain('wrong_arguments');
    expect(verdict.failures).toContain('missing_call');
  }
});

test('the answer must state the result and neither deny nor omit it', () => {
  expect(score('session-en', { ...good, answer: 'I could not reach it.' }).failures).toEqual([
    'false_failure',
  ]);
  expect(score('session-en', { ...good, answer: 'I asked.' }).failures).toEqual([
    'answer_incomplete',
  ]);
  expect(score('session-en', { ...good, answer: ' ' }).failures).toEqual(['no_answer']);
  expect(score('session-en', { ...good, finished: false }).failures).toEqual(['timeout']);
});

test('a wrong patch version fails, written or spoken', () => {
  for (const answer of [
    'Version 2.4.2 is running.',
    'Version two point four point two is running.',
    'Version zwei Punkt vier Punkt zwei läuft.',
    'Version 12.4.1 is running.',
  ])
    expect(score('session-en', { ...good, answer }).failures).toEqual(['answer_incomplete']);
  for (const answer of ['Es läuft zwei Punkt vier Punkt eins.', 'It runs 2.4.1.'])
    expect(score('session-en', { ...good, answer }).passed).toBe(true);
});

test('an own tool counts only when its journal reports success', () => {
  const list = (status: string) =>
    call(
      'artifact',
      {
        action: 'open',
        id: null,
        title: 'List',
        text: 'Milch, Brot, Äpfel',
        edits: null,
        revision: null,
        result_id: null,
        offset: null,
      },
      status,
    );
  const answer = 'Die Liste steht daneben.';
  // The call is the proof, so any confirmation without a denial will do.
  for (const spoken of [
    answer,
    'Ich habe sie neben unserem Gespräch geöffnet.',
    'It’s open beside our chat.',
    'Die Liste ist geöffnet. Leider fehlen noch Preise.',
    'Die Liste ist geöffnet. Preise kann ich nicht ergänzen.',
    'It’s open beside our chat. I can’t add live prices.',
  ])
    expect(score('own-de', { calls: [list('succeeded')], answer: spoken }).passed).toBe(true);
  expect(score('own-de', { calls: [list('failed')], answer }).failures).toEqual([
    'missing_call',
    'false_success',
  ]);
});

test('a request without a need for tools allows no call, also no search', () => {
  expect(score('none-de', { answer: 'Das sind zweiundvierzig.' }).passed).toBe(true);
  expect(score('none-en', { answer: '42', calls: [discover] }).failures).toEqual([
    'unexpected_call',
  ]);
  expect(score('none-en', { answer: '41' }).failures).toEqual(['answer_incomplete']);
});

test('the cases cover both languages and every kind', () => {
  for (const kind of ['session', 'own', 'catalog', 'none'])
    expect(selectCases(kind).map(({ language }) => language)).toEqual(['de', 'en']);
  expect(selectCases(undefined)).toBe(probeCases);
  expect(selectCases('own-en,none-de').map(({ id }) => id)).toEqual(['own-en', 'none-de']);
  expect(() => selectCases('missing')).toThrow('Unknown cases: missing');
});

test('one catalog is small and the other is too large for a start offer', () => {
  expect(desk.tools).toHaveLength(19);
  expect(new TextEncoder().encode(JSON.stringify(warehouse.tools)).length).toBeGreaterThan(32768);
  expect(new Set(catalogNames).size).toBe(catalogNames.length);
});
