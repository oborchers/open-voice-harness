import { groupPartByType, MessagePrimitive, useAuiState } from '@assistant-ui/react';
import type { ToolCallMessagePartProps } from '@assistant-ui/react';
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown';
import { ChevronRight, FileText, Info, Scissors } from 'lucide-react';
import { Popover } from 'radix-ui';
import { createContext, useContext, useState } from 'react';
import type { ComponentProps } from 'react';
import { localAttachmentId } from '@ovh/core/contracts';
import type { BrowserEnv } from '../platform/browser';
import { executionRouteLabel } from '../state/agent-execution';
import type { Playback, ThreadItem } from '../state/thread';
import { groupStatus, toolDescription, toolStates } from '../state/tool-groups';
import { Button } from './button';
import { cn } from './cn';
import { fadeWords, useReveal, words } from './reveal';

export interface MessageMeta {
  id: string;
  conversation?: string;
  time: string;
  playback?: Playback;
  /** This answer's audio is playing right now. */
  speaking: boolean;
  source?: string;
  /** The user's turn that is still being spoken. */
  live: boolean;
  /** Arrived during this call, so its words fade in. */
  fresh: boolean;
  text: string;
  /** The original answer, including whitespace omitted by the display. */
  answerText?: string;
  attachments?: Attachment[];
  error?: string;
  toolEvent?: ThreadItem['toolEvent'];
  calls?: ThreadItem[];
  replyTo?: string;
}
type Attachment = NonNullable<ThreadItem['attachments']>[number];
export const MessageEnv = createContext<BrowserEnv | undefined>(undefined);

function SafeLink({ children, href }: ComponentProps<'a'>) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}
/** Agent output is external text. A remote image would disclose data by loading. */
function NoImage({ alt }: ComponentProps<'img'>) {
  return <span>{alt}</span>;
}
function Markdown() {
  const meta = useMeta();
  const env = useContext(MessageEnv)!;
  const shown = useReveal(env, meta.text, meta.fresh);
  return (
    <MarkdownTextPrimitive
      smooth={false}
      className="markdown"
      components={{ a: SafeLink, img: NoImage }}
      {...(meta.fresh ? { rehypePlugins: [fadeWords], preprocess: () => shown } : {})}
    />
  );
}
/** The user's own words, shown as they are recognised. */
function Spoken() {
  const meta = useMeta();
  const env = useContext(MessageEnv)!;
  const shown = useReveal(env, meta.text, meta.fresh);
  if (!meta.fresh) return <>{meta.text}</>;
  return (
    <>
      {words(shown).map((value, index) => (
        <span key={index} className="word">
          {value}
        </span>
      ))}
    </>
  );
}

