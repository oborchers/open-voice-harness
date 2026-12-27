import type { ArtifactToolPorts } from '@ovh/agents';
import { artifactRead, artifactTopic, type Store } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { Call, SessionId, Task } from '@ovh/core/contracts';
import { identity } from '../platform/runtime';
import type { AttachmentFiles } from '../platform/attachments';
import { completedText, fields } from './remote-mcp-text';

/** The stored text of a finished result, complete however long it is. */
function resultText(store: Store, session: SessionId, id: string): string | undefined {
  const record = store.record(id);
  if (record?.sessionId !== session) return;
  if (id.startsWith('task_')) {
    const { state, data } = record as Task;
    const output = data['output'];
    return state === 'completed' && typeof output === 'string' && output.trim()
      ? output
      : undefined;
  }
  if (!id.startsWith('call_')) return;
  const task = (record as Call).data;
  const remote = fields(fields(task)['remoteTask']);
  return remote['state'] === 'completed' ? completedText(fields(remote['result'])) : undefined;
}

/** What the model's artifact tool may reach: this conversation and its own results. */
export function artifactPorts(
  store: Store,
  session: SessionId,
  files?: Pick<AttachmentFiles, 'text'>,
): ArtifactToolPorts {
  /** How far the model has read each version of a long text from its start. */
  const covered = new Map<string, number>();
  return {
    documentText: ({ data }) => (data.file ? files?.text(session, data.file.id) : undefined),
    topic: (artifact) => artifactTopic(store, artifact),
    read: (artifact, from, to, length) => {
      const version = `${artifact.id}@${artifact.data.revision}`;
      const before = covered.get(version) ?? 0;
      const end = from <= before ? Math.max(before, to) : before;
      covered.set(version, end);
      if (length && end >= length)
        store.inbox.read.conveyed(session, artifactRead(artifact), 'artifact_tool');
    },
    get: (id) => store.artifacts.get(session, id),
    create: (input) =>
      store.artifacts.create(session, {
        ...input,
        id: parseId('art', identity.next('art')),
        changedBy: { kind: 'model' },
      }),
    open: (artifact) => store.artifacts.open(artifact),
    close: (artifact) => store.artifacts.close(artifact),
    remove: (artifact) => store.deleteArtifact(artifact, 'model'),
    change: (artifact, change) => store.artifacts.change(artifact, change, { kind: 'model' }),
    undo: (artifact, revision) => store.artifacts.undo(artifact, revision, { kind: 'model' }),
    resultText: (id) => resultText(store, session, id),
  };
}
