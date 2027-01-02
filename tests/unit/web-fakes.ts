import { mergeTexts } from '@ovh/core/contracts';
import type {
  CanvasItem,
  AudioContext,
  CapabilitySettings,
  AgentModelEntry,
  AgentOptions,
  AgentOptionsInput,
  Artifact,
  AttachmentId,
  AttachmentPolicy,
  TypedMessageInput,
  TypedMessage,
  Event,
  Snapshot,
  Task,
  UserRequestAnswer,
  ConversationId,
  ConversationSelection,
  Decision,
  Document as Sheet,
  DecisionAnswer,
  FileDownloadTicket,
  SessionId,
  CanvasCommand,
  CanvasResult,
} from '@ovh/core/contracts';
import type { Api } from '../../apps/web/platform/api';
import type { HistoryRead } from '../../apps/web/platform/history-read';
import type { BrowserEnv, SetupProgress } from '../../apps/web/platform/browser';
import { createCall } from '../../apps/web/platform/call';
import type { EventConsumer } from '../../apps/web/platform/events';
import type { Phase } from '../../apps/web/state/call';
import type {
  Conversation,
  ConversationView,
  InboxItem,
  InboxStatus,
  TranscriptEntry,
} from '@ovh/core/contracts';
import type { Ports } from '../../apps/web/ui/hooks';

/** What the server returns for a window read, from a whole fake history. */
function slice(
  view: { conversation: Conversation; entries: TranscriptEntry[] },
  read: HistoryRead,
  limit = 50,
): ConversationView {
  const all = view.entries;
  let from: number;
  let to = all.length;
  if ('latest' in read) from = Math.max(0, all.length - limit);
  else if ('before' in read) {
    to = all.filter(({ sequence }) => sequence < read.before).length;
    from = Math.max(0, to - limit);
  } else if ('around' in read) {
    const at = all.findIndex(({ sequence }) => sequence >= read.around);
    const middle = at < 0 ? all.length : at;
    from = Math.max(0, Math.min(middle - Math.floor(limit / 2), all.length - limit));
    to = Math.min(all.length, from + limit);
  } else {
    from = all.filter(({ sequence }) => sequence <= read.after).length;
    to = Math.min(all.length, from + limit);
  }
  const entries = all.slice(from, to);
  return {
    conversation: view.conversation,
    entries,
    ...(from > 0 && !('after' in read) ? { previousCursor: all[from]!.sequence } : {}),
    ...(to < all.length ? { nextCursor: all[to - 1]!.sequence } : {}),
  };
}

export const session = (n: number) => `ses_${String(n).padStart(26, '0')}`;
/** A status whose unread notices equal the given number. */
export const inboxStatus = (unread: number): InboxStatus => {
  const none = { unread: 0, read: 0 };
  return {
    unreadCount: unread,
    counts: { notice: { unread, read: 0 }, question: none, result: none, artifact: none },
  };
};

export const conversationId = (n: number) =>
  `conv_${String(n).padStart(26, '0')}` as ConversationId;
const at = '2026-12-12T13:00:00.000Z';

const conversation = (n: number, title: string): Conversation => ({
  id: conversationId(n),
  sessionId: session(n) as SessionId,
  title,
  createdAt: at,
  lastActivityAt: at,
});
export const entry = (
  n: number,
  sequence: number,
  role: TranscriptEntry['role'],
  text: string,
): TranscriptEntry => ({
  sequence,
  conversationId: conversationId(n),
  time: at,
  role,
  text,
  origin: role === 'agent' ? 'agent' : 'voice',
  hearing: role === 'user' ? 'received' : 'uncertain',
});
export const snapshot = (n: number, tasks: Task[] = []): Snapshot =>
  ({
    session: {
      id: session(n),
      conversationId: conversationId(n),
      folder: '/work/inventory',
      state: 'live',
      clientGen: 0,
      providerGen: 0,
      backendGen: 0,
      playbackEpoch: 0,
    },
    tasks,
    requests: [],
    messages: [],
    watermark: 0,
    inboxVersion: 0,
    historyVersion: 0,
  }) as unknown as Snapshot;
export const record = (data: unknown) =>
  ({ type: 'record.changed', sessionId: session(1), data }) as unknown as Event;
export const spoken = (value: TranscriptEntry) =>
  ({
    type: 'conversation.transcript',
    sessionId: value.conversationId.replace(/^conv_/, 'ses_'),
    data: value,
  }) as unknown as Event;

