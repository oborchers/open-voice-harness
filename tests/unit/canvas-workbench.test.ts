/** The workbench: one free surface for a question with its parts and for what is laid beside it. */
import { expect, test } from 'bun:test';
import type {
  CanvasCommand,
  CanvasItem,
  CanvasPart,
  CanvasResult,
  DecisionPut,
} from '@ovh/core/contracts';
import { agent, canvas, user } from './canvas-helper';

const author = { principal: 'planner', name: 'planner' };
const website = { principal: 'website-main', user: false };

function home() {
  const made = canvas();
  made.store.workspace.followPreview(() => true);
  const { decisions } = made.store.workspace;
  const put = (key: string, extra: Partial<DecisionPut> = {}) =>
    decisions.put(
      '/project',
      { key, form: 'choice', question: `${key}?`, topic: key, ...extra },
      author,
    ).decision.id;
  const drafts = [made.text('Draft A'), made.text('Draft B')];
  const page = () =>
    put('page', {
      question: 'Which start page do we take?',
      options: [
        { id: '0', label: 'Draft 0', ref: drafts[0]! },
        { id: '1', label: 'Draft 1', ref: drafts[1]! },
      ],
    });
  const answer = (id: string) =>
    decisions.answer('/project', id, {
      revision: decisions.get('/project', id).revision,
      kind: 'answer',
      option_ids: ['0'],
      request_id: `answer-${id}`,
    });
  const bench = (command: Partial<CanvasCommand>, caller = user): CanvasResult =>
    made.run({ action: 'list', ...command, class: 'bench' }, caller);
  const lying = () => bench({}).items;
  const of = (ref: string) => lying().find((item) => item.ref === ref)!;
  const number = (ref: string) => made.item(ref).number!;
  return { ...made, put, page, drafts, answer, bench, lying, of, number };
}

const at = ({ views }: CanvasItem) => {
  const { x, y, w, h } = views.find((view) => view.class === 'bench')!;
  return { x, y, w, h };
};
const spot = ({ x, y, w, h }: CanvasPart) => ({ x, y, w, h });

/** Every window of the workbench with its place, by what it shows. */
const windows = (items: CanvasItem[]) =>
  items.flatMap((item) => [
    [item.title, at(item)] as const,
    ...(item.parts ?? [])
      .filter((part) => !part.away)
      .map((part) => [part.title, spot(part)] as const),
  ]);

const covering = (items: CanvasItem[]) => {
  const all = windows(items);
  return all.flatMap(([name, a], index) =>
    all
      .slice(index + 1)
      .filter(
        ([, b]) =>
          a.x! < b.x! + b.w! && b.x! < a.x! + a.w! && a.y! < b.y! + b.h! && b.y! < a.y! + a.h!,
      )
      .map(([other]) => `${name} and ${other}`),
  );
};

test('a question lies there with its parts, which have names and letters but no number', () => {
  const { page, bench, lying, drafts } = home();
  const id = page();
  bench({ action: 'open', ref: id });
  const [question] = lying();
  expect(question!.title).toBe('Which start page do we take?');
  expect(question!.parts).toMatchObject([
    { part: drafts[0], title: 'Draft A', letter: 'A', away: false },
    { part: drafts[1], title: 'Draft B', letter: 'B', away: false },
  ]);
  expect(at(question!)).toEqual({ x: 0, y: 0, w: 2400, h: 2200 });
  expect(question!.parts!.map(spot)).toEqual([
    { x: 2400, y: 0, w: 3600, h: 5400 },
    { x: 6000, y: 0, w: 3600, h: 5400 },
  ]);
});

test('what is laid beside takes a gap, and nothing else moves', () => {
  const { page, bench, lying, text, drafts } = home();
  bench({ action: 'open', ref: page() });
  const before = windows(lying());
  const poster = text('Poster');
  bench({ action: 'open', ref: poster });
  expect(windows(lying()).filter(([name]) => name !== 'Poster')).toEqual(before);
  expect(covering(lying())).toEqual([]);
  // A part of the question is there once: its own item adds no second window.
  bench({ action: 'open', ref: drafts[0]! });
  expect(lying().map(({ title }) => title)).toEqual(['Which start page do we take?', 'Poster']);
});

