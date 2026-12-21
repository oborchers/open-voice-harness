import { useState } from 'react';
import type { ModelRoleOverrides, ModelRoleSettings } from '@ovh/core/contracts';
import { effortLabel } from './effort-label';
import { settingSource } from './setting-source';

export type Role = 'dispatcher' | 'summary';

export type Titles = ModelRoleSettings['titles'];

export type TitleChoice = Titles['selected'];

export type SaveRoles = (input: ModelRoleOverrides) => void;

export const inherit = 'inherit';

export const providerDefault = 'provider-default';

export const roleNames = { dispatcher: 'Text model', summary: 'Summary model' };

export const titleNames = { off: 'Local title', text: 'Text model', summary: 'Summary model' };

export function modelSource(origin: string) {
  return origin === 'defaults' ? 'Built-in default' : settingSource(origin);
}

export function effortDefault(effort: string | undefined) {
  return effort ? `Provider default (${effortLabel(effort)})` : 'Provider default';
}

export function useDraft<T>(saved: T, revision: string) {
  const [draft, setDraft] = useState<{ value: T; revision: string }>();
  return [
    draft?.revision === revision ? draft.value : saved,
    (value: T) => setDraft({ value, revision }),
  ] as const;
}
