import { expect, test } from 'bun:test';
import { extractResultImages } from '@ovh/core';
import type { TranscriptAttachment } from '@ovh/core/contracts';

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
