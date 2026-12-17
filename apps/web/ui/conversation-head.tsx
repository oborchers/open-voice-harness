import { Download, Link, Pencil, Timer } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useRef, useState } from 'react';
import { ConversationOptions, optionItem } from './conversation-options';
import { ConversationDetails } from './conversation-usage';
import type { HomeAuth } from './home';
import type { Ports } from './hooks';
import { RenameDialog } from './rename-dialog';
import type { Workspace } from './workspace';

type Notice = 'copied' | 'copy failed' | 'preparing' | 'download failed' | undefined;
const notices: Record<NonNullable<Notice>, string> = {
  copied: 'Link copied.',
  'copy failed': 'Could not copy the link. Try Copy link again.',
  preparing: 'Preparing download…',
  'download failed': 'Could not download. Try Download Markdown again.',
};

/** The few actions that belong to the conversation in view. */
function HeadMenu({
  ws,
  id,
  showDetails,
}: {
  ws: Workspace;
  id: string;
  showDetails: (() => void) | undefined;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const openingDialog = useRef(false);
  const [renaming, setRenaming] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const download = async () => {
    setNotice('preparing');
    try {
      await ws.download(id);
      setNotice(undefined);
    } catch {
      setNotice('download failed');
    }
  };
  return (
    <>
      <ConversationOptions
        label="Conversation menu"
        trigger={trigger}
        openingDialog={openingDialog}
      >
        <DropdownMenu.Item
          className={optionItem}
          onSelect={() =>
            void ws.copyLink(id).then((ok) => setNotice(ok ? 'copied' : 'copy failed'))
          }
        >
          <Link aria-hidden="true" className="size-4 shrink-0" /> Copy link
        </DropdownMenu.Item>
        <DropdownMenu.Item
          className={optionItem}
          onSelect={() => {
            openingDialog.current = true;
            setRenaming(true);
          }}
        >
          <Pencil aria-hidden="true" className="size-4 shrink-0" /> Rename
        </DropdownMenu.Item>
        <DropdownMenu.Item className={optionItem} onSelect={() => void download()}>
          <Download aria-hidden="true" className="size-4 shrink-0" /> Download Markdown
        </DropdownMenu.Item>
        {showDetails && (
          <DropdownMenu.Item className={optionItem} onSelect={showDetails}>
            <Timer aria-hidden="true" className="size-4 shrink-0" /> Call time and cost
          </DropdownMenu.Item>
        )}
      </ConversationOptions>
      {renaming && (
        <RenameDialog
          initial={ws.title}
          save={(title) => ws.rename(id, title)}
          close={() => setRenaming(false)}
          trigger={trigger}
        />
      )}
      <p
        role="status"
        className={notice?.includes('failed') ? 'basis-full text-sm text-bad' : 'sr-only'}
      >
        {notice && notices[notice]}
      </p>
    </>
  );
}

/** The name of the conversation, where its history begins. */
export function ConversationHead({
  ports,
  ws,
  auth,
  activeConversation,
}: {
  ports: Ports;
  ws: Workspace;
  auth: HomeAuth;
  activeConversation: string | undefined;
}) {
  const { viewed } = ws;
  const [open, setOpen] = useState(false);
  if (!viewed) return null;
  // While a call runs here, the call bar offers the details.
  const details =
    !ws.signInRequired &&
    (auth === 'signed-in' || auth === 'none') &&
    activeConversation !== viewed;
  return (
    <div className="flex flex-wrap items-start gap-x-2">
      <h1 className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{ws.title}</h1>
      {details && (
        <ConversationDetails
          key={`usage:${viewed}`}
          ports={ports}
          id={viewed}
          calling={false}
          compact
          revision={ws.callStatusRevision}
          open={open}
          onOpenChange={setOpen}
        />
      )}
      <HeadMenu ws={ws} id={viewed} showDetails={details ? () => setOpen(true) : undefined} />
    </div>
  );
}
