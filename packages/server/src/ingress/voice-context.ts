import { externalEnvelope, profileText, deliverySuppressed } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { Attempt, ExternalEnvelope, SessionId, RuntimeConfig } from '@ovh/core/contracts';

export function voiceSnapshot(store: Store, id: SessionId) {
  const snapshot = store.snapshot(id);
  const attempts = store
    .records(id)
    .filter((record): record is Attempt => record.id.startsWith('att_'));
  return {
    tasks: snapshot.tasks,
    requests: snapshot.requests,
    messages: snapshot.messages.filter(
      (message) =>
        !deliverySuppressed(
          attempts.filter((a) => a.data.messageId === message.id),
          store.voice.callGeneration(id),
        ),
    ),
    calls: store
      .calls(id)
      .filter((call) => ['requested', 'running', 'waiting_input', 'unknown'].includes(call.state)),
  };
}
export function voiceContext(store: Store, id: SessionId): ExternalEnvelope {
  const snapshot = store.snapshot(id);
  return externalEnvelope(store, id, {
    source: 'runtime',
    kind: 'state',
    id: `state_${snapshot.watermark}`,
    time: new Date(store.voice.now()).toISOString(),
    text: JSON.stringify(voiceSnapshot(store, id)),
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
): string | undefined {
  const threshold = (profile.recovery?.briefAfterSeconds ?? 60) * 1000;
  return profile.strings[gapMs >= threshold ? 'resume_brief' : 'resume_gap'];
}