test('the next question replaces the one before, which comes back as it was arranged', () => {
  const { page, put, bench, lying, of, text, drafts, number } = home();
  const first = page();
  const second = put('stand', { question: 'Which stand?' });
  bench({ action: 'open', ref: first });
  const note = text('Note');
  bench({ action: 'open', ref: note });
  bench({ action: 'move', item: number(first), part: drafts[0]!, x: 100, y: 300 });
  bench({ action: 'close', item: number(first), part: drafts[1]! });
  const arranged = windows([of(first)]);
  bench({ action: 'open', ref: second });
  expect(lying().map(({ title }) => title)).toEqual(['Which stand?', 'Note']);
  bench({ action: 'open', item: number(first) });
  expect(windows([of(first)])).toEqual(arranged);
  expect(of(first).parts![1]).toMatchObject({ away: true });
});

test('an answered question shows nowhere, and what was laid beside it stays', () => {
  const { page, bench, lying, answer, text, item } = home();
  const id = page();
  bench({ action: 'open', ref: id });
  bench({ action: 'open', ref: text('Note') });
  answer(id);
  expect(lying().map(({ title }) => title)).toEqual(['Note']);
  expect(item(id)).toMatchObject({ settled: true });
  expect(() => bench({ action: 'open', ref: id })).toThrow('is answered');
});

test('closing clears the workbench only, and the canvas keeps what lies there', () => {
  const { bench, lying, text, run, item, number } = home();
  const ref = text('Note');
  run({ action: 'open', ref }, user);
  bench({ action: 'open', ref });
  bench({ action: 'close', item: number(ref) });
  expect(lying()).toEqual([]);
  expect(item(ref)).toMatchObject({ on_canvas: true });
  // Closed on the canvas while it lies on the workbench, it keeps its number and window there.
  bench({ action: 'open', ref });
  const held = number(ref);
  run({ action: 'close', item: held }, user);
  expect(lying()).toMatchObject([{ number: held }]);
  expect(item(ref)).toMatchObject({ on_canvas: false });
});

test('a window goes where it is put, fills a zone, and goes back', () => {
  const { bench, of, text, number } = home();
  const ref = text('Note');
  bench({ action: 'open', ref, x: 1234, y: 567 });
  const note = number(ref);
  expect(at(of(ref))).toEqual({ x: 1234, y: 567, w: 2800, h: 3600 });
  bench({ action: 'resize', item: note, w: 3001, h: 2002 });
  expect(at(of(ref))).toMatchObject({ w: 3001, h: 2002 });
  const before = at(of(ref));
  bench({ action: 'tile', item: note, zone: 'right' });
  expect(at(of(ref))).toEqual({ x: 4800, y: 0, w: 4800, h: 5400 });
  bench({ action: 'tile', item: note, restore: true });
  expect(at(of(ref))).toEqual(before);
  bench({ action: 'move', item: note, edge: 'bottom' });
  expect(at(of(ref))).toMatchObject({ y: 5400 - 2002 });
  bench({ action: 'resize', item: note, w: 1, h: 1 });
  expect(at(of(ref))).toMatchObject({ w: 1200, h: 800 });
});

test('what a sender moves names it and can be taken back, apart from the canvas', () => {
  const { bench, of, text, number, run, item } = home();
  const ref = text('Note');
  run({ action: 'open', ref }, user);
  bench({ action: 'open', ref, x: 2000, y: 1000 });
  const note = number(ref);
  const before = at(of(ref));
  bench({ action: 'move', item: note, x: 100, y: 100 }, website);
  expect(of(ref).views.find((view) => view.class === 'bench')).toMatchObject({
    by: 'website-main',
  });
  // The canvas takes back its own last step and leaves the workbench.
  const onDesk = item(ref);
  run({ action: 'move', item: note, x: 40, y: 20 }, user);
  run({ action: 'undo' }, user);
  expect(item(ref).views[0]).toEqual(onDesk.views[0]);
  expect(at(of(ref))).toMatchObject({ x: 100, y: 100 });
  bench({ action: 'undo', by: 'website-main' });
  expect(at(of(ref))).toEqual(before);
  expect(of(ref).views.find((view) => view.class === 'bench')).not.toHaveProperty('by');
  bench({ action: 'redo' });
  expect(at(of(ref))).toMatchObject({ x: 100, y: 100 });
});

