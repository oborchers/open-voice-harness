import { createHmac } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { createRestrictedFile, readRestrictedFile } from './restricted-file';
import { digest, newToken } from './runtime';
import { secretFilePath, secretStore, type SecretOptions } from './secrets';

export function privateProviderKey(options: SecretOptions, reference: string, source: string) {
  if (options.providerScope === undefined || process.platform === 'win32') return;
  const name = `provider.${digest.hash(JSON.stringify([options.providerScope, reference, source]))}`;
  return {
    slot: {
      store: 'file',
      name,
      localOnly: true,
      open: () => secretStore('file', { home: options.home }),
    },
    exists() {
      try {
        lstatSync(secretFilePath(options.home, name));
        return true;
      } catch (error) {
        // An inaccessible private key must not fall through to a different source.
        return (error as NodeJS.ErrnoException).code !== 'ENOENT';
      }
    },
  };
}

type Verdict = 'verified' | 'rejected';
export function providerChecks(home: string) {
  const root = `${home}/state/provider-checks`;
  const signerPath = `${root}/signing-key`;
  const proofPath = (target: string) => `${root}/${digest.hash(target)}.check`;
  const signature = (signer: string, target: string, key: string, verdict: Verdict) =>
    createHmac('sha256', signer)
      .update(JSON.stringify([target, key, verdict]))
      .digest('hex');
  return {
    read(target: string, key: string): Verdict | undefined {
      try {
        const signer = readRestrictedFile(signerPath);
        const proof = readRestrictedFile(proofPath(target));
        return signer && proof
          ? (['verified', 'rejected'] as const).find(
              (verdict) => proof === signature(signer, target, key, verdict),
            )
          : undefined;
      } catch {
        return undefined;
      }
    },
    save(target: string, key: string, verdict: Verdict): void {
      const existing = readRestrictedFile(signerPath);
      const signer = existing ?? newToken();
      if (!existing) createRestrictedFile(signerPath, signer);
      createRestrictedFile(proofPath(target), signature(signer, target, key, verdict));
    },
  };
}
