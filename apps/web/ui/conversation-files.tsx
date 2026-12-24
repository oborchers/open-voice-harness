import { Download, FileText } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import type { AttachmentAvailability, TranscriptEntry } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import {
  conversationFiles,
  withSheets,
  type ConversationFile,
  type FileOccurrence,
} from '../state/conversation-files';
import type { ThreadItem } from '../state/thread';
import { Button } from './button';
import type { Ports } from './hooks';
import { SideArea } from './side-area';
import { TextMeta, TextRows } from './text-rows';
import type { ConversationTexts } from './use-conversation-texts';

const statuses: Record<AttachmentAvailability, string> = {
  available: 'Available',
  missing: 'Missing',
  forbidden: 'Access denied',
  unavailable: 'Temporarily unavailable',
};

function downloadFailure(error: unknown): Exclude<AttachmentAvailability, 'available'> {
  if (error instanceof ApiError) {
    if (error.status === 404) return 'missing';
    if (error.status === 401 || error.status === 403) return 'forbidden';
  }
  return 'unavailable';
}

type Check = readonly TranscriptEntry[] | undefined;

function Occurrence({
  source,
  name,
  visit: show,
  open,
}: {
  source: FileOccurrence;
  name: string;
  visit: (target: HTMLElement) => void;
  open: (sequence: number) => void;
}) {
  const visit = (event: MouseEvent<HTMLAnchorElement>) => {
    const link = event.currentTarget;
    const target = link.ownerDocument.getElementById(source.target);
    // A message above the loaded entries opens by its place in the transcript.
    if (!target && source.sequence === undefined) return;
    event.preventDefault();
    if (target) show(target);
    else open(source.sequence!);
  };
  return (
    <a
      href={`#${source.target}`}
      onClick={visit}
      aria-label={`Go to message ${source.number} for ${name}`}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-sm px-1 text-sm text-muted hover:text-ink hover:underline"
    >
      Message {source.number}
      <span aria-hidden="true">·</span>
      <time dateTime={source.time}>
        {new Date(source.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </time>
    </a>
  );
}

/** A file with a sheet is named by a button that opens it. */
function FileName({
  file: { name, sheet },
  shown,
  openSheet,
}: {
  file: ConversationFile;
  shown: string | undefined;
  openSheet: (id: string, byKey: boolean) => void;
}) {
  if (!sheet) return <p className="text-sm font-medium wrap-anywhere">{name}</p>;
  return (
    <button
      type="button"
      aria-current={sheet.id === shown || undefined}
      onClick={(event) => openSheet(sheet.id, event.detail === 0)}
      className="block min-h-11 w-full cursor-pointer rounded-lg text-left hover:bg-soft aria-current:bg-soft"
    >
      <span className="block text-sm font-medium wrap-anywhere">{name}</span>
      <TextMeta text={sheet} shown={sheet.id === shown} />
    </button>
  );
}

function DownloadKey({
  file: { name, occurrences },
  blocked,
  start,
}: {
  file: ConversationFile;
  blocked: boolean;
  start: () => void;
}) {
  // A file that no message shows has no message to name.
  const from = occurrences[0] ? ` from message ${occurrences[0].number}` : '';
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={`Download ${name}${from}`}
      title="Download file"
      aria-disabled={blocked}
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
      onClick={start}
    >
      <Download aria-hidden="true" className="size-4" />
    </Button>
  );
}

function FileRow({
  file,
  checked,
  download,
  visit,
  open,
  shown,
  openSheet,
}: {
  file: ConversationFile;
  checked: Check;
  download: (file: ConversationFile) => Promise<void>;
  visit: (target: HTMLElement) => void;
  open: (sequence: number) => void;
  shown: string | undefined;
  openSheet: (id: string, byKey: boolean) => void;
}) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{
    checked: Check;
    status: ReturnType<typeof downloadFailure>;
  }>();
  const problem = failure?.checked === checked ? failure?.status : undefined;
  const availability = problem ?? file.availability;
  const status = availability
    ? statuses[availability]
    : file.id
      ? 'Status not checked'
      : 'Reference only';
  const blocked = pending || problem === 'missing' || problem === 'forbidden';
  const start = async () => {
    if (blocked) return;
    setPending(true);
    setFailure(undefined);
    try {
      await download(file);
    } catch (error) {
      setFailure({ checked, status: downloadFailure(error) });
    } finally {
      setPending(false);
    }
  };
  return (
    <li className="flex min-w-0 flex-wrap items-start gap-x-3 border-b border-line py-2 last:border-b-0">
      <FileText aria-hidden="true" className="mt-1 size-4 shrink-0 text-muted" />
      <div className="min-w-0 flex-1">
        <FileName file={file} shown={shown} openSheet={openSheet} />
        <p role="status" className="text-xs text-muted">
          {/* A sheet's row says its own state; only a problem with the file is added. */}
          {pending ? 'Downloading…' : file.sheet && availability === 'available' ? '' : status}
        </p>
        <div className="-ml-1 flex flex-wrap gap-x-2">
          {file.occurrences.map((source) => (
            <Occurrence
              key={source.target}
              source={source}
              name={file.name}
              visit={visit}
              open={open}
            />
          ))}
        </div>
      </div>
      {file.availability === 'available' && (
        <DownloadKey file={file} blocked={blocked} start={() => void start()} />
      )}
    </li>
  );
}

