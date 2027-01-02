import { useRef, useState } from 'react';
import { attachmentKind } from '@ovh/core/contracts';
import { draftStore } from '../platform/draft-store';
import { admit, mediaTypeOf, pickerTypes } from '../state/attachments';
import type { DraftFile } from '../state/attachments';
import type { AttachmentPolicy } from '@ovh/core/contracts';
import type { Ports } from './hooks';

/** What was written but not yet accepted by the server, for one conversation. */
interface Content {
  text: string;
  files: DraftFile[];
  /** Identifies this exact content, so that sending it again cannot post it twice. */
  key: string;
}
export type Deliver = (content: Content) => Promise<void>;

interface Slot extends Content {
  problem?: string;
  sending: boolean;
  /** Names of attachments from before a reload. Files are not kept, so they are chosen again. */
  lost: string[];
  /** A reload cut a send short, so the server may hold this text already. */
  uncertain: boolean;
}
const blank: Slot = { text: '', files: [], key: '', sending: false, lost: [], uncertain: false };

/** The text a reload brought back. It is only put into the field, never sent. */
function restore(name: string, key: string): Slot {
  const saved = draftStore.read(name);
  if (!saved) return blank;
  return {
    text: saved.text,
    files: [],
    key,
    sending: false,
    lost: saved.files,
    uncertain: saved.sending,
  };
}

function keep(name: string, slot: Slot) {
  draftStore.write(name, {
    text: slot.text,
    files: [...slot.files.map((file) => file.name), ...slot.lost],
    sending: slot.sending || slot.uncertain,
  });
}

/** Why a send failed. A request that never got an answer is a `TypeError` with browser wording. */
function reason(error: unknown) {
  if (error instanceof TypeError)
    return 'Can’t reach the server. Check your connection and try again.';
  return error instanceof Error ? error.message : 'Try again.';
}

export interface Draft extends Slot {
  /** Absent until the server has told its limits. */
  accept: string | undefined;
  write: (text: string) => void;
  /** Captures this draft and view. A later replacement fails after any change or send. */
  replaceUnchanged: () => (text: string) => boolean;
  /** Stops asking for the attachments that a reload took away. */
  dismissLost: () => void;
  add: (files: readonly File[]) => void;
  remove: (key: string) => void;
  send: () => void;
}

/** Each conversation keeps its own draft while another one is shown. */
export function useDraft(
  { env }: Ports,
  name: string,
  policy: AttachmentPolicy | undefined,
  deliver: Deliver,
): Draft {
  const [slots, setSlots] = useState<Record<string, Slot>>({});
  // Read synchronously: two events can arrive before React renders again.
  const latest = useRef(slots);
  const viewed = useRef({ name });
  if (viewed.current.name !== name) viewed.current = { name };
  // A conversation shown for the first time takes back what a reload left in this tab.
  if (!(name in latest.current))
    latest.current = { ...latest.current, [name]: restore(name, env.uuid()) };
  const slot = latest.current[name]!;
  const change = (next: (slot: Slot) => Slot) => {
    const changed = next(latest.current[name]!);
    latest.current = { ...latest.current, [name]: changed };
    keep(name, changed);
    setSlots(latest.current);
  };
  // What is being sent stays as it is, or the success would discard the addition.
  const edit = (next: Partial<Content>) => {
    if (latest.current[name]?.sending) return;
    change(({ problem: _, ...old }) => ({ ...old, ...next, key: env.uuid() }));
  };
  return {
    ...slot,
    accept: policy && pickerTypes(policy),
    write: (text) => edit({ text }),
    replaceUnchanged: () => {
      const captured = latest.current[name];
      const view = viewed.current;
      return (text) => {
        if (viewed.current !== view || latest.current[name] !== captured || captured?.sending)
          return false;
        edit({ text });
        return true;
      };
    },
    dismissLost: () => change((old) => ({ ...old, lost: [] })),
    add: (files) => {
      if (!policy || !files.length || latest.current[name]?.sending) return;
      const present = (latest.current[name] ?? blank).files;
      const { accepted, problem } = admit(files, policy, present.length);
      const added = accepted.map((file) => {
        const mediaType = mediaTypeOf(file.name, file.type);
        const shown = attachmentKind(mediaType) === 'image' ? { preview: env.preview(file) } : {};
        return { key: env.uuid(), file, name: file.name, mediaType, ...shown };
      });
      edit({ files: [...present, ...added] });
      if (problem) change((old) => ({ ...old, problem }));
    },
    remove: (key) => {
      if (latest.current[name]?.sending) return;
      const present = (latest.current[name] ?? blank).files;
      present.find((file) => file.key === key)?.preview?.release();
      edit({ files: present.filter((file) => file.key !== key) });
    },
    send: () => {
      const content = latest.current[name] ?? blank;
      if (content.sending || (!content.text.trim() && !content.files.length)) return;
      change(({ problem: _, ...old }) => ({ ...old, sending: true }));
      deliver(content).then(
        () => {
          content.files.forEach((file) => file.preview?.release());
          change(() => blank);
        },
        (error: unknown) =>
          change((old) => ({
            ...old,
            sending: false,
            problem: `Not sent. ${reason(error)}`,
          })),
      );
    },
  };
}
