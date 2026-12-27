import { Maximize2, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useRef, useState, type ComponentProps } from 'react';
import type { ExtraProps } from 'react-markdown';
import { IconButton } from './button';
import { CopyButton } from './copy-button';
import { useLayer } from './layers';

/** The wording of a fenced or indented block and the language it names. */
export function source(node: ExtraProps['node']) {
  const code = node?.children.find((child) => child.type === 'element');
  const classes = code?.properties['className'];
  const language = (Array.isArray(classes) ? classes : [])
    .map(String)
    .find((name) => name.startsWith('language-'))
    ?.slice('language-'.length);
  const text = code?.children.map((child) => (child.type === 'text' ? child.value : '')).join('');
  // The parser ends every block with a line break that the author did not write.
  return { language: language || 'Code', text: (text ?? '').replace(/\n$/, '') };
}

/** The block over the whole screen, where it scrolls in both directions. */
function Enlarged({ language, text }: { language: string; text: string }) {
  const [open, setOpen] = useState(false);
  const area = useRef<HTMLPreElement>(null);
  useLayer(() => setOpen(false), open);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <IconButton label="Enlarge code">
          <Maximize2 className="size-4" aria-hidden="true" />
        </IconButton>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          // The text takes the focus, so the arrow keys scroll it at once.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            area.current?.focus({ preventScroll: true });
          }}
          // An open tooltip of a key takes Escape for itself, so the view closes on its own.
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            setOpen(false);
          }}
          className="fixed inset-0 z-50 flex flex-col bg-bg pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-ink"
        >
          <div className="flex shrink-0 items-center gap-1 border-b border-line py-1 pr-1 pl-4">
            <Dialog.Title className="min-w-0 flex-1 truncate text-sm text-muted">
              {language}
            </Dialog.Title>
            <CopyButton label="Copy code" text={text} />
            <Dialog.Close asChild>
              <IconButton label="Close">
                <X className="size-4" aria-hidden="true" />
              </IconButton>
            </Dialog.Close>
          </div>
          <pre ref={area} tabIndex={0} className="code-text min-h-0 flex-1 overflow-auto p-4">
            {text}
          </pre>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A code block or a drawing of characters as a card that scrolls on its own. */
export function CodeBlock({ node, ...props }: ComponentProps<'pre'> & ExtraProps) {
  const { language, text } = source(node);
  return (
    <div className="code-block">
      <div className="flex items-center gap-1 pr-1 pl-4">
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{language}</span>
        <CopyButton label="Copy code" text={text} />
        <Enlarged language={language} text={text} />
      </div>
      <pre {...props} tabIndex={0} className="code-text" />
    </div>
  );
}
