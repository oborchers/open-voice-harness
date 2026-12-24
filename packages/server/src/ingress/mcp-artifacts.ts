import { parseArtifactChange, parseArtifactCreate, parseArtifactLookup } from '@ovh/core';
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
  const { title, text, revision, changedBy, updatedAt } = data;
  return {
    artifact_id: id,
    title,
    text,
    state,
    revision,
    changed_by: changedBy,
    updated_at: updatedAt,
  };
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
      return reply({ artifact_id: id, revision, state: artifacts.read(id)!.state });
    }
    case 'artifact_read': {
      const found = artifacts.read(parseArtifactLookup(args).artifact_id);
      return found ? reply(view(found)) : missing();
    }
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
