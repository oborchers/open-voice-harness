import {
  parseCallLimitsInput,
  parseCostWarningPreferences,
  parseEarconSettingsInput,
  parseUpdateCheckPreference,
} from '@ovh/core';
import type {
  CallLimits,
  CallLimitsInput,
  CostWarningPreferences,
  CostWarnings,
  EarconSettings,
  EarconSettingsInput,
  UpdateCheckPreference,
  UpdateSettings,
} from '@ovh/core/contracts';
import { readJson } from './request-json';

interface Preference<Input, Settings> {
  get(): Settings;
  set(value: Input): Settings;
}

export interface BrowserPreferences {
  callLimits?: Preference<CallLimitsInput, CallLimits>;
  earconSettings?: Preference<EarconSettingsInput, EarconSettings>;
  updateSettings?: Preference<UpdateCheckPreference, UpdateSettings>;
  costWarnings?: {
    get(includeDisabled: boolean): CostWarnings;
    set(value: CostWarningPreferences): CostWarnings;
  };
}

interface Access {
  confirm(): boolean;
  revoked(): Response | undefined;
}

async function servePreference<Input, Settings>(
  request: Request,
  preference: Preference<Input, Settings> | undefined,
  access: Access,
  detail: {
    parse(value: unknown): Input;
    label: string;
    unavailable: string;
    response?: ResponseInit;
  },
): Promise<Response> {
  if (!preference) return Response.json({ error: detail.unavailable }, { status: 503 });
  if (request.method === 'GET') return Response.json(preference.get(), detail.response);
  if (!access.confirm())
    return Response.json(
      { error: `Browser confirmation required for ${detail.label}` },
      { status: 403 },
    );
  const input = await readJson(request);
  return access.revoked() ?? Response.json(preference.set(detail.parse(input)), detail.response);
}

export function browserPreferencesRoute(
  request: Request,
  settings: BrowserPreferences,
  access: Access,
): Promise<Response> | undefined {
  if (request.method !== 'GET' && request.method !== 'PUT') return;
  const url = new URL(request.url);
  switch (url.pathname) {
    case '/v1/settings/cost-warnings': {
      const costs = settings.costWarnings;
      return servePreference(
        request,
        costs && {
          get: () => costs.get(url.searchParams.get('includeDisabled') === 'true'),
          set: costs.set,
        },
        access,
        {
          parse: parseCostWarningPreferences,
          label: 'cost warnings',
          unavailable: 'Cost warnings unavailable',
          response: { headers: { 'Cache-Control': 'no-store' } },
        },
      );
    }
    case '/v1/settings/call-limits':
      return servePreference(request, settings.callLimits, access, {
        parse: parseCallLimitsInput,
        label: 'call limits',
        unavailable: 'Unavailable: call limits',
      });
    case '/v1/settings/earcons':
      return servePreference(request, settings.earconSettings, access, {
        parse: parseEarconSettingsInput,
        label: 'sound settings',
        unavailable: 'Unavailable: sound settings',
      });
    case '/v1/settings/updates':
      return servePreference(request, settings.updateSettings, access, {
        parse: parseUpdateCheckPreference,
        label: 'update settings',
        unavailable: 'Update settings unavailable',
        response: { headers: { 'Cache-Control': 'no-store' } },
      });
  }
}