function FileRows({
  files,
  ...row
}: Omit<Parameters<typeof FileRow>[0], 'file'> & { files: ConversationFile[] }) {
  if (!files.length) return null;
  return (
    <>
      <h3 className="pt-3 text-xs font-semibold text-muted first:pt-1">Files</h3>
      <ul aria-label="Conversation files">
        {files.map((file) => (
          <FileRow key={file.reference} file={file} {...row} />
        ))}
      </ul>
    </>
  );
}

/** The files of the conversation in view, from its transcript and its artifacts. */
export function useConversationFileList(
  conversation: string | undefined,
  items: ThreadItem[],
  checked: Check,
  texts: ConversationTexts['list'],
) {
  return useMemo(
    () =>
      conversation
        ? withSheets(conversation, conversationFiles(conversation, items, checked), texts)
        : [],
    [conversation, items, checked, texts],
  );
}

/**
 * Texts and files is a side area like Inbox and Tasks. It lists the texts of the conversation,
 * then every file once, with where it came up.
 */
export function FilesArea({
  ports: { api, env },
  conversation,
  files,
  checked,
  stale,
  refresh,
  narrow,
  close,
  visit,
  open,
  texts,
  shownText,
  openText,
}: {
  ports: Ports;
  texts: ConversationTexts;
  shownText: string | undefined;
  openText: (id: string, byKey: boolean) => void;
  conversation: string | undefined;
  files: ConversationFile[];
  checked: Check;
  stale: boolean;
  refresh: () => void;
  narrow: boolean;
  close: () => void;
  /** Closes the area on a phone before the transcript takes focus. */
  visit: (target: HTMLElement) => void;
  /** Opens a message that is not on screen, by its place in the transcript. */
  open: (sequence: number) => void;
}) {
  const refreshAll = () => {
    refresh();
    if (conversation) texts.refresh();
  };
  const latest = useRef(refreshAll);
  latest.current = refreshAll;
  // The status is read on opening and whenever the page returns to view.
  useEffect(() => {
    latest.current();
    return env.watchPage(() => {
      if (env.pageVisible()) latest.current();
    });
  }, [env, conversation]);
  const download = async ({ id, name }: ConversationFile) => {
    if (id && conversation) env.download(await api.downloadAttachment(conversation, id), name);
  };
  return (
    <SideArea
      title="Texts and files"
      narrow={narrow}
      close={close}
      action={
        <Button variant="ghost" onClick={refreshAll}>
          Refresh
        </Button>
      }
    >
      {conversation && <TextRows texts={texts} shown={shownText} open={openText} />}
      {stale && (
        <p role="status" className="pb-2 text-xs text-muted">
          Could not refresh file status. Showing the last known status.
        </p>
      )}
      <FileRows
        {...{ files, checked, download, visit, open }}
        shown={shownText}
        openSheet={openText}
      />
      {!files.length && (!conversation || texts.list?.length === 0) && (
        <p className="text-sm text-muted">No texts or files in this conversation.</p>
      )}
    </SideArea>
  );
}
