import type { Artifact, AttachmentId, SessionId, TranscriptEntry } from './contracts';

/**
 * Where a sender's topic shows beyond the thing it was given for. It is read from its owner each
 * time and never copied: a result has the topic of its task, and so has a file that a task returned.
 */
export function artifactTopic(
  store: {
    acpOutput: { fileTopic(session: SessionId, id: AttachmentId): string | undefined };
  },
  { sessionId, data }: Artifact,
): string | undefined {
  return data.topic ?? (data.file && store.acpOutput.fileTopic(sessionId, data.file.id));
}

/** A task's call and result rows in the transcript, with the topic of that task. */
export function withTaskTopic(
  store: { record(id: string): { data: unknown } | undefined },
  entry: TranscriptEntry,
): TranscriptEntry {
  const kind = entry.toolEvent?.kind;
  if (!entry.taskId || (kind !== 'agent_call' && kind !== 'agent_result')) return entry;
  const { topic } = (store.record(entry.taskId)?.data ?? {}) as { topic?: string };
  return topic ? { ...entry, topic } : entry;
}
