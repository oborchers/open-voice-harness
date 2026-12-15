import type { EffectiveSetting } from '@ovh/core/contracts';

const labels = {
  defaults: 'Provider default',
  profile: 'profile.toml',
  'project-profile': 'Project profile.toml',
  unlock: 'unlock.toml',
  'browser-settings': 'Folder and profile settings',
  'global-settings': 'Global settings',
  'project-settings': 'Project settings',
  environment: 'Environment',
  global: 'Global configuration',
  project: 'Project configuration',
  'command-line': 'Command line',
  listener: 'Runtime listener',
} satisfies Record<EffectiveSetting['source'] | 'global-settings' | 'project-settings', string>;

export function settingSource(origin: string) {
  if (origin.startsWith('profile:global:')) return labels.profile;
  if (origin.startsWith('profile:project:')) return labels['project-profile'];
  if (origin.startsWith('unlock:')) return labels.unlock;
  return Object.hasOwn(labels, origin) ? labels[origin as keyof typeof labels] : origin;
}
