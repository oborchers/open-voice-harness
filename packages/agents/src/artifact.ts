import { parseId, playableMedia, textPage } from '@ovh/core/contracts';
import type { Artifact, ArtifactInput, JsonValue, ToolExecutionContext } from '@ovh/core/contracts';

type Edits = NonNullable<ArtifactInput['edits']>;

/** The artifact as it is now, and why it was left alone. */
interface Changed {
  artifact: Artifact;
  problem?: { code: string; count?: number; error: string };
}

/** The artifacts of one conversation. */
export interface ArtifactToolPorts {
  get(id: string): Artifact | undefined;
  create(input: { title: string; text: string }): Artifact;
  open(artifact: Artifact): Artifact;
  close(artifact: Artifact): Artifact;
  /** Removes the text for good. */
  remove(artifact: Artifact): void;
  change(
    artifact: Artifact,
    change: { revision: number } & ({ edits: Edits } | { text: string }),
  ): Changed;
  undo(artifact: Artifact, revision: number): Changed;
  /** The model got this part of a text of that length, in UTF-16 code units. */
  read(artifact: Artifact, from: number, to: number, length: number): void;
  /** The text read from the file of a file artifact, or undefined when it has none. */
  documentText(artifact: Artifact): string | undefined;
  /** The sender's name for the subject, also the one of the task that returned a file. */
  topic(artifact: Artifact): string | undefined;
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
  if ((text === undefined) === (resultId === undefined))
    return failed('invalid_arguments', 'Give exactly one of text and result_id');
  const content = resultId === undefined ? text : ports.resultText(resultId);
  if (content === undefined)
    return failed('result_unavailable', `${resultId} has no finished result text`);
  const { id, data } = ports.create({ title, text: content });
  return { artifactId: id, revision: data.revision };
}

const pageLength = 16_000;
const noText =
  'No readable text was found in this file. Hand its file ID to agent_submit to have it read.';

const unheard =
  'This is audio or video that nobody listened to or watched for you. You know only its name, type, size and the words of its sender, so claim nothing about its content.';

/** What the model knows of a file beside its text. */
function fileFacts({ data }: Artifact, source: string) {
  const { file } = data;
  if (!file) return;
  const named = { fileId: file.id, mediaType: file.mediaType };
  if (!playableMedia(file.mediaType)) return source ? named : { ...named, note: noText };
  const { name, size } = file;
  return { ...named, name, size, senderWords: data.text, note: unheard };
}

/** A file is read from its document; its artifact holds only a summary of it. */
function page(ports: ArtifactToolPorts, artifact: Artifact, offset: number) {
  const { id, data, state } = artifact;
  const { file } = data;
  const source = file ? (ports.documentText(artifact) ?? '') : data.text;
  const { text, end } = textPage(source, offset, pageLength);
  ports.read(artifact, offset, end, source.length);
  const topic = ports.topic(artifact);
  return {
    artifactId: id,
    title: data.title,
    ...(topic && { topic }),
    ...fileFacts(artifact, source),
    text,
    state,
    revision: data.revision,
    nextOffset: end < source.length ? end : null,
  };
}

/** Opening an existing artifact is also how the model reads it, page by page. */
function show(ports: ArtifactToolPorts, artifact: Artifact, offset: number): JsonValue {
  return page(ports, ports.open(artifact), offset);
}

/** A change reports only the new revision. A refusal carries the current text to try again. */
function report(ports: ArtifactToolPorts, { artifact, problem }: Changed): JsonValue {
  if (!problem) return { artifactId: artifact.id, revision: artifact.data.revision };
  const { code, count, error } = problem;
  return {
    status: 'failed',
    code,
    error,
    ...(count === undefined ? {} : { count }),
    ...page(ports, artifact, 0),
  };
}

function edit(ports: ArtifactToolPorts, artifact: Artifact, input: ArtifactInput): JsonValue {
  const { revision, edits, text } = input;
  if (revision === undefined)
    return failed('invalid_arguments', 'Give the revision that you are changing');
  if ((edits === undefined) === (text === undefined) || edits?.length === 0)
    return failed('invalid_arguments', 'Give exactly one of edits and text');
  return report(
    ports,
    ports.change(artifact, edits === undefined ? { revision, text: text! } : { revision, edits }),
  );
}

type Action = Exclude<ArtifactInput['action'], 'open'>;

const actions: Record<
  Action,
  (ports: ArtifactToolPorts, artifact: Artifact, input: ArtifactInput) => JsonValue
> = {
  edit,
  undo: (ports, artifact, { revision }) =>
    revision === undefined
      ? failed('invalid_arguments', 'Give the revision that you are changing')
      : report(ports, ports.undo(artifact, revision)),
  close: (ports, artifact) => ({ artifactId: artifact.id, state: ports.close(artifact).state }),
  delete: (ports, artifact) => {
    ports.remove(artifact);
    return { artifactId: artifact.id, state: 'deleted' };
  },
};

export function artifactTool(
  ports: ArtifactToolPorts,
  input: ArtifactInput,
  context?: ToolExecutionContext,
): JsonValue {
  if (context?.taskId)
    return failed('unavailable_in_task', 'Only the conversation can show an artifact');
  const { action, id } = input;
  if (id !== undefined) parseId('art', id);
  if (action === 'open')
    return id === undefined
      ? create(ports, input)
      : existing(ports, id, (found) => show(ports, found, input.offset ?? 0));
  if (id === undefined)
    return failed('invalid_arguments', `Name the artifact to ${action} by its id`);
  return existing(ports, id, (found) => actions[action](ports, found, input));
}
