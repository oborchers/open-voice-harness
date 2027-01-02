import { expect, test } from 'bun:test';
import type { Artifact, ArtifactCreate } from '@ovh/core/contracts';
import type { ClientArtifacts } from '../../packages/server/src/ingress/artifact-client';
import {
  artifactToolName,
  callArtifactTool,
} from '../../packages/server/src/ingress/mcp-artifacts';

const artifactId = 'art_00000000000000000000000001' as Artifact['id'];
const sessionId = 'ses_00000000000000000000000001' as Artifact['sessionId'];
const sender = { principal: 'token:1', name: 'content-agent' };
const create = {
  conversation_id: 'conv_00000000000000000000000001',
  title: 'Draft',
  text: 'Wording',
};

function setup() {
  const created: ArtifactCreate[] = [];
  const artifacts: ClientArtifacts = {
    create: (_, input) => {
      created.push(input);
      return { id: artifactId, revision: 1 };
    },
    read: () => ({ id: artifactId, state: 'open', sessionId }) as Artifact,
    change: () => undefined,
    document: () => ({ text: '', nextOffset: null }),
    remove: (id) => id === artifactId,
    start: () => ({ id: artifactId, sessionId }) as Artifact,
    open: () => undefined,
  };
  const call = (name: string, args: unknown, key = '') =>
    callArtifactTool(artifacts, { name, arguments: args }, { sender, key });
  return { created, call };
}

test('the Idempotency-Key header names the key of a call that has none', () => {
  const { created, call } = setup();
  expect(call('artifact_create', create, 'header')).toMatchObject({
    structuredContent: { conversation_id: create.conversation_id },
  });
  call('artifact_create', { ...create, idempotency_key: 'body' });
  call('artifact_create', { ...create, idempotency_key: 'same' }, 'same');
  call('artifact_create', create);
  expect(created.map((input) => input.idempotency_key)).toEqual([
    'header',
    'body',
    'same',
    undefined,
  ]);
  expect(() => call('artifact_create', { ...create, idempotency_key: 'body' }, 'header')).toThrow(
    'Idempotency keys differ',
  );
});

test('a delete names the removed text, and an unknown one is not found', () => {
  const { call } = setup();
  expect(call('artifact_delete', { artifact_id: artifactId })).toMatchObject({
    structuredContent: { artifact_id: artifactId, state: 'deleted' },
    isError: false,
  });
  const unknown = call('artifact_delete', { artifact_id: `art_${'0'.repeat(26)}` });
  expect(unknown).toMatchObject({ structuredContent: { code: 'not_found' }, isError: true });
});

test('only the four artifact tools exist, and arguments are checked', () => {
  const { call } = setup();
  expect([artifactToolName('artifact_create'), artifactToolName(undefined)]).toEqual([true, false]);
  expect(() => call('artifact_remove', {})).toThrow('Unknown tool');
  expect(() => call('artifact_create', {})).toThrow('missing required field "title"');
  expect(() => call('artifact_read', undefined)).toThrow();
});