test('beside a neighbor without a gap, the row makes room, and only that row', () => {
  const { page, bench, of, drafts, text, number } = home();
  const id = page();
  bench({ action: 'open', ref: id });
  const next = text('Draft A, new');
  bench({ action: 'open', ref: next, beside: number(drafts[0]!) }, website);
  expect(
    of(id)
      .parts!.map(spot)
      .map(({ x, w }) => [x, w]),
  ).toEqual([
    [2400, 2400],
    [7200, 2400],
  ]);
  expect(at(of(next))).toEqual({ x: 4800, y: 0, w: 2400, h: 5400 });
  expect(at(of(id))).toEqual({ x: 0, y: 0, w: 2400, h: 2200 });
});

test('a changed question gets a window for what it gained, and tidy arranges all', () => {
  const { put, bench, of, text, number, lying, drafts } = home();
  const id = put('plan', { question: 'Go?', refs: [drafts[0]!] });
  bench({ action: 'open', ref: id });
  put('plan', { question: 'Go now?', refs: [drafts[0]!, drafts[1]!] });
  expect(of(id).parts!.map(({ title }) => title)).toEqual(['Draft A', 'Draft B']);
  bench({ action: 'move', item: number(id), x: 5000, y: 3000 });
  bench({ action: 'open', ref: text('Note') });
  bench({ action: 'tidy' });
  expect(at(of(id))).toEqual({ x: 0, y: 0, w: 2400, h: 2200 });
  expect(covering(lying())).toEqual([]);
});

test('only what arranges the surface works there', () => {
  const { bench, text, number } = home();
  const ref = text('Note');
  bench({ action: 'open', ref });
  expect(() => bench({ action: 'fold', items: [number(ref)] })).toThrow(
    'fold is not available on the workbench',
  );
  expect(() => bench({ action: 'focus', item: number(ref) })).toThrow('not available');
  expect(() => bench({ action: 'move', item: number(ref), part: 'facts', x: 1 })).toThrow(
    'has no part facts',
  );
  bench({ action: 'close', item: number(ref) });
  expect(() => bench({ action: 'raise', item: number(ref) })).toThrow('not on the workbench');
  expect(bench({ action: 'list', since: 0 }, agent).items.map((one) => one.ref)).toEqual([ref]);
});

test('a question comes back as it lay, also when nobody arranged it', () => {
  const { page, put, bench, of, text } = home();
  const first = page();
  const second = put('stand');
  bench({ action: 'open', ref: first });
  const laid = windows([of(first)]);
  bench({ action: 'open', ref: second });
  bench({ action: 'open', ref: text('Note') });
  bench({ action: 'open', ref: first });
  expect(windows([of(first)])).toEqual(laid);
});

test('what was laid there by hand stays when a question refers to it, and shows once', () => {
  const { page, put, bench, lying, of, drafts, number } = home();
  bench({ action: 'open', ref: drafts[0]!, x: 1234, y: 567 });
  const first = page();
  bench({ action: 'open', ref: first });
  expect(at(of(drafts[0]!))).toMatchObject({ x: 1234, y: 567 });
  // It is named among the parts, with its number and its one place.
  expect(of(first).parts![0]).toMatchObject({ title: 'Draft A', number: number(drafts[0]!) });
  bench({ action: 'open', ref: put('stand') });
  expect(at(of(drafts[0]!))).toMatchObject({ x: 1234, y: 567 });
  // Closed, it does not come back as the part that it stood for.
  bench({ action: 'open', item: number(first) });
  bench({ action: 'close', item: number(drafts[0]!) });
  expect(lying().map(({ ref }) => ref)).toEqual([first]);
  expect(
    of(first)
      .parts!.filter((part) => !part.away)
      .map(({ title }) => title),
  ).toEqual(['Draft B']);
});

test('a window placed by hand comes back there, also when something lies there now', () => {
  const { bench, of, text, number } = home();
  const [first, second] = [text('A'), text('B')];
  bench({ action: 'open', ref: first, x: 0, y: 0 });
  bench({ action: 'close', item: number(first) });
  bench({ action: 'open', ref: second, x: 0, y: 0 });
  bench({ action: 'open', ref: first });
  expect(at(of(first))).toMatchObject({ x: 0, y: 0 });
});

test('a question keeps its arrangement when the canvas closes it', () => {
  const { page, put, bench, of, run, number, drafts } = home();
  const first = page();
  run({ action: 'open', ref: first }, user);
  bench({ action: 'open', ref: first });
  const held = number(first);
  bench({ action: 'move', item: held, part: drafts[0]!, x: 100, y: 300 });
  const arranged = windows([of(first)]);
  bench({ action: 'open', ref: put('stand') });
  run({ action: 'close', item: held }, user);
  bench({ action: 'open', item: held });
  expect(windows([of(first)])).toEqual(arranged);
});

