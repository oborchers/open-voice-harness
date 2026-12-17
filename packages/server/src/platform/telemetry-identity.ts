import { randomBytes } from 'node:crypto';

export function telemetryIdentity(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}
