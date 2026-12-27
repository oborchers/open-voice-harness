import { BookOpen, ChevronRight } from 'lucide-react';
import { executionRouteLabel } from '../state/agent-execution';
import type { ThreadItem } from '../state/thread';
import { loadsSkill, toolDescription, toolStates } from '../state/tool-groups';
import { cn } from './cn';
import { Topic } from './topic';
import { useSeenRow } from './seen-rows';

type ToolEvent = NonNullable<ThreadItem['toolEvent']>;

export function ToolDetails({
  id,
  event,
  topic,
  detail,
  input,
  inbox,
}: {
  topic?: string | undefined;
  id: string;
  event: ToolEvent;
  detail: string;
  input: string;
  inbox?: ThreadItem['inbox'];
}) {
  // Only the opened result counts, as the folded row shows no more than a title and a state.
  const result = useSeenRow(inbox);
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
        {loadsSkill(event) && (
          <BookOpen className="size-4 shrink-0 text-muted" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          {topic && <Topic topic={topic} />}
          {toolDescription(event, input)}
        </span>
        <span className={cn('text-xs', event.state === 'failed' ? 'text-bad' : 'text-muted')}>
          {toolStates[event.state]}
        </span>
      </summary>
      <div className="px-3 pb-3">
        {event.skill && <p className="pb-1 [overflow-wrap:anywhere]">{event.skill.summary}</p>}
        <p className="text-xs text-muted [overflow-wrap:anywhere]">
          {[
            event.source,
            event.title,
            event.executionRoute && executionRouteLabel[event.executionRoute],
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <pre
          ref={result}
          className="max-h-64 overflow-auto font-mono text-xs break-words whitespace-pre-wrap"
        >
          {detail || 'No details recorded.'}
        </pre>
      </div>
    </details>
  );
}
