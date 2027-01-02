import {
  artifactRead,
  artifactTopic,
  currentCallMessage,
  deliverySuppressed,
  externalEnvelope,
  obsoleteProgress,
  noticeIsCurrent,
  profileText,
} from '@ovh/core';
import type { Carried, ReadRef, Store } from '@ovh/core';
import type { Artifact, ExternalEnvelope, SessionId, RuntimeConfig } from '@ovh/core/contracts';
import { parseMessageData } from '@ovh/core';

/** Sent calls that are not finished, including a Task that the peer still works on. */
function openCalls(store: Store, id: SessionId): object[] {
  const calls = new Map<string, object>();
  for (const call of [...store.actionableCalls(id), ...store.remoteMcp.pending(id)])
    calls.set(call.id, call);
  return [...calls.values()];
}
/** A longer text is only named. The model reads it in pages with artifact open. */
const briefText = 16_000;

export function artifactBrief(store: Store, artifact: Artifact, withText: boolean) {
  const { id, data } = artifact;
  const { title, revision, changedBy, text, file } = data;
  const topic = artifactTopic(store, artifact);
  return {
    id,
    title,
    ...(topic && { topic }),
    revision,
    changedBy,
    ...(file && { file }),
    ...(!withText ? {} : briefWording(text, !!file)),
  };
}
/** A file is named with its summary. Its document is read with artifact open. */
function briefWording(text: string, file: boolean) {
  if (file) return { summary: text.slice(0, briefText) };
  return text.length <= briefText ? { text } : { textOmitted: true };
}
/** The versions that a state with the wording of this text stands for. */
export function briefRefs(artifact: Artifact | undefined): ReadRef[] {
  // The summary of a file is never a read of it.
  if (!artifact || artifact.data.file || artifact.data.text.length > briefText) return [];
  return artifactRead(artifact);
}
/** The text on screen. Refreshes name it only, so its wording is not sent again and again. */
function shownArtifact(store: Store, id: SessionId) {
  const artifact = store.artifacts.current(id);
  return artifact ? { artifact: artifactBrief(store, artifact, false) } : {};
}
const namedClosedTexts = 10;
/**
 * The shown text with its wording, and the closed ones by name so that the model can open
 * the one the caller means. A total says that there are more than those named.
 */
export function artifactContext(store: Store, id: SessionId): Carried<object> {
  const shown = store.artifacts.current(id);
  const closed = store.artifacts.closed(id);
  const content = {
    ...(shown && { artifact: artifactBrief(store, shown, true) }),
    ...(closed.length && {
      closedArtifacts: closed.slice(0, namedClosedTexts).map((a) => artifactBrief(store, a, false)),
    }),
    ...(closed.length > namedClosedTexts && { closedArtifactsTotal: closed.length }),
  };
  return { content, refs: briefRefs(shown) };
}
export function voiceSnapshot(store: Store, id: SessionId) {
  const snapshot = store.snapshot(id);
  const callId = store.voice.callId(id);
  const now = store.voice.now();
  const deferred = store.messages(id, 'open').filter((message) => {
    const { data } = message;
    return (
      data &&
      typeof data === 'object' &&
      'deferred' in data &&
      data.deferred === true &&
      noticeIsCurrent(message, now)
    );
  });
  return {
    tasks: snapshot.tasks,
    requests: snapshot.requests.map(({ id, kind }) => ({ id, kind })),
    messages: [
      ...snapshot.messages
        .filter((message) => {
          const details = parseMessageData(message.data);
          return (
            currentCallMessage(store, id, details) &&
            !obsoleteProgress(store, message, details) &&
            !deliverySuppressed(store.deliveryAttempts(id, message.id), details, callId)
          );
        })
        .map(({ id, state }) => ({ id, state })),
      ...deferred.map(({ id }) => ({ id, state: 'deferred' as const })),
    ],
    calls: openCalls(store, id),
    ...shownArtifact(store, id),
    ...store.workspace.desk.brief(store.session(id).folder),
  };
}
export function voiceContext(store: Store, id: SessionId): ExternalEnvelope {
  return stateEnvelope(store, id, {});
}
/** The state brief of a new connection adds the texts for a model that has not seen them. */
export function connectionContext(store: Store, id: SessionId): Carried<ExternalEnvelope> {
  const { content, refs } = artifactContext(store, id);
  return { content: stateEnvelope(store, id, content), refs };
}
function stateEnvelope(store: Store, id: SessionId, texts: object): ExternalEnvelope {
  const snapshot = store.snapshot(id);
  return externalEnvelope(store, id, {
    source: 'runtime',
    kind: 'state',
    id: `state_${snapshot.watermark}`,
    time: new Date(store.voice.now()).toISOString(),
    text: JSON.stringify({ ...voiceSnapshot(store, id), ...texts }),
  });
}
export function resumeLine(store: Store, id: SessionId, template: string, gap: number) {
  const snapshot = store.snapshot(id);
  return profileText(
    template
      .replaceAll('{seconds}', String(Math.round(gap / 1000)))
      .replaceAll('{messages}', String(snapshot.messages.length))
      .replaceAll('{tasks}', String(snapshot.tasks.length))
      .replaceAll('{requests}', String(snapshot.requests.length)),
  );
}

export function connectionNotice(
  profile: RuntimeConfig['profile'],
  gapMs: number,
  unheardFrom: string | undefined,
): string | undefined {
  const { strings } = profile;
  const unheard = unheardFrom
    ? (strings['resume_unheard']?.replaceAll('{words}', () => unheardFrom) ?? '')
    : '';
  const threshold = (profile.recovery?.briefAfterSeconds ?? 60) * 1000;
  return strings[gapMs >= threshold ? 'resume_brief' : 'resume_gap']?.replaceAll(
    '{unheard}',
    () => unheard,
  );
}