export const task = (state = 'waiting_input') =>
  ({
    id: 'task_00000000000000000000000001',
    sessionId: session(1),
    conversationId: conversationId(1),
    state,
    data: {
      agent: 'Claude',
      title: 'Fix the import test',
      activity: {
        freshness: 'current',
        truncated: true,
        plan: [{ content: 'Reproduce', status: 'completed' }],
        toolCalls: [
          { toolCallId: 'a', title: 'parse.ts', kind: 'read', status: 'in_progress' },
          { toolCallId: 'b', title: 'other', kind: 'other', status: 'odd' },
          { toolCallId: 'c', title: 'child', kind: 'other', status: 'pending', isSubagent: true },
        ],
        subagents: [{ id: 's', title: 'Check samples', status: 'running' }],
      },
    },
  }) as unknown as Task;
export const permission = (state = 'open') => ({
  id: 'req_00000000000000000000000001',
  sessionId: session(1),
  kind: 'permission',
  state,
  data: {
    input: {
      taskId: task().id,
      correlationId: 'call',
      question: 'Run a command?',
      options: [
        { id: 'allow', label: 'Allow', kind: 'allow_once' },
        { id: 'deny', label: 'Deny', kind: 'reject_once' },
      ],
      approval: { action: 'execute', target: 'bun test', context: 'here' },
      details: {},
    },
  },
});

interface FakeEnv extends BrowserEnv {
  route: FakeRoute;
  values: Map<string, string>;
  queries: Set<string>;
  hide: () => void;
  refreshPage: () => void;
  /** Runs every live interval once. */
  tick: () => void;
  dark: boolean;
  released: number;
  sounds: { path: string; ended: () => void; stopped: boolean }[];
  failSound: boolean;
  change: () => void;
}
type FakeRoute = BrowserEnv['route'] & {
  pop: () => void;
  forward: () => void;
  /** What Back does to the newest layer or menu. */
  dismiss: () => void;
};
/** An address history with a position, so back and forward behave like a browser's. */
function fakeRoute(): FakeRoute {
  const entries: { path: string; data?: unknown }[] = [{ path: '/' }];
  let at = 0;
  let last = '/';
  const watchers = new Set<() => void>();
  const layers: (() => void)[] = [];
  const settings = (path: string) => /^\/(settings|canvas)(\/|$)/.test(path);
  const here = () => entries[at]!;
  const changed = () => {
    if (!settings(here().path)) last = here().path;
    watchers.forEach((work) => work());
  };
  const push = (path: string, data?: unknown) => {
    entries.length = at + 1;
    entries.push({ path, ...(data === undefined ? {} : { data }) });
    at++;
    changed();
  };
  const replace = (path: string) => {
    entries[at] = { path };
    changed();
  };
  const move = (delta: number) => {
    const next = at + delta;
    if (next < 0 || next >= entries.length) return;
    at = next;
    changed();
  };
  return {
    path: () => new URL(here().path, 'http://localhost').pathname,
    search: () => new URL(here().path, 'http://localhost').search,
    navigate: replace,
    go: push,
    replace,
    home: () => {
      entries.length = at + 1;
      replace(last);
    },
    view: (path, mode = 'push', data) => {
      last = path;
      if (settings(here().path)) return;
      if (mode === 'replace' || here().path === path)
        entries[at] = { path, ...(data === undefined ? {} : { data }) };
      else return push(path, data);
      changed();
    },
    data: () => here().data,
    layer: (close) => {
      layers.push(close);
      return () => void layers.splice(layers.indexOf(close), 1);
    },
    dismiss: () => layers.at(-1)?.(),
    link: (path) => new URL(path, 'http://localhost').href,
    pop: () => move(-1),
    forward: () => move(1),
    back: (fallback) => {
      if (at === 0) return replace(fallback);
      move(-1);
    },
    watch: (work) => {
      watchers.add(work);
      return () => watchers.delete(work);
    },
  };
}

