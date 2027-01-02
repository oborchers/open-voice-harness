import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { effectiveConfig, taskText } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { AttachmentPolicy } from '@ovh/core/contracts';
import { promptContent } from '../../packages/agents/src/acp-prompt';
import { mediaTypeOf } from '../../apps/web/state/attachments';
import { AttachmentFiles } from '../../packages/server/src/platform/attachments';

const session = parseId('ses', `ses_${'1'.repeat(26)}`);
const bytes = Buffer.from([0, 1, 2, 250, 255]);
const data = bytes.toString('base64');

function files(policy: AttachmentPolicy) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-types-'));
  return {
    store: new AttachmentFiles(root, policy),
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}
const defaults = () => effectiveConfig([], false).values.profile.attachments!;

test('office files, archives and HEIC are stored as they are and reach an agent unchanged', () => {
  const f = files(defaults());
  try {
    for (const name of ['a.doc', 'a.docx', 'a.xlsx', 'a.pptx', 'a.zip', 'a.heic', 'a.unknown']) {
      const mediaType = mediaTypeOf(name, '');
      const stored = f.store.upload(session, { name, mediaType, data });
      // Only an image that a browser and a model show is one; HEIC stays a downloadable file.
      expect(stored.kind).toBe('file');
      const download = f.store.download(session, stored.id);
      expect('bytes' in download && Buffer.from(download.bytes)).toEqual(bytes);
      const { attachment, data: read } = f.store.source(session, stored.id);
      const blocks = promptContent({
        prompt: taskText('Open it'),
        attachments: [{ attachment, data: read, external: {} as never }],
      } as never);
      expect(blocks.at(-1)).toEqual({
        type: 'resource',
        resource: { uri: `ovh:${stored.id}`, mimeType: mediaType, blob: data },
      });
    }
  } finally {
    f.done();
  }
});

test('a type list that the user set still applies', () => {
  const f = files({ ...defaults(), mediaTypes: ['image/png'] });
  try {
    expect(() =>
      f.store.upload(session, { name: 'a.zip', mediaType: 'application/zip', data }),
    ).toThrow('Attachment media type is not allowed');
  } finally {
    f.done();
  }
});

test('without a list, a type that is no type/subtype is still refused', () => {
  const f = files(defaults());
  try {
    expect(() =>
      f.store.upload(session, { name: 'a', mediaType: 'text/plain\r\nX: y', data }),
    ).toThrow('Attachment media type is not allowed');
  } finally {
    f.done();
  }
});
