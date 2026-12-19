// Single ownership map for rank, entry and recursive completeness checks.
// Flat modules retain their existing import paths until their domain moves.
const coreOwnership = [
  {
    name: 'kernel',
    rank: 0,
    folders: ['kernel'],
    files: [
      'backend-contracts.ts',
      'envelope.ts',
      'event-scope.ts',
      'event-versions.ts',
      'json.ts',
      'kernel-errors.ts',
      'sqlite-schema.ts',
      'validation.ts',
    ],
  },
  { name: 'contracts', rank: 0, entry: false, folders: ['contracts'], files: [] },
  { name: 'generated', rank: 0, entry: false, folders: ['generated'], files: [] },
  { name: 'schema', rank: 0, entry: false, folders: ['migrations'], files: ['acp-result-file.ts'] },
  { name: 'usage', rank: 1, folders: ['usage'], files: [] },
  { name: 'access', rank: 1, folders: ['access'], files: [] },
  { name: 'settings', rank: 1, folders: ['settings'], files: [] },
  { name: 'diagnostics', rank: 1, folders: ['diagnostics'], files: [] },
  {
    name: 'conversation',
    rank: 2,
    folders: ['conversation'],
    files: [],
  },
  { name: 'call', rank: 3, folders: ['call'], files: [] },
  { name: 'request', rank: 4, folders: ['request'], files: [] },
  {
    name: 'agent-task',
    rank: 5,
    folders: ['agent-task'],
    files: [],
  },
  {
    name: 'tool-call',
    rank: 5,
    folders: ['tool-call'],
    files: [],
  },
  {
    name: 'message',
    rank: 6,
    folders: ['message'],
    files: [],
  },
  {
    name: 'inbox',
    rank: 7,
    folders: ['inbox'],
    files: [
      'conversation-outcomes.ts',
      'conversation-updates.ts',
      'inbox-preferences.ts',
      'inbox-queries.ts',
      'inbox-rows.ts',
      'model-inbox-read.ts',
      'operator-inbox.ts',
      'project-inbox.ts',
      'inbox-ports.d.ts',
    ],
  },
  {
    name: 'composition',
    rank: 8,
    folders: ['composition'],
    files: [
      'index.ts',
      'store.ts',
      'store-views.ts',
      'conversation-deletion.ts',
      'runtime-composition.ts',
      'runtime-composition-ports.d.ts',
      'tool-transcript.ts',
    ],
  },
];

module.exports = { coreOwnership };