function fakeEnv(queries: string[] = []): FakeEnv {
  const hidden = new Set<() => void>();
  const pageWatchers = new Set<() => void>();
  const watchers = new Set<() => void>();
  const intervals = new Set<() => void>();
  let ids = 0;
  let setupProgress: SetupProgress | undefined;
  const env: FakeEnv = {
    microphoneMeter: () => Promise.resolve({ level: () => 0.4 }),
    outputs: { supported: () => false, list: () => Promise.resolve([]) },
    testOutput: () => Promise.resolve(),
    microphones: {
      list: () => Promise.resolve([]),
      allow: () => Promise.resolve([]),
      watch: () => () => {},
    },
    readSetupProgress: () => setupProgress,
    writeSetupProgress: (step) => {
      setupProgress = step;
    },
    sounds: [],
    failSound: false,
    sound(path, ended) {
      const sound = { path, ended, stopped: false };
      env.sounds.push(sound);
      return {
        play: () =>
          env.failSound ? Promise.reject(new Error('Audio unavailable')) : Promise.resolve(),
        stop: () => {
          sound.stopped = true;
        },
      };
    },
    values: new Map(),
    route: fakeRoute(),
    queries: new Set(queries),
    dark: false,
    stored: (key) => env.values.get(key),
    store: (key, value) => void env.values.set(key, value),
    matches: (query) => env.queries.has(query),
    watch(_query, changed) {
      watchers.add(changed);
      return () => watchers.delete(changed);
    },
    theme: (dark) => {
      env.dark = dark;
    },
    preview: (file) => ({ url: `blob:${file.size}`, release: () => void env.released++ }),
    released: 0,
    uuid: () => `key-${++ids}`,
    copy: (text) => Promise.resolve(void env.values.set('clipboard', text)),
    download: () => {},
    later(work) {
      let cancelled = false;
      queueMicrotask(() => !cancelled && work());
      return () => {
        cancelled = true;
      };
    },
    every(_milliseconds, work) {
      intervals.add(work);
      return () => intervals.delete(work);
    },
    pageVisible: () => true,
    online: () => true,
    watchPage(work) {
      pageWatchers.add(work);
      return () => pageWatchers.delete(work);
    },
    refreshPage: () => [...pageWatchers].forEach((work) => work()),
    tick: () => [...intervals].forEach((work) => work()),
    preventCallOverscroll: () => () => {},
    onPageHide(work) {
      hidden.add(work);
      return () => hidden.delete(work);
    },
    hide: () => [...hidden].forEach((work) => work()),
    change: () => [...watchers].forEach((work) => work()),
  };
  return env;
}

export interface Fakes {
  ports: Ports;
  env: FakeEnv;
  log: string[];
  answers: UserRequestAnswer[];
  sent: TypedMessageInput[];
  /** Idempotency keys of uploads and messages, in call order. */
  keys: string[];
  policy: AttachmentPolicy;
  /** Processing state that reading a typed message returns. */
  states: Record<string, TypedMessage>;
  /** Stored transcripts by conversation ID. */
  histories: Record<string, TranscriptEntry[]>;
  /** Shown texts by their ID. */
  artifacts: Record<string, Artifact>;
  /** The questions the server lists, the ones it holds beside that and the answers it got. */
  decisions: Decision[];
  carriedOut: Decision[];
  /** The current sheets of the server. */
  documents: Sheet[];
  /** The items of the canvas with their places, and the commands it got. */
  canvasItems: CanvasResult['items'];
  /** What lies on the workbench, and what a command for it does. */
  benchItems: CanvasResult['items'];
  onCommand: ((command: CanvasCommand) => void) | undefined;
  commands: CanvasCommand[];
  /** The files of the working folder, by ID. */
  basisFiles: Record<string, FileDownloadTicket>;
  answered: { id: string; answer: DecisionAnswer }[];
  /** What the server does with an answer. Unset, it takes it. */
  take: Api['answerDecision'] | undefined;
  canvasPreview: boolean;
  events: () => EventConsumer;
  /** The device reporting whether provider audio is audible. */
  playing: (playing: boolean) => void;
  status: (key: string, phase?: Phase, message?: string) => void;
  context: (snapshot: AudioContext | undefined) => void;
  fail: Set<string>;
  busy: Task[];
  /** Pending work the next call start or older page waits for. */
  gate: Promise<void>;
  /** Pending work a new conversation waits for. */
  slow: Promise<void>;
  auth: 'none' | 'signed-in' | 'signed-out';
  mode: 'ask' | 'auto';
  capabilities: CapabilitySettings;
  /** The agents whose model the settings can show, and what a look at their options returns. */
  agentModels: AgentModelEntry[];
  agentOptions: (input: AgentOptionsInput, signal?: AbortSignal) => Promise<AgentOptions>;
}

