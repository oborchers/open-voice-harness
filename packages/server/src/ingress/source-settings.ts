import { parseSkillSettingsInput } from '@ovh/core';
import type {
  BrowserEffectiveConfig,
  InstructionSettings,
  RuleFiles,
  SkillSettings,
  SkillSettingsInput,
} from '@ovh/core/contracts';
import { readJson } from './request-json';

export interface SourceSettingsControl {
  ruleFiles(): RuleFiles;
  instructions(reload: boolean): InstructionSettings;
  skillSettings(action: 'get' | 'reload' | SkillSettingsInput): SkillSettings;
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const unavailable = () => json({ error: 'Settings unavailable' }, 503);

export async function sourceSettingsRoute(
  request: Request,
  options: {
    browserEffectiveConfig?: () => BrowserEffectiveConfig;
    sourceSettings?: () => SourceSettingsControl;
  },
  operator: () => boolean,
  valid: () => boolean,
): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === '/v1/settings/effective')
    return options.browserEffectiveConfig ? json(options.browserEffectiveConfig()) : unavailable();
  if (path === '/v1/settings/rule-files')
    return options.sourceSettings ? json(options.sourceSettings().ruleFiles()) : unavailable();
  if (path === '/v1/settings/instructions')
    return options.sourceSettings
      ? json(options.sourceSettings().instructions(request.method === 'POST'))
      : unavailable();
  if (path !== '/v1/settings/skills') return;
  if (!options.sourceSettings) return unavailable();
  if (request.method === 'GET') return json(options.sourceSettings().skillSettings('get'));
  if (!operator()) return json({ error: 'Browser confirmation required for skill settings' }, 403);
  const action =
    request.method === 'POST' ? 'reload' : parseSkillSettingsInput(await readJson(request));
  if (!valid()) return json({ error: 'Credential expired or revoked' }, 401);
  request.signal.throwIfAborted();
  return json(options.sourceSettings().skillSettings(action));
}
