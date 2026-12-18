import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseId } from '@ovh/core/contracts';
import type { AttachmentPolicy, SessionId, TranscriptAttachment } from '@ovh/core/contracts';
import { AttachmentFiles } from '../../packages/server/src/platform/attachments';
import {
  attachmentLimit,
  attachmentsKey,
  DiagnosticContext,
} from '../../packages/tools/src/mcp-diagnostic-context';
import { harness } from './helpers';

const call = 'call_01HZX3QY8K9V6M2N4P5R7S8T9W';
const entry = (index: number) => ({
  id: parseId('upl', `upl_${String(index).padStart(26, '0')}`),
  name: `shot-${index}.png`,
  mediaType: 'image/png',
  size: 4,
  path: `/home/.ovh/state/attachments/ses/upl_${index}`,
});

test('the diagnostic context lists attachments by reference and caps them at ten', () => {
  const context = new DiagnosticContext();
  expect(context.attempt(call, undefined, []).meta).not.toHaveProperty([attachmentsKey]);
  const many = Array.from({ length: 12 }, (_, index) => entry(index));
  const listed = context.attempt(call, undefined, many).meta[attachmentsKey];
  expect(listed).toEqual(many.slice(-attachmentLimit));
});

function files() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-forward-'));
  const policy: AttachmentPolicy = { maxBytes: 1024, maxPerMessage: 10, mediaTypes: ['image/png'] };
  const store = new AttachmentFiles(root, policy);
  return { root, store, policy, done: () => rmSync(root, { recursive: true, force: true }) };
}
const session = 'ses_01HZX3QY8K9V6M2N4P5R7S8T9W' as SessionId;

test('forwarding keeps only readable uploads of this conversation, with absolute paths', () => {
  const f = files();
  try {
    const one = f.store.upload(session, {
      name: 'a.png',
      mediaType: 'image/png',
      data: 'AAECAw==',
    });
    const gone = f.store.upload(session, {
      name: 'b.png',
      mediaType: 'image/png',
      data: 'AAECAw==',
    });
    rmSync(join(f.root, session, gone.id));
    const other = f.store.upload('ses_01HZX3QY8K9V6M2N4P5R7S8T9X' as SessionId, {
      name: 'c.png',
      mediaType: 'image/png',
      data: 'AAECAw==',
    });
    const references: TranscriptAttachment[] = [
      { kind: 'image', reference: one.reference },
      { kind: 'image', reference: gone.reference },
      { kind: 'image', reference: other.reference },
      { kind: 'file', reference: 'https://example.test/x' },
    ];
    expect(f.store.forward(session, references)).toEqual([
      {
        id: one.id,
        name: 'a.png',
        mediaType: 'image/png',
        size: 4,
        path: join(f.root, session, one.id),
      },
    ]);
    // A replaced file, a symbolic link and a broken metadata file each lose only their own entry.
    const path = join(f.root, session, one.id);
    rmSync(path);
    const target = join(f.root, 'elsewhere');
    writeFileSync(target, 'abcd');
    symlinkSync(target, path);
    expect(f.store.forward(session, references)).toEqual([]);
    const long = f.store.upload(session, {
      name: `${'x'.repeat(199)}𐐀𐐀.png`,
      mediaType: 'image/png',
      data: 'AAECAw==',
    });
    const [listed] = f.store.forward(session, [{ kind: 'image', reference: long.reference }]);
    expect(listed!.name).toBe(`${'x'.repeat(199)}𐐀`);
    writeFileSync(join(f.root, session, `${long.id}.json`), '{');
    const fresh = new AttachmentFiles(f.root, f.policy);
    expect(fresh.forward(session, [{ kind: 'image', reference: long.reference }])).toEqual([]);
  } finally {
    f.done();
  }
});

test('only attachments after the last answer count, newest ten, oldest first', () => {
  const { store } = harness();
  const id = store.create('/test').id;
  const send = (role: 'user' | 'assistant', names: string[]) =>
    store.conversations.append(id, {
      role,
      origin: role === 'user' ? 'typed' : 'voice',
      hearing: role === 'user' ? 'received' : 'played',
      text: role,
      attachments: names.map((name) => ({ kind: 'image', reference: `/ref/${name}`, name })),
    });
  send('user', ['before']);
  send('assistant', []);
  send(
    'user',
    Array.from({ length: 7 }, (_, index) => `a${index}`),
  );
  send(
    'user',
    Array.from({ length: 7 }, (_, index) => `b${index}`),
  );
  const names = store.conversations.modelHistory.recentAttachments(id, 10).map(({ name }) => name);
  expect(names).toEqual([
    'a4',
    'a5',
    'a6',
    ...Array.from({ length: 7 }, (_, index) => `b${index}`),
  ]);
  send('assistant', []);
  expect(store.conversations.modelHistory.recentAttachments(id, 10)).toEqual([]);
});
