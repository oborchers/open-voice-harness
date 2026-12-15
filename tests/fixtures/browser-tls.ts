import { join } from 'node:path';

export function tlsFixture(cwd: string) {
  const key = join(cwd, 'tls.key');
  const cert = join(cwd, 'tls.crt');
  const generated = Bun.spawnSync(
    [
      'openssl',
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  if (generated.exitCode !== 0) throw new Error('Could not generate the loopback TLS fixture');
  return { key: Bun.file(key), cert: Bun.file(cert) };
}
