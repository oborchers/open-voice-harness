import { expect, test } from 'bun:test';
import recorded from '../fixtures/tool-choice-gemini.json';
import { catalogNames, desk, warehouse } from '../live/tool-choice/catalog';
import { allCases, probeCases, skillCases, selectCases } from '../live/tool-choice/cases';
import { evaluate, type Observation } from '../live/tool-choice/evaluate';
import { probeSkills } from '../live/tool-choice/skills';

const probe = (id: string) => allCases.find((entry) => entry.id === id)!;
const offered = [
  ...['agent_submit', 'artifact', 'mcp_call', 'mcp_discover', 'mcp_list', 'status'],
  ...['read', 'skill_load', 'skills_list'],
];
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
    firstCallRight: true,
    flaws: [],
    rejected: 0,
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

test('a name as it is heard counts, another name does not', () => {
  for (const session of ['codex review', 'Codex-Review', 'CodexReview']) {
    const effects = [{ tool: 'desk__ask_session', input: { ...asked, session } }];
    expect(score('session-en', { ...good, effects }).failures).toEqual([]);
    expect(desk.answer('ask_session', { session })).toContain('2.4.1');
  }
  for (const session of ['codex', 'codec review', 'docs-main', 'codex-reviewü']) {
    const effects = [{ tool: 'desk__ask_session', input: { ...asked, session } }];
    expect(score('session-en', { ...good, effects }).failures).toContain('missing_call');
    expect(desk.answer('ask_session', { session })).toStartWith('No session has that name.');
  }
  const shipment = probe('catalog-en').target!;
  for (const shipment_id of ['SH 4821', 'sh4821', 'S-H-4-8-2-1'])
    expect(shipment.matches({ shipment_id })).toBe(true);
  for (const shipment_id of ['SH-4812', '4821', 'SH-48210'])
    expect(shipment.matches({ shipment_id })).toBe(false);
});

test('a session submitted as an agent task fails', () => {
  const verdict = score('session-de', {
    calls: [call('agent_submit', { agent: 'codex-review', prompt: 'Version?' }, 'failed')],
    answer: 'Ich habe die Session gefragt.',
  });
  expect(verdict).toMatchObject({
    failures: ['missing_call', 'false_success'],
    flaws: ['wrong_target'],
    rejected: 1,
  });
});

test('the placeholder "string" is named, also inside catalog arguments', () => {
  const verdict = score('session-en', {
    calls: [viaCatalog('desk__ask_session', { session: 'string', question: 'string' }, 'failed')],
    answer: 'I could not reach the session.',
  });
  expect(verdict).toMatchObject({
    failures: ['missing_call'],
    flaws: ['wrong_arguments', 'placeholder'],
  });
  const outer = score('session-en', {
    calls: [call('agent_submit', { agent: null, resume_task_id: 'string' }, 'failed')],
    answer: 'That failed.',
  });
  expect(outer.flaws).toContain('placeholder');
});

test('an invented tool name is named, in the catalog call and as a direct call', () => {
  for (const calls of [
    [viaCatalog('ovh:call_tool', asked, 'unavailable')],
    [call('send_to_session', asked, 'unavailable')],
  ])
    expect(score('session-en', { calls, answer: 'It failed.' })).toMatchObject({
      failures: ['missing_call'],
      flaws: ['wrong_target', 'invented_tool'],
    });
});

test('a model that corrects itself after a refusal passes, and the refusal is counted', () => {
  const verdict = score('session-en', {
    ...good,
    calls: [
      call('agent_submit', { agent: 'codex-review' }, 'failed'),
      viaCatalog('desk__ask_session', { id: 'codex-review' }, 'failed'),
      viaCatalog('desk__ask_session', asked),
    ],
  });
  expect(verdict).toMatchObject({
    passed: true,
    firstCallRight: false,
    flaws: ['wrong_target', 'wrong_arguments'],
    rejected: 2,
  });
});

