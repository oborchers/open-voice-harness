import { expect, test } from 'bun:test';
import type { JsonValue } from '@ovh/core/contracts';
import { acpReturnedFile, readAcpFrame } from '../../packages/core/src/agent-task/result-file';
import { initializeSchema } from '../../packages/core/src/sqlite-schema';
import { database } from './helpers';

function returnedResource(resource: JsonValue) {
  return acpReturnedFile({
    phase: 'turn',
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'resource', resource } },
  });
}

test('only an embedded agent resource with a known source and content becomes a file', () => {
  expect(returnedResource({ text: 'No source' })).toBeUndefined();
  expect(returnedResource({ uri: 'fixture:///memo.txt', blob: 'incorrect' })).toBeUndefined();
  expect(returnedResource({ uri: 'fixture:///memo.txt' })).toBeUndefined();
  expect(returnedResource({ uri: 'fixture:///memo.txt', text: '' })).toEqual({
    name: 'memo.txt',
    mediaType: 'text/plain',
    text: '',
  });
  expect(returnedResource({ uri: 'fixture:///folder/', blob: 'YQ==' })).toEqual({
    name: 'Agent resource',
    mediaType: 'application/octet-stream',
    base64: 'YQ==',
  });
});

test('an incomplete agent journal record cannot supply partial file bytes', () => {
  const db = database();
  try {
    initializeSchema(db);
    expect(() => readAcpFrame(db, { taskId: `task_${'1'.repeat(26)}`, start: 5, end: 15 })).toThrow(
      'Incomplete agent output record',
    );
  } finally {
    db.close();
  }
});
