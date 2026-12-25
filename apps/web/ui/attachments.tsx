import { FileText, FileX, ImageOff } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useContext, useState } from 'react';
import { localAttachmentId } from '@ovh/core/contracts';
import type { ThreadItem } from '../state/thread';
import { ArtifactOpener } from './artifact-card';
import { Button } from './button';
import { cn } from './cn';
import { useLayer } from './layers';

type Attachment = NonNullable<ThreadItem['attachments']>[number];

/**
 * A thumbnail that opens the whole picture over the conversation. A wide one fills the width of a
 * text in a box of fixed height, so nothing moves when it loads.
 */
export function Picture({
  reference,
  name = 'Image',
  wide = false,
}: {
  reference: string;
  name?: string | undefined;
  wide?: boolean;
}) {
  // A damaged or missing file would otherwise leave a broken picture.
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  useLayer(() => setOpen(false), open);
  if (broken) return <Unshown problem="This image cannot be displayed." />;
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        className={cn('block cursor-pointer overflow-hidden rounded-2xl', wide && 'w-full')}
        aria-label={`Open ${name}`}
      >
        <img
          src={reference}
          alt={name}
          className={cn(
            // A wide one keeps its box for the layout without showing it.
            wide
              ? 'h-80 w-full object-scale-down'
              : 'aspect-square w-60 max-w-full bg-soft object-contain',
          )}
          onError={() => setBroken(true)}
        />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col gap-3 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        >
          <Dialog.Title className="sr-only">{name}</Dialog.Title>
          <img src={reference} alt={name} className="min-h-0 w-full flex-1 object-contain" />
          <div className="flex justify-center gap-2">
            <a
              href={reference}
              download={name}
              className="inline-flex h-11 items-center rounded-full border border-line bg-raise px-4 text-sm font-medium text-ink hover:bg-soft"
            >
              Download
            </a>
            <Dialog.Close asChild>
              <Button variant="primary">Close</Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const fileChip = 'flex items-center gap-2 overflow-hidden rounded-2xl bg-soft px-3 py-2 text-sm';

/** A PDF or HTML file opens its sheet. Any other file is downloaded. */
function FileChip({ item, id }: { item: Attachment; id: string | undefined }) {
  const sheets = useContext(ArtifactOpener);
  const { reference, name } = item;
  const artifact = id && sheets?.files.get(id);
  const content = (
    <>
      <FileText className="size-4 shrink-0 text-muted" />
      <span className="truncate">{name}</span>
    </>
  );
  if (artifact)
    return (
      <button
        type="button"
        className={cn(fileChip, 'min-h-11 max-w-full cursor-pointer')}
        onClick={() => sheets!.open(artifact)}
      >
        {content}
      </button>
    );
  return (
    <a {...(id ? { href: reference, download: name } : {})} className={fileChip}>
      {content}
    </a>
  );
}

/** A file that was deleted, or an image that was not stored, with the reason. */
function Unshown({ problem, deleted = false }: { problem: string; deleted?: boolean }) {
  const Icon = deleted ? FileX : ImageOff;
  return (
    // A span, because it also stands inside a paragraph of a text.
    <span className="flex items-center gap-2 rounded-2xl bg-soft px-3 py-2 text-sm text-muted">
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {problem}
    </span>
  );
}

/** Only the server's own addresses are loaded; anything else is just named. */
export function Attachments({
  items,
  conversation,
  side = 'end',
}: {
  items: Attachment[];
  conversation: string | undefined;
  side?: 'start' | 'end';
}) {
  return (
    <ul
      aria-label="Attached"
      className={cn('flex max-w-[85%] flex-wrap gap-2', side === 'end' && 'justify-end')}
    >
      {items.map((item) => {
        const { kind, reference, problem } = item;
        const id = conversation ? localAttachmentId(reference, conversation) : undefined;
        return (
          <li key={reference} className="min-w-0">
            {problem ? (
              <Unshown problem={problem} deleted={reference.startsWith('ovh:deleted/')} />
            ) : id && kind === 'image' ? (
              <Picture {...item} />
            ) : (
              <FileChip item={item} id={id} />
            )}
          </li>
        );
      })}
    </ul>
  );
}
