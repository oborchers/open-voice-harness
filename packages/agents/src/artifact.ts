import { parseId } from '@ovh/core/contracts';
import type { Artifact, ArtifactInput, JsonValue, ToolExecutionContext } from '@ovh/core/contracts';

/** The artifacts of one conversation. */
export interface ArtifactToolPorts {
  get(id: string): Artifact | undefined;
  create(input: { title: string; text: string }): Artifact;
  open(artifact: Artifact): Artifact;
  close(artifact: Artifact): Artifact;
  /** The complete text of a finished result, or undefined while there is none. */
  resultText(id: string): string | undefined;
}

function failed(code: string, error: string): JsonValue {
  return { status: 'failed', code, error };
}

function existing(
  ports: ArtifactToolPorts,
  id: string,
  work: (artifact: Artifact) => JsonValue,
): JsonValue {
  const artifact = ports.get(id);
  return artifact ? work(artifact) : failed('not_found', `No artifact ${id} in this conversation`);
}

/** A new artifact reports only its ID. The model already has its text or must not retype it. */
function create(ports: ArtifactToolPorts, input: ArtifactInput): JsonValue {
  const { title, text, result_id: resultId } = input;
  if (!title?.trim()) return failed('invalid_arguments', 'Give a new artifact a title');
  if ((text === null) === (resultId === null))
    return failed('invalid_arguments', 'Give exactly one of text and result_id');
  const content = resultId === null ? text : ports.resultText(resultId);
  if (content === undefined || content === null)
    return failed('result_unavailable', `${resultId} has no finished result text`);
  const { id, data } = ports.create({ title, text: content });
  return { artifactId: id, revision: data.revision };
}

/** Opening an existing artifact is also how the model reads it. */
function show(ports: ArtifactToolPorts, artifact: Artifact): JsonValue {
  const { id, data, state } = ports.open(artifact);
  return { artifactId: id, title: data.title, text: data.text, state, revision: data.revision };
}

export function artifactTool(
  ports: ArtifactToolPorts,
  input: ArtifactInput,
  context?: ToolExecutionContext,
): JsonValue {
  if (context?.taskId)
    return failed('unavailable_in_task', 'Only the conversation can show an artifact');
  const { action, id } = input;
  if (id !== null) parseId('art', id);
  if (action === 'open')
    return id === null ? create(ports, input) : existing(ports, id, (found) => show(ports, found));
  if (id === null) return failed('invalid_arguments', 'Name the artifact to close by its id');
  return existing(ports, id, (found) => ({
    artifactId: id,
    state: ports.close(found).state,
  }));
}
