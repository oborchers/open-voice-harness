import { useRef, useState } from 'react';
import { admit, mediaTypeOf } from '../state/attachments';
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
}
const blank: Slot = { text: '', files: [], key: '', sending: false };

export interface Draft extends Slot {
  /** Absent until the server has told its limits. */
  accept: string | undefined;
  write: (text: string) => void;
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
  const slot = slots[name] ?? blank;
  const change = (next: (slot: Slot) => Slot) => {
    latest.current = { ...latest.current, [name]: next(latest.current[name] ?? blank) };
    setSlots(latest.current);
  };
  // What is being sent stays as it is, or the success would discard the addition.
  const edit = (next: Partial<Content>) => {
    if (latest.current[name]?.sending) return;
    change(({ problem: _, ...old }) => ({ ...old, ...next, key: env.uuid() }));
  };
  return {
    ...slot,
    accept: policy?.mediaTypes!.join(','),
    write: (text) => edit({ text }),
    add: (files) => {
      if (!policy || !files.length || latest.current[name]?.sending) return;
      const present = (latest.current[name] ?? blank).files;
      const { accepted, problem } = admit(files, policy, present.length);
      const added = accepted.map((file) => {
        const mediaType = mediaTypeOf(file.name, file.type);
        const shown = mediaType.startsWith('image/') ? { preview: env.preview(file) } : {};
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
            problem: `Not sent. ${error instanceof Error ? error.message : 'Try again.'}`,
          })),
      );
    },
  };
}
