import type {
  AgentActivity,
  AgentToolActivity,
  AgentPlanEntry,
  AgentSubagentActivity,
  Clock,
  JsonValue,
  Scheduler,
} from '@ovh/core/contracts';
import { object, text } from './rpc';
import { activityText } from './activity-text';
import { subagentUpdates } from './acp-subagents';

const kinds = [
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
  'other',
] as const;
const statuses = ['pending', 'in_progress', 'completed', 'failed'] as const;
function choice<T extends string>(
  value: JsonValue | undefined,
  values: readonly T[],
  fallback: T,
): T {
  return values.find((entry) => entry === value) ?? fallback;
}
const active = (call: AgentToolActivity) =>
  call.status === 'pending' || call.status === 'in_progress';

/**
 * Retains metadata only. Raw outputs never enter the task journal, and of the content
 * only the bounded text of a failed call does.
 */
export class AcpActivity {
  private calls: AgentToolActivity[] = [];
  private plan: AgentPlanEntry[] = [];
  private subagents: AgentSubagentActivity[] = [];
  private truncated = false;
  private observedAt = '';
  private cancel: (() => void) | undefined;
  private dirty = false;
  constructor(
    private readonly ports: {
      clock: Clock;
      scheduler: Scheduler;
      emit: (activity: AgentActivity) => void;
    },
  ) {}
  snapshot(freshness: AgentActivity['freshness'] = 'current'): AgentActivity | undefined {
    if (!this.observedAt) return undefined;
    return {
      subagents: this.subagents.map((child) => ({ ...child })),
      toolCalls: this.calls.map((call) => ({ ...call })),
      plan: this.plan.map((entry) => ({ ...entry })),
      truncated: this.truncated,
      observedAt: this.observedAt,
      freshness,
    };
  }
  update(update: { [key: string]: JsonValue }): void {
    const type = update['sessionUpdate'];
    let immediate: boolean;
    if (type === 'plan') immediate = this.updatePlan(update);
    else if (type === 'tool_call' || type === 'tool_call_update')
      immediate = this.updateCall(update);
    else return;
    this.observedAt = this.ports.clock.now();
    this.dirty = true;
    if (immediate) this.flush();
    if (!this.cancel)
      this.cancel = this.ports.scheduler.after(500, () => {
        this.cancel = undefined;
        this.flush();
      });
  }
  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.ports.emit(this.snapshot()!);
  }
  close(): void {
    this.cancel?.();
    this.cancel = undefined;
  }
  private updateCall(update: { [key: string]: JsonValue }): boolean {
    const id = text(update['toolCallId']);
    if (!id || id.length > 200) return false;
    const prior = this.calls.find((call) => call.toolCallId === id);
    const call = toolCall(update, prior, id);
    // Adapter-specific evidence is documented in docs/acp-acceptance.md.
    const raw = object(update['rawInput']);
    if (Object.keys(object(raw['agentsStates'])).length > 32 || text(raw['agentPath']).length > 240)
      this.truncated = true;
    let changed = false;
    for (const child of subagentUpdates(update, call)) {
      const previous = this.subagents.find((entry) => entry.id === child.id);
      changed ||= !previous || previous.status !== child.status;
      this.subagents = this.subagents.filter((entry) => entry.id !== child.id);
      this.subagents.push(child);
    }
    this.subagents.sort(
      (a, b) =>
        Number(['running', 'pending'].includes(b.status)) -
        Number(['running', 'pending'].includes(a.status)),
    );
    if (this.subagents.length > 32) {
      this.subagents.length = 32;
      this.truncated = true;
    }
    this.calls = this.calls.filter((entry) => entry.toolCallId !== id);
    this.calls.unshift(call);
    this.calls.sort((a, b) => Number(active(b)) - Number(active(a)));
    if (this.calls.length > 32) {
      this.calls.length = 32;
      this.truncated = true;
    }
    if (text(update['title']).length > 240) this.truncated = true;
    if (call.status === 'failed' && contentText(update).length > 240) this.truncated = true;
    return changed || !prior || prior.status !== call.status;
  }
  private updatePlan(update: { [key: string]: JsonValue }): boolean {
    if (!Array.isArray(update['entries'])) return false;
    const entries = update['entries'];
    const before = this.plan;
    this.plan = entries.slice(0, 32).map((value) => {
      const entry = object(value);
      if (text(entry['content']).length > 240) this.truncated = true;
      return {
        content: activityText(text(entry['content'])).slice(0, 240),
        priority: choice(entry['priority'], ['high', 'medium', 'low'], 'medium'),
        status: choice(entry['status'], ['pending', 'in_progress', 'completed'], 'pending'),
      };
    });
    if (entries.length > 32) this.truncated = true;
    return (
      before.length !== this.plan.length ||
      before.some((entry, i) => entry.status !== this.plan[i]?.status)
    );
  }
}

function toolCall(
  update: { [key: string]: JsonValue },
  prior: AgentToolActivity | undefined,
  id: string,
): AgentToolActivity {
  const name = toolName(update, prior);
  const status = choice(update['status'], statuses, prior?.status ?? 'pending');
  const reason = failureReason(update, status, prior);
  return {
    toolCallId: id,
    title:
      typeof update['title'] === 'string'
        ? activityText(update['title']).slice(0, 240)
        : (prior?.title ?? ''),
    kind: choice(update['kind'], kinds, prior?.kind ?? 'other'),
    status,
    ...(reason ? { failureReason: reason } : {}),
    isSubagent: prior?.isSubagent ?? false,
    ...(name ? { name } : {}),
    ...nesting(update, prior),
    ...(prior?.background !== undefined ? { background: prior.background } : {}),
  };
}

function failureReason(
  update: { [key: string]: JsonValue },
  status: AgentToolActivity['status'],
  prior?: AgentToolActivity,
): string | undefined {
  if (status !== 'failed') return undefined;
  return activityText(contentText(update)).slice(0, 240) || prior?.failureReason;
}

/** The text blocks of a tool call. Diffs, terminals and other blocks name no reason. */
function contentText(update: { [key: string]: JsonValue }): string {
  const content = update['content'];
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => text(object(object(block)['content'])['text']))
    .filter(Boolean)
    .join('\n')
    .trim();
}

function nesting(
  update: { [key: string]: JsonValue },
  prior?: AgentToolActivity,
): { nested?: true } {
  const parent = object(object(update['_meta'])['claudeCode'])['parentToolUseId'];
  return parent || prior?.nested ? { nested: true } : {};
}

function toolName(
  update: { [key: string]: JsonValue },
  prior?: AgentToolActivity,
): string | undefined {
  const metadata = object(object(update['_meta'])['claudeCode']);
  return (text(update['name']) || text(metadata['toolName']) || prior?.name)?.slice(0, 200);
}