test('a part moves next to another window, and its step is taken back alone', () => {
  const { page, bench, of, text, number, drafts } = home();
  const id = page();
  bench({ action: 'open', ref: id });
  const note = text('Note');
  bench({ action: 'open', ref: note });
  const held = number(id);
  bench({ action: 'resize', item: held, part: drafts[0]!, w: 2000, h: 1500 });
  const before = of(id).parts!.map(spot);
  bench({ action: 'move', item: held, part: drafts[0]!, beside: number(note) }, website);
  const moved = of(id).parts![0]!;
  expect(moved.by).toBe('website-main');
  expect(spot(moved)).not.toEqual(before[0]);
  bench({ action: 'raise', item: held, part: drafts[0]!, over: number(note) });
  bench({ action: 'undo', by: 'website-main' });
  expect(of(id).parts!.map(spot)).toEqual(before);
  bench({ action: 'redo' });
  expect(of(id).parts![0]).toMatchObject({ ...spot(moved), by: 'website-main' });
  expect(of(id).parts![1]).not.toHaveProperty('by');
});

test('a file that a question rests on is named by its file name', () => {
  const { store, put, bench, of } = home();
  const file = `upl_${'1'.padStart(26, '0')}`;
  const budget = {
    name: 'Budget.pdf',
    mediaType: 'application/pdf',
    size: 1,
    principal: 'local',
    sender: 'local',
  };
  store.workspace.followBasisFiles((id) => (id === file ? budget : undefined));
  const id = put('offer', { refs: [file] });
  bench({ action: 'open', ref: id });
  expect(of(id).parts).toMatchObject([{ part: file, title: 'Budget.pdf' }]);
});

test('a sheet that a question rests on brings its files as parts of their own', () => {
  const { store, put, bench, of } = home();
  const file = `upl_${'2'.padStart(26, '0')}`;
  const sheet = store.workspace.documents.put(
    '/project',
    { title: 'Offer', text: 'Terms', refs: [file], basis: true },
    author,
  ).document.id;
  const id = put('offer', { refs: [sheet] });
  bench({ action: 'open', ref: id });
  expect(of(id).parts).toMatchObject([
    { part: sheet, title: 'Offer' },
    { part: file, title: 'Attachment' },
  ]);
});

test('the commands say what they miss', () => {
  const { bench, text, number } = home();
  const ref = text('Note');
  bench({ action: 'open', ref });
  const item = number(ref);
  const refused = (command: Partial<CanvasCommand>) => {
    try {
      bench(command);
    } catch (error) {
      return (error as Error).message;
    }
    return 'taken';
  };
  expect(
    [
      { action: 'open' as const },
      { action: 'close' as const },
      { action: 'move' as const, item },
      { action: 'resize' as const, item },
      { action: 'resize' as const, item, w: 2000, scale: 2 },
      { action: 'tile' as const, item },
      { action: 'tile' as const, item, restore: true as const },
    ].map(refused),
  ).toEqual([
    'open needs item or ref',
    'close needs item, items or set',
    'move needs x or y, an edge or beside',
    'resize needs one of w and h, scale or fit',
    'resize needs one of w and h, scale or fit',
    'tile needs one of zone and restore',
    `Item ${item} has no size from before tiling`,
  ]);
});

