import { FileText } from 'lucide-react';
import { localAttachmentId } from '@ovh/core/contracts';
import type { ThreadItem } from '../state/thread';
import { cn } from './cn';

type Attachment = NonNullable<ThreadItem['attachments']>[number];

/** Only the server's own addresses are loaded; anything else is just named. */
export function Attachments({
  items,
  conversation,
}: {
  items: Attachment[];
  conversation: string | undefined;
}) {
  return (
    <ul aria-label="Attached" className="flex max-w-[85%] flex-wrap justify-end gap-2">
      {items.map(({ kind, reference, name }) => {
        const own = !!conversation && !!localAttachmentId(reference, conversation);
        const image = own && kind === 'image';
        return (
          <li key={reference} className="min-w-0">
            <a
              {...(own ? { href: reference, download: name } : {})}
              className={cn(
                'block overflow-hidden rounded-2xl',
                !image && 'flex items-center gap-2 bg-soft px-3 py-2 text-sm',
              )}
            >
              {image ? (
                <img
                  src={reference}
                  alt={name}
                  className="aspect-square w-60 max-w-full bg-soft object-contain"
                />
              ) : (
                <>
                  <FileText className="size-4 shrink-0 text-muted" />
                  <span className="truncate">{name}</span>
                </>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
