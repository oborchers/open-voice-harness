import { parseId, textPage } from '@ovh/core/contracts';
import type { Artifact, ArtifactInput, JsonValue, ToolExecutionContext } from '@ovh/core/contracts';

type Edits = NonNullable<ArtifactInput['edits']>;

/** The artifact as it is now, and why it was left alone. */
interface Changed {
  artifact: Artifact;
  problem?: { code: string; edit?: number; count?: number };
}

/** The artifacts of one conversation. */
export interface ArtifactToolPorts {
  get(id: string): Artifact | undefined;
  create(input: { title: string; text: string }): Artifact;
  open(artifact: Artifact): Artifact;
  close(artifact: Artifact): Artifact;
  change(
    artifact: Artifact,
    change: { revision: number } & ({ edits: Edits } | { text: string }),
  ): Changed;
  undo(artifact: Artifact, revision: number): Changed;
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

const pageLength = 16_000;

function page({ id, data, state }: Artifact, offset: number) {
  const { text, end } = textPage(data.text, offset, pageLength);
  return {
    artifactId: id,
    title: data.title,
    text,
    state,
    revision: data.revision,
    nextOffset: end < data.text.length ? end : null,
  };
}

/** Opening an existing artifact is also how the model reads it, page by page. */
function show(ports: ArtifactToolPorts, artifact: Artifact, offset: number): JsonValue {
  return page(ports.open(artifact), offset);
}

const problems: Record<string, string> = {
  empty_old: 'old is empty',
  text_not_found: 'old is not in the text',
  ambiguous_text: 'old occurs more than once; include more of the surrounding text',
  overlapping_edits: 'old overlaps another edit; combine them into one',
  stale_revision: 'The text has changed since that revision',
  nothing_to_undo: 'There is no change to take back',
};

/** A change reports only the new revision. A refusal carries the current text to try again. */
function report({ artifact, problem }: Changed): JsonValue {
  if (!problem) return { artifactId: artifact.id, revision: artifact.data.revision };
  const { code, edit, count } = problem;
  const where = edit === undefined ? '' : `Edit ${edit}: `;
  return {
    status: 'failed',
    code,
    error: `${where}${problems[code]}. Nothing was changed.`,
    ...(count === undefined ? {} : { count }),
    ...page(artifact, 0),
  };
}

function edit(ports: ArtifactToolPorts, artifact: Artifact, input: ArtifactInput): JsonValue {
  const { revision, edits, text } = input;
  if (revision === null)
    return failed('invalid_arguments', 'Give the revision that you are changing');
  if ((edits === null) === (text === null) || edits?.length === 0)
    return failed('invalid_arguments', 'Give exactly one of edits and text');
  return report(
    ports.change(artifact, edits === null ? { revision, text: text! } : { revision, edits }),
  );
}

type Action = Exclude<ArtifactInput['action'], 'open'>;

const actions: Record<
  Action,
  (ports: ArtifactToolPorts, artifact: Artifact, input: ArtifactInput) => JsonValue
> = {
  edit,
  undo: (ports, artifact, { revision }) =>
    revision === null
      ? failed('invalid_arguments', 'Give the revision that you are changing')
      : report(ports.undo(artifact, revision)),
  close: (ports, artifact) => ({ artifactId: artifact.id, state: ports.close(artifact).state }),
};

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
    return id === null
      ? create(ports, input)
      : existing(ports, id, (found) => show(ports, found, input.offset ?? 0));
  if (id === null) return failed('invalid_arguments', `Name the artifact to ${action} by its id`);
  return existing(ports, id, (found) => actions[action](ports, found, input));
}
