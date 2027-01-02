import {
  parseArtifactChange,
  parseArtifactCreate,
  parseArtifactLookup,
  parseArtifactOpen,
  parseArtifactRead,
} from '@ovh/core';
import type { Artifact } from '@ovh/core/contracts';
import { artifactMissing, type ArtifactSender, type ClientArtifacts } from './artifact-client';
import { McpError, complete, object } from './mcp-task';

export function reply(value: object, isError = false): Record<string, unknown> {
  return complete({
    content: [{ type: 'text', text: JSON.stringify(value) }],
    structuredContent: value,
    isError,
  });
}

const missing = () => reply({ code: 'not_found', error: artifactMissing }, true);

function view({ id, state, data }: Artifact) {
  const { title, text, revision, changedBy, updatedAt, file } = data;
  return {
    artifact_id: id,
    title,
    text,
    state,
    revision,
    changed_by: changedBy,
    updated_at: updatedAt,
    ...(file && { file_id: file.id, name: file.name, media_type: file.mediaType }),
  };
}

/** A file adds one page of its document to the summary. */
function read(artifacts: ClientArtifacts, args: Record<string, unknown>) {
  const { artifact_id: id, offset = 0 } = parseArtifactRead(args);
  const found = artifacts.read(id);
  if (!found) return missing();
  if (!found.data.file) return reply(view(found));
  const { text, nextOffset } = artifacts.document(found, offset);
  return reply({ ...view(found), document: text, next_offset: nextOffset });
}

export function withKey(args: Record<string, unknown>, key: string) {
  if (!key) return args;
  if (args['idempotency_key'] !== undefined && args['idempotency_key'] !== key)
    throw new McpError(-32602, 'Idempotency keys differ');
  return { ...args, idempotency_key: key };
}

function edit(artifacts: ClientArtifacts, args: Record<string, unknown>, sender: ArtifactSender) {
  const { artifact_id: named, ...change } = args;
  const id = parseArtifactLookup({ artifact_id: named }).artifact_id;
  const result = artifacts.change(sender, id, parseArtifactChange(change));
  if (!result) return missing();
  if ('refusal' in result) {
    const { artifact, ...problem } = result.refusal;
    return reply({ ...problem, ...view(artifact) }, true);
  }
  return reply({ artifact_id: id, revision: result.revision, state: result.artifact.state });
}

function open(artifacts: ClientArtifacts, args: Record<string, unknown>) {
  const { artifact_id: named, ...wanted } = args;
  const id = parseArtifactLookup({ artifact_id: named }).artifact_id;
  const opened = artifacts.open(id, parseArtifactOpen(wanted));
  return opened ? reply(opened) : missing();
}

export const artifactToolName = (name: unknown): boolean =>
  typeof name === 'string' && name.startsWith('artifact_');

export function callArtifactTool(
  artifacts: ClientArtifacts,
  params: Record<string, unknown>,
  context: { sender: ArtifactSender; key: string },
): Record<string, unknown> {
  const args = object(params['arguments']);
  switch (params['name']) {
    case 'artifact_create': {
      const input = parseArtifactCreate(withKey(args, context.key));
      const { id, revision } = artifacts.create(context.sender, input);
      const { state, sessionId } = artifacts.read(id)!;
      const conversation = sessionId.replace(/^ses_/, 'conv_');
      return reply({ artifact_id: id, revision, state, conversation_id: conversation });
    }
    case 'artifact_read':
      return read(artifacts, args);
    case 'artifact_open':
      return open(artifacts, args);
    case 'artifact_edit':
      return edit(artifacts, withKey(args, context.key), context.sender);
    case 'artifact_delete': {
      const id = parseArtifactLookup(args).artifact_id;
      return artifacts.remove(id) ? reply({ artifact_id: id, state: 'deleted' }) : missing();
    }
    default:
      throw new McpError(-32602, 'Unknown tool');
  }
}
