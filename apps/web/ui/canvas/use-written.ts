/**
 * The text of the writing window: what the user types, saved as they pause, and what others
 * change meanwhile, brought together so that no typed word is lost.
 */
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { mergeTexts } from '@ovh/core/contracts';
import type { Artifact, ArtifactRange } from '@ovh/core/contracts';
import type { Ports } from '../hooks';
import { artifactQuery } from './refs';

/** A pause of typing this long saves. After a failure the next try waits longer. */
const pauseMs = 1200;
const retryMs = 5000;
const markedFor = 4000;

interface Draft {
  /** What stands in the field. */
  draft: string;
  /** The stored text that the draft started from, and its version. */
  base: string;
  revision: number;
  sending: boolean;
  failed: boolean;
}

const startOf = ({ data }: Artifact): Draft => ({
  draft: data.text,
  base: data.text,
  revision: data.revision,
  sending: false,
  failed: false,
});

/** A newer stored text under what was typed. An older read that arrives late changes nothing. */
function adopted(now: Draft, { data }: Artifact): Draft {
  const { text, revision } = data;
  const draft = now.draft === now.base ? text : mergeTexts(now.base, now.draft, text);
  return { ...now, draft, base: text, revision };
}

/** What the server made of a save, under what was typed while it was on its way. */
function answered(now: Draft, sent: string, { data }: Artifact): Draft {
  const draft = now.draft === sent ? data.text : mergeTexts(sent, now.draft, data.text);
  return { draft, base: data.text, revision: data.revision, sending: false, failed: false };
}

function useSaving(ports: Ports, artifact: Artifact) {
  const { id } = artifact;
  const client = useQueryClient();
  const [state, setState] = useState(() => startOf(artifact));
  // Not while a save is on its way: its answer holds this change and what was typed.
  if (!state.sending && artifact.data.revision > state.revision) setState(adopted(state, artifact));
  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  }, [state]);
  const store = async (text: string, base: string) => {
    const stored = await ports.api.artifact(id, { action: 'write', text, base });
    client.setQueryData(artifactQuery(ports, id).queryKey, stored);
    return stored;
  };
  const save = async () => {
    const { draft, base, sending } = latest.current;
    if (sending || draft === base) return;
    latest.current = { ...latest.current, sending: true };
    setState((now) => ({ ...now, sending: true }));
    try {
      const stored = await store(draft, base);
      setState((now) => answered(now, draft, stored));
    } catch {
      setState((now) => ({ ...now, sending: false, failed: true }));
    }
  };
  /** The last words go also when the window goes. The server brings them together. */
  const flush = () => {
    const { draft, base } = latest.current;
    if (draft !== base) void store(draft, base).catch(() => undefined);
  };
  return { state, setState, latest, save, flush };
}

/** Saves after a pause, when the page goes out of sight and when the window goes. */
function useAutosave(ports: Ports, { state, save, flush }: ReturnType<typeof useSaving>) {
  const { env } = ports;
  const act = useRef({ save, flush });
  useEffect(() => {
    act.current = { save, flush };
  });
  const { draft, base, sending, failed } = state;
  useEffect(() => {
    if (draft === base || sending) return;
    return env.later(() => void act.current.save(), failed ? retryMs : pauseMs);
  }, [env, draft, base, sending, failed]);
  useEffect(() => env.watchPage(() => void (env.pageVisible() || act.current.save())), [env]);
  useEffect(() => () => act.current.flush(), []);
}

/** A change by someone else that was never in sight, to be marked for a moment. */
function fresh({ data }: Artifact): ArtifactRange[] | undefined {
  const { changedBy, revision, seenRevision = 0, lastEdits } = data;
  return changedBy.kind !== 'user' && revision > Math.max(seenRevision, 1) ? lastEdits : undefined;
}

function useMarks(ports: Ports, artifact: Artifact): ArtifactRange[] | undefined {
  const { id, data } = artifact;
  const [shown, setShown] = useState(() => ({ revision: data.revision, marks: fresh(artifact) }));
  if (data.revision > shown.revision)
    setShown({
      revision: data.revision,
      marks: data.changedBy.kind === 'user' ? undefined : data.lastEdits,
    });
  const { marks, revision } = shown;
  const { env, api } = ports;
  useEffect(() => {
    if (!marks) return;
    // A lost report only marks it once more on another screen.
    void api.artifact(id, { action: 'seen', revision }).catch(() => undefined);
    return env.later(() => setShown((now) => ({ ...now, marks: undefined })), markedFor);
  }, [env, api, id, revision, marks]);
  return marks;
}

export function useWritten(ports: Ports, artifact: Artifact) {
  const saving = useSaving(ports, artifact);
  useAutosave(ports, saving);
  const marks = useMarks(ports, artifact);
  const { state, setState, latest, save } = saving;
  const type = (draft: string) => {
    latest.current = { ...latest.current, draft };
    setState((now) => ({ ...now, draft, failed: false }));
  };
  return {
    draft: state.draft,
    failed: state.failed,
    // The places count in the stored text, so they show only while the field holds just that.
    marks: state.draft === artifact.data.text ? marks : undefined,
    type,
    save: () => void save(),
  };
}
