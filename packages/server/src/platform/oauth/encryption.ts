import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { environment } from '../runtime';

export function oauthEncryption(reference: string) {
  const raw = environment(reference);
  const key = Buffer.from(raw ?? '', 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== raw)
    throw new Error('Remote OAuth requires a 32-byte base64url encryption key');
  return {
    seal(context: string, value: unknown): string {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(Buffer.from(context));
      const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url');
    },
    open<T>(context: string, value: string): T {
      const data = Buffer.from(value, 'base64url');
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
        .setAAD(Buffer.from(context))
        .setAuthTag(data.subarray(12, 28));
      return JSON.parse(
        Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8'),
      ) as T;
    },
  };
}
