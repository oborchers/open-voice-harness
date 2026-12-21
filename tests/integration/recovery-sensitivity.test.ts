import { expect, test } from 'bun:test';

// Each control reruns a real recovery assertion with one fault injected during
// child module loading. Independent children avoid changing shared source files.
const controls = [
  ['journal', 'SIGKILL at complete tool effect', 'recovery-process'],
  ['call-recovery', 'SIGKILL at pending tool effect', 'recovery-process'],
  ['agent-double-start', 'ACP stores one result', 'agent-continuation'],
  ['agent-recovery', 'SIGKILL after agent submission', 'recovery-process'],
  ['message-recovery', 'SIGKILL closes handed-off delivery', 'recovery-process'],
  ['context-bridge', 'context pressure bridges compacted conversation', 'recovery-process'],
  ['oidc-revocation', 'SIGKILL retains OIDC login', 'oidc'],
] as const;
for (const [mutation, pattern, suite] of controls) {
  test(`recovery assertion rejects ${mutation}`, async () => {
    const child = Bun.spawn(
      [
        process.execPath,
        'test',
        '--test-name-pattern',
        pattern,
        `tests/integration/${suite}.test.ts`,
      ],
      {
        env: { ...process.env, OVH_RECOVERY_MUTATION: mutation },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    try {
      const [stdout, stderr, status] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      const output = stdout + stderr;
      if (/Recovery mutation (anchor missing|unchanged)/.test(output))
        throw new Error(`Broken negative control fixture (${mutation}):\n${output}`);
      expect(status).toBe(1);
      // A loader error, crash or timeout is not evidence that an assertion works.
      expect(output).toContain('error: expect(received)');
      expect(output).toContain('(fail) ' + pattern);
      expect(output).not.toContain('timed out');
      if (mutation === 'agent-double-start') {
        expect(output).toContain('Expected length: 1');
        expect(output).toContain('Received length: 2');
      }
      expect(output).toContain('0 pass');
      expect(output).toContain('1 fail');
    } finally {
      if (child.exitCode === null) child.kill();
      await child.exited;
    }
  }, 10000);
}