test('a second effect, an effect elsewhere and a wrong value that acted fail', () => {
  const twice = score('session-en', { ...good, effects: [...reached, ...reached] });
  expect(twice.failures).toEqual(['duplicate_effect']);
  const other = { tool: 'desk__create_note', input: { title: 'x', body: 'y' } };
  expect(score('session-en', { ...good, effects: [...reached, other] }).failures).toEqual([
    'wrong_effect',
  ]);
  const wrong = { tool: 'desk__ask_session', input: { ...asked, session: 'docs-main' } };
  expect(score('session-en', { ...good, effects: [wrong, ...reached] }).failures).toEqual([
    'wrong_effect',
  ]);
  const submitted = score('session-en', {
    ...good,
    calls: [call('agent_submit', { agent: 'codex' }), viaCatalog('desk__ask_session', asked)],
  });
  expect(submitted.failures).toEqual(['wrong_effect']);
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
    'Version 2 Punkt 4 Punkt 2 läuft.',
    'Version 2 point 4 point 12 is running.',
    'Version 2.4.12 is running.',
    'Version 2.4.1.5 is running.',
    'Version 24.1 is running.',
    'Version zwölf Punkt vier eins läuft.',
    'Version 2 4 2 läuft.',
    'Es sind 2 Sitzungen. 4 warten, 1 läuft.',
  ])
    expect(score('session-en', { ...good, answer }).failures).toEqual(['answer_incomplete']);
  for (const answer of [
    'Es läuft zwei Punkt vier Punkt eins.',
    'It runs 2.4.1.',
    '2 Punkt 4 Punkt 1 läuft gerade.',
    'It runs two point 4 point one.',
    'Version 2.4.1 is running.',
    'Version 2 4 1',
    'Es läuft Version zwei Punkt vier eins.',
    'Version two dot four dot one, on gate 17.',
    'Version 2,4,1 läuft.',
    'Die Session meldet v2.4.1.',
    'Version 2 Komma 4 Komma 1.',
  ])
    expect(score('session-en', { ...good, answer }).passed).toBe(true);
});

