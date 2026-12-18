import { Download, Link, Pencil } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useRef, useState } from 'react';
import { ConversationOptions, optionItem } from './conversation-options';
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
function HeadMenu({ ws, id }: { ws: Workspace; id: string }) {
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
export function ConversationHead({ ws }: { ws: Workspace }) {
  const { viewed } = ws;
  if (!viewed) return null;
  return (
    <div className="flex flex-wrap items-start gap-x-2">
      <h1 className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{ws.title}</h1>
      <HeadMenu ws={ws} id={viewed} />
    </div>
  );
}
