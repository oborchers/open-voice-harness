// Load-time fault injection in disposable children only. Never edit production sources.
const mutations: Record<string, { file: string; before: string; after: string }> = {
  'gate-running': {
    file: 'core/src/effect-gate.ts',
    before: 'this.journal.running(call);',
    after: '/* running transition disabled */',
  },
  journal: {
    file: 'core/src/tool-calls.ts',
    before: 'if (prior) return { call: prior, fresh: false };',
    after: 'if (false) return { call: prior, fresh: false };',
  },
  'call-recovery': {
    file: 'core/src/tool-calls.ts',
    before: 'this.interrupt(true);',
    after: '/* startup recovery disabled */',
  },
  'agent-recovery': {
    file: 'core/src/agent-tasks.ts',
    before: "state: 'unknown',\n          data: { ...data(record.data), noticePending: true },",
    after: "state: record.state,\n          data: { ...data(record.data), noticePending: true },",
  },
  'message-recovery': {
    file: 'core/src/message-delivery.ts',
    before: "if (record.id.startsWith('att_') && record.state === 'pending')",
    after: 'if (false)',
  },
  'context-refresh': {
    file: 'server/src/ingress/voice-refresh.ts',
    before: 'if (!this.high) this.refresh();',
    after: '/* threshold refresh disabled */',
  },
  'oidc-revocation': {
    file: 'core/src/browser-sessions.ts',
    before: "this.db.query('DELETE FROM browser_sessions WHERE digest=?').run(this.digest.hash(token));",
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
