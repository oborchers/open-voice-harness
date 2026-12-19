// Load-time fault injection in disposable children only. Never edit production sources.
const mutations: Record<string, { file: string; before: string; after: string }> = {
  'gate-running': {
    file: 'core/src/tool-call/effect-gate.ts',
    before:
      "if (!this.journal.running(call, this.options.boundary.now()))\n" +
      "          throw new Error('Tool execution interrupted');",
    after: 'void call;',
  },
  journal: {
    file: 'core/src/tool-call/calls.ts',
    before: 'data: structuredClone(input),',
    after: "data: { ...structuredClone(input), providerCallId: input.providerCallId + this.ids.next('call') },",
  },
  'call-recovery': {
    file: 'core/src/tool-call/calls.ts',
    before: 'this.interrupt(true);',
    after: '/* startup recovery disabled */',
  },
  'agent-double-start': {
    file: 'core/src/agent-task/tasks.ts',
    before: '    if (launch) void this.run',
    after:
      "    if (launch && key === 'project-tests') this.submit(name, prompt, key + '-duplicate', attachments, options);\n" +
      '    if (launch) void this.run',
  },
  'agent-recovery': {
    file: 'core/src/agent-task/tasks.ts',
    before: "...task,\n        state: 'unknown',",
    after: "...task,\n        state: task.state,",
  },
  'message-recovery': {
    file: 'core/src/message/delivery.ts',
    before: "this.settle(attempt.id, { outcome: 'uncertain' });",
    after: 'void attempt;',
  },
  'context-bridge': {
    file: 'server/src/ingress/voice-refresh.ts',
    before: 'this.pending = true;',
    after: 'this.pending = false; /* bridge disabled */',
  },
  'oidc-revocation': {
    file: 'core/src/access/sessions.ts',
    before: "this.db\n      .query('DELETE FROM browser_sessions WHERE context=? AND claim=? AND value=?')\n      .run(context, claim, value);",
    after: '/* durable logout disabled */',
  },
};
const name = process.env['OVH_RECOVERY_MUTATION']!;
const mutation = mutations[name];
if (!mutation) throw new Error('Unknown recovery mutation: ' + name);
Bun.plugin({
  name: 'recovery-negative-control',
  setup(build) {
    build.onLoad({ filter: /\/packages\/.*\.ts$/ }, async ({ path }) => {
      const contents = await Bun.file(path).text();
      if (!path.endsWith('/' + mutation.file)) return { contents, loader: 'ts' };
      if (!contents.includes(mutation.before))
        throw new Error('Recovery mutation anchor missing: ' + name + ' in ' + mutation.file + ': ' + mutation.before);
      const changed = contents.replace(mutation.before, mutation.after);
      if (changed === contents) throw new Error('Recovery mutation unchanged: ' + name + ' in ' + mutation.file);
      return { contents: changed, loader: 'ts' };
    });
  },
});
