import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractResultImages } from '@ovh/core';
import type { AttachmentPolicy, SessionId, TranscriptAttachment } from '@ovh/core/contracts';
import { AttachmentFiles } from '../../packages/server/src/platform/attachments';
import { png, svg } from '../fixtures/images';

const stored: TranscriptAttachment = { kind: 'image', reference: 'ref', mediaType: 'image/png' };
const note =
  'Image (image/png) shown to the user in this conversation: ref. The image data is not included.';

test('an object with data of its own keeps its fields and loses only the image bytes', () => {
  const asset = { type: 'image', data: 'QUJD', id: 'asset-1' };
  const { value, attachments } = extractResultImages({ structuredContent: asset }, () => stored);
  expect(value).toEqual({ structuredContent: { type: 'image', data: note, id: 'asset-1' } });
  expect(attachments).toEqual([stored]);
});

test('content blocks become notes, bare copies follow and embedded image resources count', () => {
  const kept: string[] = [];
  const result = {
    content: [
      { type: 'resource', resource: { uri: 'file:///a', mimeType: 'image/png', blob: 'QUJD' } },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'REVG' } },
    ],
    copy: 'QUJD',
  };
  const { value } = extractResultImages(result, (data) => {
    kept.push(data);
    return stored;
  });
  const block = { type: 'text', text: note, resultImage: true };
  expect(value).toEqual({ content: [block, block], copy: note });
  expect(kept).toEqual(['QUJD', 'REVG']);
});

test('a result without images is returned unchanged', () => {
  const result = { content: [{ type: 'text', text: 'QUJD' }] };
  expect(extractResultImages(result, () => stored).value).toBe(result);
});

const session = 'ses_01HZX3QY8K9V6M2N4P5R7S8T9W' as SessionId;

function keep(data: string, policy: Partial<AttachmentPolicy> = {}, blocked = false) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-result-images-'));
  // A file where the folder belongs makes every write fail.
  if (blocked) writeFileSync(join(root, session), '');
  const files = new AttachmentFiles(root, {
    maxBytes: 1024,
    maxPerMessage: 10,
    mediaTypes: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
    ...policy,
  });
  try {
    return files.keepImage(session, data);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test.each([
  ['image/png', '89504e470d0a1a0a00'],
  ['image/jpeg', 'ffd8ffe000'],
  ['image/gif', '474946383761'],
  ['image/gif', '474946383961'],
  ['image/webp', '524946460000000057454250'],
])('the bytes decide that data is %s', (mediaType, hex) => {
  const data = Buffer.from(hex, 'hex').toString('base64');
  expect(keep(data)).toMatchObject({ kind: 'image', mediaType });
});

test.each([svg, 'not base64!', Buffer.from('524946460000000057415645', 'hex').toString('base64')])(
  'other data is not stored as an image',
  (data) => {
    expect(keep(data)).toMatchObject({
      kind: 'file',
      problem: 'Image not shown: the data is not a PNG, JPEG, GIF or WebP image.',
    });
  },
);

test('line breaks in base64 are accepted', () => {
  expect(keep(`${png.slice(0, 20)}\n${png.slice(20)}`).kind).toBe('image');
});

test('the upload limit and the profile media types apply', () => {
  const limit = 'Image not shown: it is larger than the 16 byte upload limit.';
  expect(keep(png, { maxBytes: 16 }).problem).toBe(limit);
  expect(keep('A'.repeat(64), { maxBytes: 16 }).problem).toBe(limit);
  expect(keep(png, { maxBytes: 1048576, mediaTypes: ['image/jpeg'] }).problem).toBe(
    'Image not shown: this profile does not accept image/png files.',
  );
  expect(keep('A'.repeat(3_000_000), { maxBytes: 1048576 }).problem).toContain('1 MB');
});

test('a failed write is reported in place of the image', () => {
  expect(keep(png, {}, true).problem).toBe('Image not shown: it could not be saved.');
});
