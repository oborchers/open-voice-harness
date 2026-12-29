import { profileText, storedExternalEnvelope, type Store } from '@ovh/core';
import type {
  CallControlInput,
  LiveAdapter,
  LiveEvent,
  RuntimeConfig,
  SessionId,
  Task,
  TaskId,
} from '@ovh/core/contracts';
import { isSpeech } from './attention-playback';

// A task runs this long before the first update.
const firstMs = 60_000;
// From the last update that was spoken.
const spokenGapMs = 120_000;
// Between two handoffs, also when the model stayed silent.
const handoffGapMs = 30_000;
const lookMs = 1000;
// Speech that starts later than this after a handoff answers something else.
const replyMs = 15_000;
const textLimit = 1500;

type TaskUpdatesAction = Extract<CallControlInput['action'], `task_updates_${string}`>;

/** The call control actions for the updates. They reach neither the browser nor its keys. */
export function isTaskUpdates(action: CallControlInput['action']): action is TaskUpdatesAction {
  return action === 'task_updates_off' || action === 'task_updates_on';
}

interface Update {
  taskId: TaskId;
  settled: number;
  agent: string;
  title: string;
  text: string;
}

interface Prepared {
  id: string;
  call: string;
  generation: number;
  at: number;
  updates: Update[];
}

function writtenLength(task: Task): number {
  const output = task.data['output'];
  return typeof output === 'string' ? output.length : 0;
}

function mark(task: Task, key: 'outputSettled' | 'outputVoided'): number {
  const value = task.data[key];
  return typeof value === 'number' ? value : 0;
}

/**
 * What running tasks wrote and finished since the last update goes to the voice model at a pause,
 * which says one sentence or nothing. It is transient: no message, inbox entry or delivery
 * attempt, so a silent model holds nothing back.
 */
