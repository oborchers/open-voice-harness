import {
  parseCallLimitsInput,
  parseCanvasPreview,
  parseCostWarningPreferences,
  parseEarconSettingsInput,
  parseUpdateCheckPreference,
} from '@ovh/core';
import type {
  CallLimits,
  CallLimitsInput,
  CanvasPreview,
  CostWarningPreferences,
  CostWarnings,
  EarconSettings,
  EarconSettingsInput,
  UpdateCheckPreference,
  UpdateNotice,
  UpdateSettings,
} from '@ovh/core/contracts';
import { readJson } from './request-json';

interface Preference<Input, Settings> {
  get(): Settings | Promise<Settings>;
  set(value: Input): Settings | Promise<Settings>;
}

/** The switch of the canvas preview: the server's one gate for every canvas surface. */
export interface CanvasGate extends Preference<CanvasPreview, CanvasPreview> {
  enabled(): boolean;
  /** The answer to a canvas route while the preview is off. */
  rejection(request: Request): Response | undefined;
  /** The result of a canvas tool while the preview is off. */
  refusal(tool: string): { code: string; error: string } | undefined;
}

export interface BrowserPreferences {
  canvas?: CanvasGate;
  callLimits?: Preference<CallLimitsInput, CallLimits>;
  earconSettings?: Preference<EarconSettingsInput, EarconSettings>;
  updateSettings?: Preference<UpdateCheckPreference, UpdateSettings> & { notice(): UpdateNotice };
  costWarnings?: {
    get(includeDisabled: boolean): Promise<CostWarnings>;
    set(value: CostWarningPreferences): Promise<CostWarnings>;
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
  if (request.method === 'GET') return Response.json(await preference.get(), detail.response);
  if (!access.confirm())
    return Response.json(
      { error: `Browser confirmation required for ${detail.label}` },
      { status: 403 },
    );
  const input = await readJson(request);
  return (
    access.revoked() ?? Response.json(await preference.set(detail.parse(input)), detail.response)
  );
}

function updateNotice(settings: BrowserPreferences): Response {
  return Response.json(settings.updateSettings?.notice() ?? {}, {
    headers: { 'Cache-Control': 'no-store' },
  });
}

export function browserPreferencesRoute(
  request: Request,
  settings: BrowserPreferences,
  access: Access,
): Promise<Response> | undefined {
  if (request.method !== 'GET' && request.method !== 'PUT') return;
  const url = new URL(request.url);
  switch (url.pathname) {
    case '/v1/settings/updates/notice':
      return request.method === 'GET' ? Promise.resolve(updateNotice(settings)) : undefined;
    case '/v1/settings/cost-warnings': {
      const costs = settings.costWarnings;
      return servePreference<CostWarningPreferences, CostWarnings>(
        request,
        costs && {
          get: () => costs.get(url.searchParams.get('includeDisabled') === 'true'),
          set: (value) => costs.set(value),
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
    case '/v1/settings/canvas':
      return servePreference<CanvasPreview, CanvasPreview>(request, settings.canvas, access, {
        parse: parseCanvasPreview,
        label: 'canvas preview',
        unavailable: 'Unavailable: canvas preview',
        response: { headers: { 'Cache-Control': 'no-store' } },
      });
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