test('size, zone, layer, text size and several closings work as on the canvas', () => {
  const { bench, run, of, text, number, lying } = home();
  const [a, b] = [text('A'), text('B')];
  bench({ action: 'open', ref: a, x: 0, y: 0 });
  bench({ action: 'open', ref: b, x: 0, y: 0 });
  const [first, second] = [number(a), number(b)];
  expect(of(a).covered_by).toBe(second);
  bench({ action: 'raise', item: first, over: second });
  expect(of(b).covered_by).toBe(first);
  bench({ action: 'lower', item: first, under: second });
  expect(of(a).covered_by).toBe(second);
  bench({ action: 'lower', item: second });
  expect(of(b).covered_by).toBe(first);
  bench({ action: 'resize', item: first, scale: 0.5 });
  expect(at(of(a))).toMatchObject({ w: 1400, h: 1800 });
  bench({ action: 'resize', item: first, fit: 900 });
  expect(at(of(a))).toMatchObject({ w: 1400, h: 900 });
  bench({ action: 'tile', item: first, zone: 'center' });
  expect(at(of(a))).toEqual({ x: 4100, y: 2250, w: 1400, h: 900 });
  bench({ action: 'move', item: first, x: 100 });
  expect(at(of(a))).toMatchObject({ x: 100, y: 2250 });
  bench({ action: 'move', item: first, beside: second });
  expect(at(of(a))).toMatchObject({ x: at(of(b)).w, y: 0 });
  bench({ action: 'zoom', item: first, step: 1 });
  expect(of(a).views.find((view) => view.class === 'bench')).toMatchObject({ zoom: 110 });
  run({ action: 'open', ref: a }, user);
  run({ action: 'open', ref: b }, user);
  run({ action: 'group', items: [first, second], name: 'pair' }, user);
  bench({ action: 'close', set: 'pair' });
  expect(lying()).toEqual([]);
});

test('without a gap, what nobody placed makes room and what somebody placed does not', () => {
  const { bench, of, text, number, lying } = home();
  const full = (title: string) => {
    const ref = text(title);
    bench({ action: 'open', ref, x: 0, y: 0 });
    bench({ action: 'resize', item: number(ref), w: 9600, h: 5400 });
    return ref;
  };
  const wall = full('Wall');
  // Beside a window that somebody placed, the new one lies in front of it.
  const note = text('Note');
  bench({ action: 'open', ref: note, beside: number(wall) });
  expect(at(of(wall))).toEqual({ x: 0, y: 0, w: 9600, h: 5400 });
  expect(of(wall).covered_by).toBe(number(note));
  bench({ action: 'close', item: number(note) });
  // Without anything that may narrow, it lies in front as well.
  const other = text('Other');
  bench({ action: 'open', ref: other });
  expect(at(of(wall))).toEqual({ x: 0, y: 0, w: 9600, h: 5400 });
  expect(lying().map(({ title }) => title)).toEqual(['Wall', 'Other']);
});

test('a question finds room by arranging anew only what nobody placed', () => {
  const { page, bench, of, text, number } = home();
  const placed = text('Placed');
  bench({ action: 'open', ref: placed, x: 0, y: 0 });
  bench({ action: 'resize', item: number(placed), w: 3000, h: 5400 });
  const loose = text('Loose');
  bench({ action: 'open', ref: loose });
  const id = page();
  bench({ action: 'open', ref: id });
  expect(at(of(placed))).toEqual({ x: 0, y: 0, w: 3000, h: 5400 });
  expect(at(of(id)).x).toBeGreaterThanOrEqual(3000);
  expect(at(of(loose)).x).toBeGreaterThanOrEqual(3000);
});

test('a part that was put away comes back with open, also where the command says', () => {
  const { page, bench, of, drafts, number } = home();
  const id = page();
  bench({ action: 'open', ref: id });
  const item = number(id);
  bench({ action: 'close', item, part: drafts[0]! });
  expect(of(id).parts![0]).toMatchObject({ away: true });
  bench({ action: 'open', item, part: drafts[0]! });
  expect(of(id).parts![0]).toMatchObject({ away: false, x: 2400 });
  bench({ action: 'close', item: number(drafts[0]!) });
  bench({ action: 'open', item: number(drafts[0]!), x: 100, y: 200 });
  expect(of(id).parts![0]).toMatchObject({ away: false, x: 100, y: 0 });
});

test('beside a neighbor with free room the new window stands there', () => {
  const { bench, of, text, number } = home();
  const first = text('A');
  bench({ action: 'open', ref: first, x: 0, y: 0 });
  const second = text('B');
  bench({ action: 'open', ref: second, beside: number(first) });
  expect(at(of(second))).toEqual({ x: 2800, y: 0, w: 2800, h: 3600 });
});

test('of several windows that nobody placed the largest one makes room', () => {
  const { page, bench, of, text, number, lying } = home();
  const id = page();
  bench({ action: 'open', ref: id });
  const [a, b] = [text('A'), text('B')];
  bench({ action: 'open', ref: a });
  bench({ action: 'open', ref: b });
  expect(covering(lying())).toEqual([]);
  expect(at(of(id))).toEqual({ x: 0, y: 0, w: 2400, h: 2200 });
  expect(at(of(b)).w).toBeLessThan(3600);
  bench({ action: 'close', item: number(a) });
  // Two windows over a third: the one in front covers it.
  const [c, d] = [text('C'), text('D')];
  bench({ action: 'open', ref: c, x: 0, y: 2200 });
  bench({ action: 'open', ref: d, x: 0, y: 2200 });
  bench({ action: 'open', ref: a, x: 0, y: 2200 });
  expect(of(c).covered_by).toBe(number(a));
});