export class VoiceTaskProgress {
  private call = '';
  /** What the caller asked for in this call. It goes before the setting. */
  private wanted: boolean | undefined;
  /** How far each task's text was handed to the model, or was already there when the call began. */
  private readonly known = new Map<TaskId, number>();
  private spokenAt = -Infinity;
  private handedAt = -Infinity;
  private waitUntil = 0;
  private replyUntil = 0;
  private prepared: Prepared | undefined;
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
      profile: RuntimeConfig['profile'];
      quiet(): boolean;
      handed(): void;
    },
  ) {}
  /** At most one look in a second, so that an idle tick stays cheap. */
  offer(): void {
    const now = this.options.store.voice.now();
    if (!this.due(now) || !this.allowed()) return;
    this.waitUntil = now + lookMs;
    if (!this.options.quiet()) return;
    const updates = this.updates(now);
    if (updates.length) this.hand(updates, now);
  }
  /** For the running call. A provider connection that is replaced within it keeps this. */
  turn(on: boolean): void {
    this.begin();
    this.wanted = on;
  }
  event(event: LiveEvent): void {
    const prepared = this.prepared;
    if (event.type === 'injectSent') {
      if (prepared && event.ids.includes(prepared.id)) this.sent(prepared);
    } else if (event.type === 'transcript' && event.role === 'user') this.superseded();
    else if (isSpeech(event)) this.spoke();
  }
  spoke(): void {
    const now = this.options.store.voice.now();
    if (now > this.replyUntil) return;
    this.spokenAt = now;
    this.replyUntil = 0;
  }
  /** The next words of the model answer something else. */
  superseded(): void {
    this.replyUntil = 0;
  }
  /** A new call knows what was written before it. A resumed call keeps its position. */
  begin(): void {
    const { store, sessionId } = this.options;
    const call = store.voice.callId(sessionId);
    if (call === this.call) return;
    this.call = call;
    this.wanted = undefined;
    this.known.clear();
    this.spokenAt = this.handedAt = -Infinity;
    this.waitUntil = this.replyUntil = 0;
    this.prepared = undefined;
    for (const task of this.options.store.openTasks(this.options.sessionId))
      this.known.set(task.id, writtenLength(task));
  }
  private due(now: number): boolean {
    if (now < this.waitUntil || now - this.spokenAt < spokenGapMs) return false;
    if (now - this.handedAt < handoffGapMs) return false;
    // An input that the provider still holds blocks a second one, until it is surely lost.
    return (
      !this.prepared ||
      this.prepared.generation !== this.generation() ||
      now - this.prepared.at >= handoffGapMs
    );
  }
  private allowed(): boolean {
    const { live, profile } = this.options;
    const settings = profile.live.adapters?.[profile.live.adapter ?? ''];
    const spoken = this.wanted ?? settings?.taskUpdatesSpoken !== false;
    return spoken && live.capabilities.contextInjection !== 'unsupported';
  }
  private generation(): number {
    return this.options.store.session(this.options.sessionId).providerGen;
  }
  private updates(now: number): Update[] {
    const found = this.options.store.openTasks(this.options.sessionId).flatMap((task) => {
      const { agent, title, output, createdAt } = task.data;
      const age = typeof createdAt === 'string' ? now - Date.parse(createdAt) : 0;
      if (task.state !== 'running' || age < firstMs) return [];
      const settled = mark(task, 'outputSettled');
      const from = Math.max(this.known.get(task.id) ?? 0, mark(task, 'outputVoided'));
      // Text behind the last tool call may be the final answer, which arrives as the result.
      if (typeof output !== 'string' || output.length !== settled || settled <= from) return [];
      const text = output.slice(from).trim();
      return text ? [{ taskId: task.id, settled, agent, title, text }] : [];
    });
    const share = Math.floor(textLimit / found.length);
    // The end of each text, without half a character at its start.
    return found.map((update) => {
      const end = update.text.slice(-share);
      const half = end.charCodeAt(0) >= 0xdc00 && end.charCodeAt(0) <= 0xdfff;
      return { ...update, text: half ? end.slice(1) : end };
    });
  }
  private hand(updates: Update[], now: number): void {
    const { live, profile } = this.options;
    const instruction = profile.strings['task_progress'];
    if (!instruction) return;
    const envelope = storedExternalEnvelope({
      id: `task_progress_${now}`,
      kind: 'task_progress',
      source: 'agent_tasks',
      time: new Date(now).toISOString(),
      text: JSON.stringify(
        updates.map(({ taskId, agent, title, text }) => ({ taskId, agent, title, text })),
      ),
    });
    const prepared = {
      id: envelope.id,
      call: this.call,
      generation: this.generation(),
      at: now,
      updates,
    };
    this.prepared = prepared;
    const admit = () => this.admits(prepared);
    try {
      if (
        live.inject(profileText(instruction), 'silent', admit) === false ||
        live.inject(envelope, 'spoken', admit) === false
      )
        return this.rejected(now);
    } catch {
      return this.rejected(now);
    }
    // A provider without acknowledgements may hold the input and reports when it goes out.
    if (live.capabilities.contextInjection !== 'unacknowledged') this.sent(prepared);
  }
  private rejected(now: number): void {
    this.prepared = undefined;
    this.waitUntil = now + spokenGapMs;
  }
  /** Asked again right before a held input is sent. */
  private admits(prepared: Prepared): boolean {
    const { store, sessionId } = this.options;
    const current =
      this.prepared === prepared &&
      prepared.call === store.voice.callId(sessionId) &&
      prepared.generation === this.generation() &&
      this.allowed() &&
      this.options.quiet() &&
      prepared.updates.every(({ taskId, settled }) => {
        const task = store.record(taskId) as Task;
        // Text behind the last tool call may be the final answer that has started meanwhile.
        return (
          task.state === 'running' &&
          writtenLength(task) === mark(task, 'outputSettled') &&
          mark(task, 'outputVoided') < settled
        );
      });
    if (!current && this.prepared === prepared) this.prepared = undefined;
    return current;
  }
  private sent(prepared: Prepared): void {
    const { store, sessionId } = this.options;
    const now = store.voice.now();
    this.prepared = undefined;
    this.handedAt = now;
    this.replyUntil = now + replyMs;
    for (const { taskId, settled } of prepared.updates) this.known.set(taskId, settled);
    store.recordEvent(sessionId, 'live.task_progress', {
      taskIds: prepared.updates.map(({ taskId }) => taskId),
      characters: prepared.updates.reduce((sum, { text }) => sum + text.length, 0),
      providerGen: prepared.generation,
    });
    this.options.handed();
  }
}