const capabilitySettings = (): CapabilitySettings => ({
  file: '/fixture/profiles/default/unlock.toml',
  pending: false,
  tools: (['read', 'glob', 'grep', 'web_fetch', 'write', 'edit', 'bash'] as const).map((name) => ({
    name,
    enabled: false,
  })),
  allTools: false,
  agents: [
    { name: 'claude', detected: true, runner: true, handWork: false },
    { name: 'codex', detected: false, runner: true, handWork: false },
  ],
  otherAgents: [],
  search: {
    mode: 'off',
    choices: [
      { id: 'first', label: 'First Search', needs: 'key' },
      { id: 'own', label: 'Own Search', needs: 'url' },
    ],
  },
  locked: [],
  mcpUrl: 'http://127.0.0.1:7878/mcp',
  tokens: [],
});
/** Speech appears at once unless a test asks for the word by word reveal. */
export function fakes(queries: string[] = [], motion = false): Fakes {
  const list = [conversation(1, 'Import test'), conversation(2, 'Release notes')];
  const histories: Record<string, TranscriptEntry[]> = {
    [conversationId(2)]: [entry(2, 1, 'user', 'Write the notes'), entry(2, 2, 'assistant', 'Done')],
  };
  let consumer: EventConsumer | undefined;
  let report: (key: string, message?: string) => void = () => {};
  let phase: Phase = 'idle';
  let selected = 1;
  const value: Fakes = {
    capabilities: capabilitySettings(),
    agentModels: [],
    agentOptions: () => Promise.resolve({ status: 'listed', models: [], efforts: [] }),
    env: fakeEnv(motion ? queries : [...queries, '(prefers-reduced-motion: reduce)']),
    log: [],
    answers: [],
    sent: [],
    keys: [],
    states: {},
    histories,
    artifacts: {},
    decisions: [],
    carriedOut: [],
    documents: [],
    canvasItems: [],
    benchItems: [],
    onCommand: undefined,
    commands: [],
    basisFiles: {},
    answered: [],
    take: undefined,
    canvasPreview: false,
    policy: { maxBytes: 100, maxPerMessage: 2, mediaTypes: ['image/png', 'text/plain'] },
    fail: new Set(),
    busy: [],
    gate: Promise.resolve(),
    playing: () => {},
    context: () => {},
    slow: Promise.resolve(),
    auth: 'none',
    mode: 'ask',
    events: () => consumer!,
    status(key, next, message) {
      if (next) phase = next;
      report(key, message);
    },
    ports: undefined as unknown as Ports,
  };
  const run = <T>(name: string, result: () => T): Promise<T> => {
    value.log.push(name);
    return value.fail.has(name) ? Promise.reject(new Error(name)) : Promise.resolve(result());
  };
  const selection = (n: number) => {
    selected = n;
    return {
      conversation: list.find((c) => c.id === conversationId(n))!,
      snapshot: snapshot(n),
    } as ConversationSelection;
  };
  const stock = Object.fromEntries(
    ['dialing', 'ready', 'ended', 'lost', 'restored', 'standby', 'wake', 'working'].map((name) => [
      name,
      `/earcons/${name}.wav`,
    ]),
  );
  let sounds: import('@ovh/core/contracts').EarconSettings = {
    values: {
      enabled: true,
      assets: Object.fromEntries(Object.keys(stock).map((name) => [name, 'stock'] as const)),
    },
    defaults: {
      enabled: true,
      assets: Object.fromEntries(Object.keys(stock).map((name) => [name, 'stock'] as const)),
    },
    overrides: {},
    stockPreviews: stock,
    previews: stock,
    profilePreviews: stock,
    origins: { enabled: 'defaults' },
    applies: 'next-call',
  };
  const skillSelection = {
    skill_sources: { value: [], origin: 'defaults' },
    skill_paths: { value: [], origin: 'defaults' },
  };
  const api: Api = {
    inbox: {
      status: () => Promise.resolve(inboxStatus(0)),
      readAll: () => Promise.resolve(inboxStatus(0)),
      setRead: (item, readState) => Promise.resolve({ ...item, readState } as InboxItem),
      // What the user saw goes to the same fake state as a press of the read button.
      seen: async ({ items }) => ({
        items: await Promise.all(items.map((item) => api.inbox.setRead(item, 'read'))),
      }),
      list: () => Promise.resolve({ items: [] }),
      detail: () => Promise.resolve(null),
      hide: () => Promise.reject(new Error('No inbox fixture configured')),
    },
    conversationFolders: () => Promise.resolve({ folders: [] }),
    createConversationFolder: (name) => Promise.resolve({ id: 1, name }),
    renameConversationFolder: (id, name) => Promise.resolve({ id, name }),
    deleteConversationFolder: (id) => Promise.resolve({ id, name: 'Folder' }),
    moveConversation: () => Promise.reject(new Error('No folder fixture configured')),
    organizeConversation: () => Promise.reject(new Error('No organization fixture configured')),
    callStatus: () => Promise.resolve({ call: null }),
    endDisplayedCall: () => Promise.resolve({ ended: false }),
    instructions: () =>
      Promise.resolve({
        active: null,
        next: {
          loadedAt: at,
          levels: [{ kind: 'global-rule', folder: '~/.ovh', file: null, shadowed: [] }],
        },
        projectTrusted: false,
        skills: [],
      }),
    reloadInstructions: () => api.instructions(),
    skillSettings: () =>
      Promise.resolve({
        active: null,
        next: { loadedAt: at, entries: [], roots: [] },
        projectTrusted: false,
        selection: skillSelection,
        global: skillSelection,
        folder: null,
        project: null,
      }),
    reloadSkills: () => api.skillSettings(),
    saveSkillSettings: () => api.skillSettings(),
    mcpSettings: () =>
      Promise.resolve({
        servers: [],
        configFiles: ['~/.ovh/mcp.toml'],
        configError: false,
        profileFile: '~/.ovh/profiles/work/profile.toml',
      }),
    mcpSignIn: () => Promise.resolve({ authorizationUrl: 'https://example.test/authorize' }),
    mcpSaveConnection: () => Promise.resolve({ saved: true, restartRequired: false }),
    mcpSetEnabled: () => Promise.resolve({ saved: true, restartRequired: false }),
    mcpCheckSaved: () => Promise.resolve({ status: 'ok', target: 'https://example.test/mcp' }),
    mcpSetSelected: () => Promise.resolve({ saved: true, restartRequired: false }),
    mcpSignOut: () => Promise.resolve(),
    mcpReloadTools: () => Promise.resolve({ status: 'failed' }),
    setupStatus: () => Promise.resolve({ status: 'ready' }),
    secrets: () =>
      run('secrets', () => ({
        keys: [
          { reference: 'key', name: 'saved-key', store: 'file', set: false, writable: true },
          { reference: 'env', name: 'OPENAI_API_KEY', store: 'env', set: true, writable: false },
        ],
        providers: [
          {
            reference: 'key',
            provider: 'Google Gemini Live',
            use: 'Voice',
            slot: 'API key',
            source: 'file',
            name: 'saved-key',
            status: 'missing',
            shared: [],
            writable: true,
            separateKey: false,
            catalogCheck: true,
            writeTarget: 'fixture-key',
          },
          {
            reference: 'env',
            provider: 'OpenAI GPT-Live',
            use: 'Voice',
            slot: 'API key',
            source: 'env',
            name: 'OPENAI_API_KEY',
            status: 'unverified',
            shared: [],
            writable: false,
            separateKey: false,
            catalogCheck: true,
            writeTarget: 'fixture-env',
          },
        ],
      })),
    checkSecret: () => Promise.resolve({ status: 'verified' }),
    removeSecret: () => Promise.resolve({ keys: [], providers: [] }),
    saveSecret: (reference, key) =>
      run('secret', () => void value.log.push(`secret ${reference} ${key.length}`)),
    effectiveConfig: () =>
      run('effective', () => ({
        profile: 'work',
        voice: {
          provider: { label: 'Provider', value: 'OpenAI GPT-Live', source: 'profile' },
          model: { label: 'Model', value: 'gpt-live-1.1', source: 'browser-settings' },
        },
        sections: [
          { title: 'Voice', settings: [{ label: 'Voice', value: 'nuri', source: 'unlock' }] },
          { title: 'Sounds', settings: [{ label: 'Sound cues', value: true, source: 'defaults' }] },
        ],
      })),
    saveSetup: () => Promise.resolve({ status: 'ready', store: 'env' }),
    callLimits: () =>
      Promise.resolve({
        safetyCloseAfterSeconds: { seconds: 600, inheritedSeconds: 600, origin: 'defaults' },
        maxCallSeconds: { seconds: 7200, inheritedSeconds: 7200, origin: 'defaults' },
        scope: 'folder-profile',
        applies: 'next-call',
      }),
    saveCallLimits: () => Promise.reject(new Error('Unexpected call limits save')),
    costWarnings: () =>
      Promise.resolve({
        preferences: { timeZone: 'UTC' },
        preferencesAvailable: true,
        coverageSince: '2026-12-10T12:00:00.000Z',
        periods: [],
      }),
    saveCostWarnings: () => Promise.reject(new Error('Unexpected cost warnings save')),
    canvasPreview: () => run('canvas preview', () => ({ enabled: value.canvasPreview })),
    saveCanvasPreview: () => Promise.reject(new Error('Unexpected canvas preview save')),
    updateSettings: () =>
      Promise.resolve({ enabled: true, runningVersion: '0.9.0', status: 'current' }),
    saveUpdateSettings: () => Promise.reject(new Error('Unexpected update settings save')),
    updateNotice: () => Promise.resolve({}),
    earconSettings: () => Promise.resolve(sounds),
    saveEarconSettings: (overrides) => {
      const values = {
        ...sounds.defaults,
        ...overrides,
        assets: { ...sounds.defaults.assets, ...overrides.assets },
      };
      sounds = {
        ...sounds,
        values,
        overrides,
        previews: Object.fromEntries(
          Object.entries(values.assets).map(([name, choice]) => [
            name,
            choice === 'off' ? '' : stock[name]!,
          ]),
        ),
      };
      return Promise.resolve(sounds);
    },
    liveSettings: () =>
      Promise.resolve({
        selected: 'fake',
        selectedOrigin: 'defaults',
        applies: 'next-call',
        adapters: [
          {
            descriptor: {
              id: 'fake',
              label: 'Offline test adapter',
              status: 'stable',
              configVersion: 1,
              settings: [],
            },
            values: {},
            defaults: {},
            overrides: {},
            origins: {},
            issues: [],
            selectable: true,
          },
        ],
      }),
    saveLiveSettings: async () => api.liveSettings(),
    // Like the server, the list holds at least the voices that the settings name.
    liveVoices: async (adapter) => {
      const { adapters } = await api.liveSettings();
      const fields = adapters.find(({ descriptor }) => descriptor.id === adapter)?.descriptor;
      return {
        adapter,
        language: 'en',
        languages: ['en'],
        voices: fields?.settings.find(({ key }) => key === 'voice')?.options ?? [],
        catalog: 'ready',
      };
    },
    setApprovalMode: async (mode) => {
      value.mode = mode;
      await Promise.resolve();
    },
    conversations: async (cursor) => {
      if (cursor !== undefined) await value.gate;
      return run('list', () =>
        cursor === undefined
          ? {
              conversations: list.map((item) => ({ ...item })),
              selectedId: conversationId(selected),
              nextCursor: 1,
              attachments: value.policy,
            }
          : { conversations: [conversation(3, 'Older')], selectedId: conversationId(selected) },
      );
    },
    conversation: (id) =>
      Promise.resolve({ ...(list.find((c) => c.id === id) ?? conversation(3, 'Older')) }),
    searchConversations: () => Promise.resolve({ hits: [] }),
    view: (id) =>
      run('view', () => ({
        conversation: list.find((c) => c.id === id) ?? conversation(3, 'Older'),
        entries: histories[id] ?? [],
      })),
    window: (id, read) =>
      api.view(id, { includeAttachmentStatus: true }).then((view) => slice(view, read)),
    conversationUsage: () =>
      Promise.resolve({
        time: { durationMs: 0, complete: true, active: false },
        costs: { knownUsd: null, complete: true, coverageSince: null, totals: [], currency: 'USD' },
      }),
    conversationArtifacts: (id) =>
      run('texts', () => ({
        artifacts: Object.values(value.artifacts)
          .filter(({ sessionId }) => sessionId === id.replace('conv_', 'ses_'))
          .sort((a, b) => b.data.updatedAt.localeCompare(a.data.updatedAt))
          .map(
            ({
              id,
              state,
              data: { title, revision, changedBy, updatedAt, received, file, topic },
            }) => ({
              ...{ id, title, revision, changedBy, updatedAt, state, ...(file && { file }) },
              ...(topic && { topic }),
              unread: received !== undefined,
            }),
          ),
      })),
    conversationTextModel: () => Promise.resolve({ selectable: true }),
    saveConversationTextModel: (_id, model) =>
      Promise.resolve({
        selectable: true,
        ...(model ? { model, override: model } : {}),
      }),
    saveConversationTextEffort: (_id, effort) =>
      Promise.resolve({
        selectable: true,
        ...(effort ? { reasoningEffort: effort } : {}),
      }),
    create: async () => {
      const created = await run('create', () => selection(1));
      await value.slow;
      return created;
    },
    rename: (id, title) =>
      run('rename', () => {
        const item = list.find((entry) => entry.id === id)!;
        item.title = title;
        item.titleSource = 'manual';
        return { ...item };
      }),
    resume: (id) => run(`resume ${id.at(-1)}`, () => selection(Number(id.at(-1)))),
    remove: (id) =>
      run('remove', () => {
        if (value.busy.length) return { busy: value.busy };
        list.splice(
          list.findIndex((c) => c.id === id),
          1,
        );
        return {};
      }),
    answer: (answer) => run('answer', () => void value.answers.push(answer)),
    decisions: () => run('decisions', () => structuredClone(value.decisions)),
    decision: (id) =>
      run(`decision ${id}`, () =>
        structuredClone([...value.decisions, ...value.carriedOut].find((one) => one.id === id)!),
      ),
    answerDecision: async (id, answer) => {
      value.log.push(`answer ${answer.kind}`);
      value.answered.push({ id, answer });
      if (value.take) return value.take(id, answer);
      const held = value.decisions.find((one) => one.id === id)!;
      const state = { answer: 'answered', question: 'clarifying', later: 'open', revoke: 'open' };
      const decision: Decision = { ...held, state: state[answer.kind] as Decision['state'] };
      value.decisions = value.decisions.map((one) => (one.id === id ? decision : one));
      return { accepted: true, decision };
    },
    referencedArtifact: (id) => run(`reference ${id}`, () => value.artifacts[id]!),
    documents: () => run('documents', () => structuredClone(value.documents)),
    shownDecision: (id, shown) => run(`shown ${id} ${shown.revision} ${shown.visible}`, () => {}),
    document: (id) => run(`document ${id}`, () => value.documents.find((one) => one.id === id)!),
    basisFile: (id) => run(`file ${id}`, () => value.basisFiles[id]!),
    basisBytes: (id) => run(`bytes ${id}`, () => new Blob([id])),
    canvasItems: (surface) =>
      run(surface ?? 'canvas', () =>
        structuredClone({ seq: 0, items: surface ? value.benchItems : value.canvasItems }),
      ),
    canvasCommand: (command) =>
      run(`canvas ${command.action}`, () => {
        value.commands.push(command);
        value.onCommand?.(command);
        return { seq: value.commands.length, items: [] };
      }),
    finishDocument: ({ id, series, edition }) =>
      run(`finish ${series} ${edition}`, () => {
        value.documents = value.documents.filter((one) => one.id !== id);
      }),
    upload: (id, file, key) =>
      run(`upload ${id.at(-1)} ${file.name} ${file.mediaType}`, () => {
        value.keys.push(key);
        return `upl_${value.keys.length}` as AttachmentId;
      }),
    message: (id, message) => run(`message ${id.at(-1)} ${message}`, () => value.states[message]!),
    downloadAttachment: (id, uploadId) =>
      run(`download ${id} ${uploadId}`, () => new Blob(['fixture'])),
    artifact: (id, input) =>
      run(`artifact ${input.action}`, () => {
        const held = value.artifacts[id]!;
        // A text that a test only streams is not held here. An answer without its ID is dropped.
        if (input.action === 'seen')
          return held
            ? { ...held, data: { ...held.data, seenRevision: input.revision! } }
            : ({ id: '' } as Artifact);
        if (input.action === 'write') {
          const text = mergeTexts(input.base!, input.text!, held.data.text);
          const data = { ...held.data, text, previous: held.data.text };
          const changedBy = { kind: 'user' as const };
          value.artifacts[id] = {
            ...held,
            data: { ...data, revision: held.data.revision + 1, changedBy },
          };
          return value.artifacts[id];
        }
        if (input.action === 'about') {
          const about = [...(held.data.about ?? []), ...input.about!.map((ref) => ({ ref }))];
          value.artifacts[id] = { ...held, data: { ...held.data, about } };
          return value.artifacts[id];
        }
        if (input.action !== 'undo') {
          const stepped = input.step && {
            data: { ...held.data, place: { ...held.data.place, step: input.step } },
          };
          return {
            ...held,
            state: input.action === 'open' ? ('open' as const) : ('closed' as const),
            ...stepped,
          };
        }
        const { previous, ...data } = held.data;
        return { ...held, data: { ...data, text: previous!, revision: input.revision! + 1 } };
      }),
    newArtifact: (input) =>
      run(`new text ${input.title}`, () => {
        const id = 'art_00000000000000000000000090' as Artifact['id'];
        const data = { title: input.title, text: input.text, revision: 1 };
        const made: Artifact = {
          id,
          sessionId: 'ses_00000000000000000000000001' as Artifact['sessionId'],
          state: 'open',
          data: { ...data, changedBy: { kind: 'user' }, updatedAt: '2027-01-02T08:00:00.000Z' },
        };
        value.artifacts[id] = made;
        value.benchItems.push({
          id: 'itm_00000000000000000000000090' as CanvasItem['id'],
          number: 90,
          ref: id,
          kind: 'artifact',
          title: input.title,
          on_canvas: false,
          pinned: false,
          views: [
            {
              class: 'bench',
              ...{ x: 5000, y: 0, w: 3800, h: 4600, z: 1 },
              ...{ shelved: false, folded: false, zoom: 100 },
            },
          ],
        });
        return made;
      }),
    deleteArtifact: (id) =>
      run('artifact delete', () => {
        delete value.artifacts[id];
      }),
    remoteTasks: () => Promise.resolve({ tasks: [] }),
    endRemoteTask: (id, call) =>
      run(`end task ${id.at(-1)} ${call}`, () => ({ status: 'cancelled' as const })),
    cancelMessage: (id, message) =>
      run(`cancel message ${id.at(-1)} ${message}`, () => value.states[message]!),
    send: (id, input, key) =>
      run(`send ${id.at(-1)}`, () => {
        value.keys.push(key);
        value.sent.push(input);
      }),
    approvalMode: () => run('mode', () => value.mode),
    capabilities: () => run('capabilities', () => value.capabilities),
    clientAccess: () =>
      run('client access', () => ({
        authMode: 'none',
        editable: true,
        issued: value.capabilities.tokens,
      })),
    changeCapabilities: (change) =>
      run(`change ${JSON.stringify(change)}`, () => value.capabilities),
    applyCapabilities: () =>
      run('apply', () => (value.capabilities = { ...value.capabilities, pending: false })),
    selectAgent: (preferredAgent) =>
      run(
        `select agent ${preferredAgent}`,
        () => (value.capabilities = { ...value.capabilities, preferredAgent }),
      ),
    checkAgent: (agent) =>
      run(`check agent ${agent}`, () => ({ status: 'passed', detail: 'Fixture handshake' })),
    agentModels: () => run('agent models', () => ({ agents: value.agentModels })),
    saveAgentModel: (change) =>
      run(`save model ${JSON.stringify(change)}`, () => {
        value.agentModels = value.agentModels.map((entry) =>
          entry.name === change.agent ? { ...entry, preference: change.preference } : entry,
        );
        return { agents: value.agentModels };
      }),
    agentOptions: (input, signal) => {
      value.log.push(`agent options ${JSON.stringify(input)}`);
      return value.agentOptions(input, signal);
    },
    codingAgentToken: (change) =>
      run(`token ${JSON.stringify(change)}`, () => ({
        settings: value.capabilities,
        ...(change.action === 'create' || change.action === 'rotate'
          ? { token: 'fixture-token' }
          : {}),
      })),
    auth: () => run('auth', () => value.auth),
  };
  value.ports = {
    api,
    env: value.env,
    subscribe(next) {
      consumer = next;
      value.log.push('subscribe');
      queueMicrotask(() => next.snapshot(snapshot(selected)));
      return () => value.log.push('disconnect');
    },
    createCall: (changed) =>
      createCall(changed, (status, claim, { output, context }) => {
        report = status;
        value.playing = output;
        value.context = context;
        return {
          get phase() {
            return phase;
          },
          async start() {
            phase = 'starting';
            status('starting');
            if (value.fail.has('start')) {
              phase = 'idle';
              throw new Error('start');
            }
            const select = claim();
            await value.gate;
            if (phase !== 'starting') return;
            await select(Promise.resolve());
            if (value.fail.has('provider')) {
              phase = 'idle';
              status('provider_unavailable');
              return;
            }
            phase = 'active';
            status('ready');
          },
          stopPlayback: () => void value.log.push('stop'),
          keepCall: () => void value.log.push('continue call'),
          mute: (muted) => void value.log.push(`mute ${muted}`),
          setSound: (off) => void value.log.push(`sound off ${off}`),
          finish() {
            value.log.push('finish');
            if (value.fail.has('finish')) return Promise.reject(new Error('finish'));
            phase = 'idle';
            status('ended');
            return Promise.resolve();
          },
        };
      }),
  };
  return value;
}