function useMeta(): MessageMeta {
  return useAuiState((state) => state.message.metadata.custom) as unknown as MessageMeta;
}
function clock(time: string): string {
  return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
/** Not a warning: no receipt came that the whole answer left the speaker. Opens on tap. */
function Unconfirmed() {
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label="About playback of this answer"
        className="-my-2.5 flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted hover:text-ink"
      >
        <Info className="size-3.5" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          collisionPadding={8}
          className="z-50 max-w-64 rounded-lg bg-ink px-3 py-2 text-xs text-bg"
        >
          Full playback was not confirmed. You may have heard all of it.
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Where the answer was cut. Text and audio are not aligned, so no word can be named. */
function Interrupted() {
  return (
    <div className="mt-2 w-full text-xs text-muted">
      <p className="flex items-center gap-2 font-semibold after:h-px after:flex-1 after:bg-line">
        <Scissors aria-hidden="true" className="size-3.5 shrink-0" />
        Interrupted here
      </p>
      <p>Playback stopped early. Some of the text above may not have been played.</p>
    </div>
  );
}

/** Only the server's own addresses are loaded; anything else is just named. */
function Attachments({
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
                <img src={reference} alt={name} className="max-h-60 max-w-full object-cover" />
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

function transcriptAnchor(id: string) {
  return {
    id: `transcript-${id}`,
    tabIndex: -1,
  };
}

export function UserMessage() {
  const meta = useMeta();
  return (
    <MessagePrimitive.Root
      {...transcriptAnchor(meta.id)}
      className="flex scroll-mt-6 flex-col items-end gap-1 rounded-lg focus:outline-2 focus:outline-accent"
    >
      <span className="flex items-center gap-2 text-xs text-muted">
        {meta.live && (
          <span
            aria-hidden="true"
            className="size-2 rounded-full bg-accent motion-safe:animate-pulse"
          />
        )}
        {meta.live ? 'You now' : `You ${clock(meta.time)}`}
      </span>
      {meta.attachments && (
        <Attachments items={meta.attachments} conversation={meta.conversation} />
      )}
      {meta.text && (
        <div
          className={cn(
            'max-w-[85%] rounded-2xl px-4 py-2 text-base break-words whitespace-pre-wrap',
            meta.live ? 'bg-action text-on-action' : 'bg-soft',
          )}
        >
          <Spoken />
        </div>
      )}
      {meta.error && (
        <p role="alert" className="text-sm text-bad">
          {meta.error}
        </p>
      )}
    </MessagePrimitive.Root>
  );
}

type ToolEvent = NonNullable<ThreadItem['toolEvent']>;

function ToolDetails({
  id,
  event,
  detail,
  input,
}: {
  id: string;
  event: ToolEvent;
  detail: string;
  input: string;
}) {
  return (
    <details
      id={`tool-${id}`}
      className="group/tool min-w-0 text-sm"
      onToggle={({ currentTarget }) => {
        if (currentTarget.open) currentTarget.scrollIntoView({ block: 'nearest' });
      }}
    >
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-0 rounded-lg px-2.5 py-1.5 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="size-4 shrink-0 text-muted group-open/tool:rotate-90"
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          {toolDescription(event, input)}
        </span>
        <span className={cn('text-xs', event.state === 'failed' ? 'text-bad' : 'text-muted')}>
          {toolStates[event.state]}
        </span>
      </summary>
      <div className="px-3 pb-3">
        <p className="text-xs text-muted [overflow-wrap:anywhere]">
          {[
            event.source,
            event.title,
            event.executionRoute && executionRouteLabel[event.executionRoute],
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <pre className="max-h-64 overflow-auto font-mono text-xs break-words whitespace-pre-wrap">
          {detail || 'No details recorded.'}
        </pre>
      </div>
    </details>
  );
}

function ToolEventPart({ argsText }: ToolCallMessagePartProps) {
  const { id, calls, toolEvent } = useMeta();
  return (
    <div className="rounded-lg bg-soft">
      <ToolDetails
        id={id}
        event={toolEvent!}
        detail={argsText}
        input={calls?.[0]?.toolStart?.detail ?? ''}
      />
    </div>
  );
}

const byTool = groupPartByType({ 'tool-call': ['group-tool'] });

function ToolGroup() {
  const calls = useMeta().calls!;
  const byId = new Map(calls.map((call) => [call.id, call]));
  const status = groupStatus(calls);
  const preview = calls
    .slice(0, 2)
    .map((call) => toolDescription(call.toolEvent!, call.toolStart!.detail))
    .join(', ');
  return (
    <MessagePrimitive.GroupedParts groupBy={byTool} indicator="never">
      {({ part, children }) => {
        if (part.type === 'group-tool')
          return (
            <details data-tool-group className="group/round w-full min-w-0 rounded-lg bg-soft">
              <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-0 rounded-lg px-2.5 py-1.5 text-sm [&::-webkit-details-marker]:hidden">
                <ChevronRight
                  className="size-4 shrink-0 text-muted group-open/round:rotate-90"
                  aria-hidden="true"
                />
                <span className="font-medium">{calls.length} tool calls</span>
                {status && <span className="min-w-0 text-xs text-muted">{status}</span>}
                <span className="w-full truncate pl-6 text-xs text-muted group-open/round:hidden">
                  {preview}
                  {calls.length > 2 ? ' …' : ''}
                </span>
              </summary>
              <div className="mx-2 border-t border-line">{children}</div>
            </details>
          );
        if (part.type !== 'tool-call') return null;
        const call = byId.get(part.toolCallId)!;
        return (
          <ToolDetails
            id={call.id}
            event={call.toolEvent!}
            detail={part.argsText}
            input={call.toolStart!.detail}
          />
        );
      }}
    </MessagePrimitive.GroupedParts>
  );
}

export function focusTranscriptItem(target: HTMLElement) {
  if (target instanceof HTMLDetailsElement) {
    const group = target.closest<HTMLDetailsElement>('[data-tool-group]');
    if (group) group.open = true;
    target.open = true;
    target.querySelector('summary')?.focus({ preventScroll: true });
  } else target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'nearest' });
}

function ToolReply() {
  const meta = useMeta();
  const event = meta.toolEvent!;
  return (
    <div id={`result-${meta.id}`} tabIndex={-1} className="min-w-0 text-base break-words">
      <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
        <span className="[overflow-wrap:anywhere]">
          {[
            event.source,
            event.executionRoute && executionRouteLabel[event.executionRoute],
            clock(meta.time),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {meta.replyTo ? (
          <a
            className="underline hover:text-ink"
            href={`#tool-${meta.replyTo}`}
            onClick={(click) => {
              const { currentTarget } = click;
              const call = currentTarget.ownerDocument.getElementById(currentTarget.hash.slice(1));
              if (call) {
                click.preventDefault();
                focusTranscriptItem(call);
              }
            }}
          >
            View {event.tool} call
          </a>
        ) : (
          <span>{event.tool}</span>
        )}
      </div>
      <Markdown />
      {event.detail && (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer">Result details</summary>
          <pre className="max-h-64 overflow-auto break-words whitespace-pre-wrap">
            {event.detail}
          </pre>
        </details>
      )}
    </div>
  );
}

function AnswerHeader({ meta }: { meta: MessageMeta }) {
  const env = useContext(MessageEnv)!;
  const { answerText } = meta;
  const [copy, setCopy] = useState<{ status: 'copied'; text: string } | { status: 'blocked' }>();
  return (
    <>
      <div className="flex min-h-6 flex-wrap items-center gap-x-1 text-xs text-muted">
        {meta.source ?? 'OVH'} {clock(meta.time)}
        {meta.speaking && (
          <span className="flex items-center gap-1 pl-1">
            <span
              aria-hidden="true"
              className="size-2 rounded-full bg-accent motion-safe:animate-pulse"
            />
            Speaking
          </span>
        )}
        {meta.playback === 'unconfirmed' && !meta.speaking && <Unconfirmed />}
        {answerText && (
          <Button
            variant="ghost"
            className="text-xs"
            aria-label="Copy answer"
            onClick={() =>
              void env.copy(answerText).then(
                () => setCopy({ status: 'copied', text: answerText }),
                () => setCopy({ status: 'blocked' }),
              )
            }
          >
            Copy
          </Button>
        )}
        {answerText && (
          <span role="status">
            {copy?.status === 'copied' &&
              (copy.text === answerText ? 'Copied' : 'Copied earlier text')}
          </span>
        )}
      </div>
      {answerText && copy?.status === 'blocked' && (
        <div className="mb-2 w-full min-w-0 space-y-1">
          <p role="alert" className="text-sm text-bad">
            Copying was blocked. Select the answer below to copy it manually.
          </p>
          <textarea
            aria-label="Answer text for manual copy"
            readOnly
            value={answerText}
            rows={4}
            onFocus={(event) => event.currentTarget.select()}
            className="w-full rounded-lg border border-line bg-raise p-2 text-base"
          />
        </div>
      )}
    </>
  );
}

export function AssistantMessage() {
  const meta = useMeta();
  if (meta.toolEvent)
    return (
      <MessagePrimitive.Root className="flex min-w-0 flex-col gap-2">
        {meta.calls && meta.calls.length > 1 ? (
          <ToolGroup />
        ) : (
          <MessagePrimitive.Parts
            components={{ Text: ToolReply, tools: { Fallback: ToolEventPart } }}
          />
        )}
      </MessagePrimitive.Root>
    );
  return (
    <MessagePrimitive.Root
      {...transcriptAnchor(meta.id)}
      className="flex scroll-mt-6 flex-col items-start rounded-lg focus:outline-2 focus:outline-accent"
    >
      <AnswerHeader meta={meta} />
      <div className="w-full min-w-0 text-base break-words">
        <MessagePrimitive.Parts components={{ Text: Markdown }} />
      </div>
      {meta.playback === 'interrupted' && <Interrupted />}
    </MessagePrimitive.Root>
  );
}