test('what stands for a part is named as that part, and takes its commands', () => {
  const { page, bench, of, drafts, number } = home();
  bench({ action: 'open', ref: drafts[0]! });
  const id = page();
  bench({ action: 'open', ref: id });
  const held = number(drafts[0]!);
  expect(of(id).parts![0]).toMatchObject({ part: drafts[0], letter: 'A', number: held });
  bench({ action: 'move', item: number(id), part: drafts[0]!, x: 100, y: 0 });
  expect(at(of(drafts[0]!))).toMatchObject({ x: 100, y: 0 });
  bench({ action: 'open', item: number(id), part: drafts[0]! });
  expect(bench({}).items).toHaveLength(2);
});

test('a part can be brought back beside another window', () => {
  const { page, bench, of, drafts, number, text } = home();
  const id = page();
  bench({ action: 'open', ref: id });
  const note = text('Note');
  bench({ action: 'open', ref: note });
  const item = number(id);
  bench({ action: 'resize', item, part: drafts[1]!, w: 2000, h: 1500 });
  bench({ action: 'close', item, part: drafts[0]! });
  bench({ action: 'open', item, part: drafts[0]!, beside: number(note) });
  expect(of(id).parts![0]).toMatchObject({ away: false });
  expect(of(id).parts![0]!.y).toBe(at(of(note)).y!);
  expect(of(id).parts![0]!.x).toBe(at(of(note)).w!);
});

test('a question that waits again is back as it lay, and what was put away stays away', () => {
  const { page, bench, of, answer, drafts, number, store } = home();
  const id = page();
  bench({ action: 'open', ref: id });
  bench({ action: 'close', item: number(id), part: drafts[1]! });
  const laid = windows([of(id)]);
  answer(id);
  expect(bench({}).items).toEqual([]);
  const decision = store.workspace.decisions.get('/project', id, author);
  const report = { kind: 'rejected' as const, revision: decision.revision, text: 'Again' };
  store.workspace.decisions.report(
    '/project',
    id,
    { ...report, entry: decision.answer!.seq },
    author,
  );
  // What came back with it, such as the reply of the rejection, takes a gap of its own.
  const now = windows([of(id)]);
  for (const window of laid) expect(now).toContainEqual(window);
  expect(of(id).parts!.find(({ title }) => title === 'Draft B')).toMatchObject({ away: true });
});

test('a question with nothing beside it keeps its place when the canvas closes it', () => {
  const { put, bench, of, run, number } = home();
  const first = put('stand');
  run({ action: 'open', ref: first }, user);
  bench({ action: 'open', ref: first });
  const held = number(first);
  bench({ action: 'move', item: held, x: 1234, y: 567 });
  bench({ action: 'open', ref: put('tiles') });
  run({ action: 'close', item: held }, user);
  bench({ action: 'open', item: held });
  expect(at(of(first))).toMatchObject({ x: 1234, y: 567 });
});

test('a sheet that was laid there stays when a question names it', () => {
  const { store, put, bench, of } = home();
  const sheet = store.workspace.documents.put('/project', { title: 'Offer', text: 'Terms' }, author)
    .document.id;
  bench({ action: 'open', ref: sheet, x: 1234, y: 567 });
  const id = put('offer', { refs: [sheet] });
  bench({ action: 'open', ref: id });
  expect(at(of(sheet))).toMatchObject({ x: 1234, y: 567 });
});

test('taking back what brought an item to the canvas leaves it on the workbench', () => {
  const { store, bench, run, of } = home();
  // A sheet that only shows what a question rests on gets no item by itself.
  const sheet = store.workspace.documents.put(
    '/project',
    { title: 'Offer', text: 'Terms', basis: true },
    author,
  ).document.id;
  run({ action: 'open', ref: sheet }, user);
  bench({ action: 'open', ref: sheet });
  run({ action: 'undo' }, user);
  expect(of(sheet)).toMatchObject({ on_canvas: false });
});
