import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AttachmentId, SessionId } from '@ovh/core/contracts';
import { AttachmentFiles } from '../../packages/server/src/platform/attachments';

const root = mkdtempSync(join(tmpdir(), 'ovh-attachments-'));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const session = 'ses_00000000000000000000000001' as SessionId;
const id = 'upl_00000000000000000000000001' as AttachmentId;
const input = { name: 'photo.png', mediaType: 'image/png' };
const bytes = new Uint8Array([1, 2, 3]);

test('a failed or interrupted write leaves no stored file, and the same ID takes a retry', () => {
  const files = new AttachmentFiles(root, { maxBytes: 100, mediaTypes: ['image/png'] });
  const folder = join(root, session);
  // A folder in the way makes each of the two writes fail in turn.
  for (const blocked of [`${id}.json.tmp`, `${id}.json`]) {
    mkdirSync(join(folder, blocked), { recursive: true });
    expect(() => files.keep(session, id, input, bytes)).toThrow();
    expect(files.availability(session, id)).not.toBe('available');
    expect(readdirSync(folder).filter((name) => name !== blocked)).toEqual([]);
    rmSync(folder, { recursive: true });
  }
  // A process that stopped mid-write left the bytes and part of the metadata behind.
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, id), bytes.subarray(1));
  writeFileSync(join(folder, `${id}.json.tmp`), '{"id":');
  expect(files.keep(session, id, input, bytes).size).toBe(3);
  expect(readdirSync(folder).sort()).toEqual([id, `${id}.json`]);
  expect(files.download(session, id)).toMatchObject({ attachment: { size: 3 } });
});
