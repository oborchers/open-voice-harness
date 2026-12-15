import { parseUpdateCheckPreference } from '@ovh/core';
import type { UpdateCheckPreference, UpdateSettings } from '@ovh/core/contracts';
import { readJson } from './request-json';

export interface UpdateSettingsControl {
  get(): UpdateSettings;
  set(value: UpdateCheckPreference): UpdateSettings;
}

export async function updateSettingsRoute(
  request: Request,
  settings: UpdateSettingsControl,
  access: { confirm(): boolean; revoked(): Response | undefined },
): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store' };
  if (request.method === 'GET') return Response.json(settings.get(), { headers });
  if (!access.confirm())
    return Response.json(
      { error: 'Browser confirmation required for update settings' },
      { status: 403 },
    );
  const preference = parseUpdateCheckPreference(await readJson(request));
  return access.revoked() ?? Response.json(settings.set(preference), { headers });
}