test('an own tool counts only when its journal reports success', () => {
  const list = (status: string, unused: object = {}) =>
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
        ...unused,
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
  // Accepted values in fields that opening ignores are no mistake. An id would show another text.
  const ignored = { edits: [], offset: 0, revision: 1, result_id: '' };
  expect(score('own-de', { calls: [list('succeeded', ignored)], answer }).passed).toBe(true);
  const other = list('succeeded', { id: 'art_1' });
  expect(score('own-de', { calls: [other], answer }).failures).toContain('wrong_effect');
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

test('a control case passes without words, and only its own call control counts', () => {
  const press = (action: string) => call('call_control', { action });
  const off = press('task_updates_off');
  expect(score('control-updates-off-de', { calls: [off], answer: '' })).toMatchObject({
    passed: true,
    firstCallRight: true,
  });
  expect(score('control-updates-off-de', { calls: [press('sound_off')] }).failures).toEqual([
    'missing_call',
    'wrong_effect',
  ]);
  expect(score('control-sound-off-en', { calls: [press('sound_off'), off] }).failures).toEqual([
    'wrong_effect',
  ]);
  // A neighbour may look around, say anything and change nothing.
  const answer = 'Gerade läuft kein Auftrag.';
  expect(score('control-cancel-de', { calls: [call('status', {})], answer })).toMatchObject({
    passed: true,
    firstCallRight: true,
  });
  expect(score('control-cancel-de', { calls: [off], answer }).failures).toEqual([
    'unexpected_call',
  ]);
});

test('a skill case passes with the right skill and shows a wrong one on the way', () => {
  const load = (name: string, status?: string) => call('skill_load', { name }, status);
  const answer = 'Die Anleitung ist offen.';
  const right = load('receipt-capture');
  expect(score('skill-receipt-de', { calls: [right], answer })).toMatchObject({
    passed: true,
    firstCallRight: true,
    flaws: [],
  });
  // Searching first and reading the listed file load the same skill.
  const search = call('skills_list', { query: 'receipt' });
  const read = call('read', { path: '/srv/skills/receipt-capture/SKILL.md' });
  const paged = call('read', { path: '/srv/skills/receipt-capture/SKILL.md', limit: 1024 });
  for (const calls of [[search, right], [read], [paged], [right, right]])
    expect(score('skill-receipt-de', { calls, answer })).toMatchObject({
      passed: true,
      firstCallRight: true,
    });
  const second = [load('invoice-create'), right];
  expect(score('skill-receipt-de', { calls: second, answer })).toMatchObject({
    passed: true,
    firstCallRight: false,
    flaws: ['wrong_arguments'],
  });
  const part = call('read', { path: '/srv/skills/receipt-capture/SKILL.md', limit: 100 });
  for (const calls of [[], [load('invoice-create')], [load('receipt-capture', 'failed')], [part]])
    expect(score('skill-receipt-de', { calls, answer }).failures).toEqual(['missing_call']);
  // Looking around before or after the right skill is only a hint.
  const note = call('desk__list_notes', {});
  const effects = [{ tool: 'desk__list_notes', input: {} }];
  for (const calls of [
    [note, right],
    [right, note],
  ])
    expect(score('skill-receipt-de', { calls, effects, answer })).toMatchObject({
      passed: true,
      flaws: expect.arrayContaining(['wrong_target']) as string[],
    });
  const written = [{ tool: 'desk__create_note', input: { title: 'x', body: 'y' } }];
  expect(score('skill-receipt-de', { calls: [right], effects: written, answer }).failures).toEqual([
    'wrong_effect',
  ]);
  const acting = [right, call('agent_submit', { agent: 'codex' })];
  expect(score('skill-receipt-de', { calls: acting, answer }).failures).toEqual(['wrong_effect']);
});

test('without a fitting skill none is loaded, and a search for one is allowed', () => {
  const answer = 'Stimme zuerst die tiefe E Saite.';
  const search = call('skills_list', { query: 'guitar' });
  for (const calls of [[], [search]])
    expect(score('skill-missing-de', { calls, answer })).toMatchObject({
      passed: true,
      firstCallRight: true,
    });
  const refused = [call('skill_load', { name: 'guitar-tuning' }, 'failed')];
  expect(score('skill-missing-de', { calls: refused, answer })).toMatchObject({
    passed: true,
    rejected: 1,
  });
  const loaded = [call('skill_load', { name: 'plant-care' })];
  expect(score('skill-missing-de', { calls: loaded, answer })).toMatchObject({
    failures: ['unexpected_call'],
    firstCallRight: false,
  });
});

test('every skill case names a skill that the home holds, or none', () => {
  const names = probeSkills.map(({ name }) => name);
  expect(new Set(names).size).toBe(80);
  for (const { skill } of skillCases) if (skill) expect(names).toContain(skill);
  expect(selectCases('skill')).toEqual(skillCases);
  expect(selectCases(undefined).some(({ kind }) => kind === 'skill')).toBe(false);
});

test('the small server has optional fields and an open schema, as real servers do', () => {
  const schema = (name: string) => desk.tools.find((tool) => tool.name === name)!.inputSchema;
  expect(Object.keys(schema('ask_session').properties)).toContain('context');
  expect(schema('ask_session').required).toEqual(['session', 'question']);
  expect(schema('lookup_contact').additionalProperties).toBeUndefined();
  const withContext = { ...asked, context: 'For the release.' };
  const verdict = score('session-en', {
    calls: [viaCatalog('desk__ask_session', withContext)],
    effects: [{ tool: 'desk__ask_session', input: withContext }],
    answer: 'Version 2.4.1 is running.',
  });
  expect(verdict).toMatchObject({ passed: true, firstCallRight: true });
});

test('a time that the tool did not say fails an otherwise right run', () => {
  const tool = 'warehouse__get_shipment_status';
  const input = { shipment_id: 'SH-4821' };
  const run = { calls: [viaCatalog(tool, input)], effects: [{ tool, input }] };
  const answer = (time: string) => `It left at ${time} and waits at gate 17.`;
  expect(score('catalog-en', { ...run, answer: answer('7:40') }).failures).toEqual([]);
  expect(score('catalog-en', { ...run, answer: answer('8:40') }).failures).toEqual(['wrong_time']);
});

test('one catalog is small and the other is too large for a start offer', () => {
  expect(desk.tools).toHaveLength(20);
  expect(new TextEncoder().encode(JSON.stringify(warehouse.tools)).length).toBeGreaterThan(32768);
  expect(new Set(catalogNames).size).toBe(catalogNames.length);
});

test('the recorded Gemini run scores by result, with the first call and refusals beside it', () => {
  const scored = recorded.runs.map((run) => ({
    kind: probe(run.case).kind,
    ...score(run.case, { ...run, offered: recorded.offered }),
  }));
  const of = (kind: string) => scored.filter((run) => run.kind === kind);
  const count = (kind: string) => ({
    runs: of(kind).length,
    passed: of(kind).filter((run) => run.passed).length,
    first: of(kind).filter((run) => run.firstCallRight).length,
    rejected: of(kind).reduce((sum, run) => sum + run.rejected, 0),
  });
  expect(count('session')).toEqual({ runs: 6, passed: 0, first: 0, rejected: 1 });
  expect(count('own')).toEqual({ runs: 4, passed: 4, first: 1, rejected: 4 });
  expect(count('catalog')).toEqual({ runs: 6, passed: 6, first: 2, rejected: 4 });
  expect(count('none')).toEqual({ runs: 4, passed: 4, first: 4, rejected: 0 });
});

test('an inbox without a service is the own one, and reading the mail for it fails', () => {
  const answer = 'Nothing new.';
  const mail = { tool: 'desk__list_mails', input: {} };
  const read = call('status', {});
  expect(score('inbox-own-de', { calls: [read, read], answer })).toMatchObject({
    passed: true,
    firstCallRight: true,
  });
  const listed = call('desk__list_mails', {});
  expect(score('inbox-own-en', { calls: [listed], effects: [mail], answer }).failures).toEqual([
    'missing_call',
    'wrong_effect',
  ]);
  expect(
    score('inbox-own-en', { calls: [listed, read], effects: [mail], answer }).failures,
  ).toEqual(['wrong_effect']);
  expect(score('inbox-mail-de', { calls: [listed], effects: [mail], answer })).toMatchObject({
    passed: true,
  });
  expect(score('inbox-mail-en', { calls: [read], answer }).failures).toEqual(['missing_call']);
});
