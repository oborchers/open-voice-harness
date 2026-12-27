import { DropdownMenu } from 'radix-ui';
import { FileText, Trash2, Undo2, X } from 'lucide-react';
import { useRef } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import { IconButton } from './button';
import { ConversationOptions, optionItem } from './conversation-options';
import { CopyButton } from './copy-button';
import { DownloadButton } from './file-sheet';
import { Topic } from './topic';

/** Who else wrote the text, and when. The model's and the user's own texts carry no name. */
function authorOf({ changedBy, revision, updatedAt }: Artifact['data']) {
  if (changedBy.kind !== 'client') return undefined;
  const time = new Date(updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return { name: `${revision === 1 ? 'From' : 'Changed by'} ${changedBy.name}`, time };
}

/** A long name is shortened, the time stays whole. */
function Author({ data, topic }: { data: Artifact['data']; topic?: string | undefined }) {
  const author = authorOf(data);
  if (!author && !topic) return null;
  return (
    <p className="flex text-xs text-muted">
      <span className="truncate">
        {topic && <span data-topic>{topic}</span>}
        {topic && author && ' · '}
        {author?.name}
      </span>
      {author && <span className="shrink-0 whitespace-pre"> · {author.time}</span>}
    </p>
  );
}

interface HeadProps {
  topic: string | undefined;
  id: string;
  artifact: Artifact;
  marked: boolean;
  undo: () => void;
  remove: () => void;
  close: () => void;
}

/** Copy for a text. A file is never edited, so it has its download there. */
function TakeKey({ artifact }: { artifact: Artifact }) {
  if (artifact.data.file) return <DownloadButton artifact={artifact} />;
  return <CopyButton key={artifact.id} label="Copy text" text={artifact.data.text} />;
}

function CloseKey({ artifact, close }: Pick<HeadProps, 'artifact' | 'close'>) {
  return (
    <IconButton label={`Close ${artifact.data.file ? 'file' : 'text'}`} onClick={close}>
      <X className="size-4" aria-hidden="true" />
    </IconButton>
  );
}

const menuItem = `${optionItem} data-disabled:cursor-default data-disabled:opacity-50`;

/** The keys a phone needs less often, under the whole title and its author. */
function RareKeys({ artifact, topic, undo, remove }: HeadProps) {
  const { title, previous, file } = artifact.data;
  const trigger = useRef<HTMLButtonElement>(null);
  const openingDialog = useRef(false);
  return (
    <ConversationOptions
      label={file ? 'File options' : 'Text options'}
      trigger={trigger}
      openingDialog={openingDialog}
    >
      <DropdownMenu.Label className="max-w-[80vw] px-3 py-2">
        <p className="text-sm font-semibold wrap-anywhere">{title}</p>
        <Author data={artifact.data} topic={topic} />
      </DropdownMenu.Label>
      {!file && (
        <DropdownMenu.Item className={menuItem} disabled={previous === undefined} onSelect={undo}>
          <Undo2 className="size-4 shrink-0" aria-hidden="true" /> Undo last change
        </DropdownMenu.Item>
      )}
      <DropdownMenu.Item
        className={menuItem}
        onSelect={() => {
          openingDialog.current = true;
          remove();
        }}
      >
        <Trash2 className="size-4 shrink-0" aria-hidden="true" /> Delete {file ? 'file' : 'text'}
      </DropdownMenu.Item>
    </ConversationOptions>
  );
}

/** One low row on a phone, so the text gets the room. */
function PhoneHead(props: HeadProps) {
  const { id, artifact, topic, marked, close } = props;
  const { title } = artifact.data;
  return (
    <div className="flex shrink-0 items-center border-b border-line bg-soft py-0.5 pr-1 pl-4">
      <div className="mr-1 min-w-0 flex-1">
        <h2 id={id} title={title} className="truncate text-base leading-5 font-semibold">
          {title}
        </h2>
        <Author data={artifact.data} topic={topic} />
      </div>
      <Status marked={marked} />
      <TakeKey artifact={artifact} />
      <RareKeys {...props} />
      <CloseKey artifact={artifact} close={close} />
    </div>
  );
}

function Status({ marked }: { marked: boolean }) {
  return (
    <span role="status" className="sr-only">
      {marked ? 'Text updated' : ''}
    </span>
  );
}

/** Beside the conversation there is room for every key and a title of two lines. */
function SideHead({ id, artifact, marked, topic, undo, remove, close }: HeadProps) {
  const { title, previous, file } = artifact.data;
  return (
    <div className="flex min-h-14 shrink-0 items-center gap-1 border-b border-line bg-soft py-2 pr-1 pl-4">
      <FileText className="mr-1 size-5 shrink-0 text-accent" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {topic && <Topic topic={topic} />}
        <h2 id={id} className="line-clamp-2 text-base leading-tight font-semibold wrap-anywhere">
          {title}
        </h2>
        <div className="mt-1 empty:hidden">
          <Author data={artifact.data} />
        </div>
      </div>
      <Status marked={marked} />
      {!file && (
        <IconButton label="Undo last change" disabled={previous === undefined} onClick={undo}>
          <Undo2 className="size-4" aria-hidden="true" />
        </IconButton>
      )}
      <TakeKey artifact={artifact} />
      <IconButton label={`Delete ${file ? 'file' : 'text'}`} onClick={remove}>
        <Trash2 className="size-4" aria-hidden="true" />
      </IconButton>
      <CloseKey artifact={artifact} close={close} />
    </div>
  );
}

/** Title, author and the keys of one shown text or file. */
export function ArtifactHead({ phone, ...props }: HeadProps & { phone: boolean }) {
  return phone ? <PhoneHead {...props} /> : <SideHead {...props} />;
}
