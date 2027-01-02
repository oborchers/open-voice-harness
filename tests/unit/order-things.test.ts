/** What an order says about each kind of thing, so that its recipient can fetch the content. */
import { expect, test } from 'bun:test';
import { orderThing } from '../../packages/core/src/composition/order-things';
import type { ArtifactId, AttachmentId, DecisionEntry } from '@ovh/core/contracts';
import { canvas, user } from './canvas-helper';

const folder = '/project';
const author = { principal: 'other', name: 'other' };

test('a thing whose content is gone is named and nothing more', () => {
  const db = { query: () => ({ get: () => null, all: () => [] }) } as never;
  const ports = { db, record: () => undefined, file: () => undefined };
  const of = (ref: string) => orderThing(ports, folder, ref);
  expect(of('art_1')).toEqual({ artifact_id: 'art_1' as ArtifactId });
  for (const ref of ['upl_1', 'doc_1', 'dec_1', 'site#1']) expect(of(ref)).toEqual({});
});

test('each thing carries what its content is fetched by', () => {
  const { store, run, text } = canvas();
  const { decisions, documents, canvas: board } = store.workspace;
  const upload = `upl_${'1'.padStart(26, '0')}` as AttachmentId;
  const files = {
    name: 'Screenshot.png',
    mediaType: 'image/png',
    size: 4,
    principal: 'user',
    sender: 'user',
  };
  store.workspace.followBasisFiles((id) => (id === upload ? files : undefined));
  const draft = text('Draft');
  const page = `art_${'9'.padStart(26, '0')}` as ArtifactId;
  const file = { id: upload, name: 'page.html', mediaType: 'text/html', size: 9 };
  store.artifacts.create(store.create(folder).id, {
    id: page,
    title: 'Page',
    text: '',
    file,
    changedBy: { kind: 'client', name: 'planner' },
  });
  const question = decisions.put(folder, { key: 'a', question: 'Which one?' }, author).decision.id;
  const sheet = documents.put(folder, { title: 'Offer', text: 'Terms' }, author).document.id;
  for (const ref of [draft, page, upload, question, sheet]) run({ action: 'open', ref }, user);
  decisions.orders.setRecipients(folder, 'bridge', [{ name: 'website-main' }]);
  const numbers = board
    .run(folder, user, { action: 'list' })
    .items.filter((item) => [draft, page, upload, question, sheet].includes(item.ref as never))
    .map((item) => item.number!) as [number, ...number[]];
  board.run(folder, user, { action: 'send', items: numbers, to: 'website-main', text: 'All' });
  const [entry] = decisions.entries(folder, {}, { principal: 'bridge' }).entries as [DecisionEntry];
  const by = (ref: string) => entry.items!.find((item) => item.ref === ref);
  expect(by(draft)).toMatchObject({ artifact_id: draft });
  expect(by(draft)).not.toHaveProperty('file_id');
  expect(by(page)).toMatchObject({ artifact_id: page, file_id: upload, media_type: 'text/html' });
  expect(by(page)!.conversation_id).toStartWith('conv_');
  expect(by(upload)).toMatchObject({ file_id: upload, name: 'Screenshot.png', size: 4 });
  expect(by(question)).toMatchObject({ text: 'Which one?' });
  expect(by(sheet)).toMatchObject({ text: 'Terms' });
  expect(decisions.orders.grants(folder, 'bridge', { id: upload, owner: 'user' })).toBe(true);
  expect(decisions.orders.grants(folder, 'other', { id: upload, owner: 'user' })).toBe(false);
});
