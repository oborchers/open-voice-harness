import type { ModelRoleOverrides } from '@ovh/core/contracts';
import { effortLabel } from './effort-label';
import { settingSource } from './setting-source';

export type SaveRoles = (input: ModelRoleOverrides) => void;

export const inherit = 'inherit';

export const providerDefault = 'provider-default';

export function modelSource(origin: string) {
  return origin === 'defaults' ? 'Built-in default' : settingSource(origin);
}

export function effortDefault(effort: string | undefined) {
  return effort ? `Provider default (${effortLabel(effort)})` : 'Provider default';
}
