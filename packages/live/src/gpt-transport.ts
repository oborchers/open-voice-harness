import type { LiveSecret } from '@ovh/core/contracts';

export const gptSocketOptions = {
  url: 'wss://api.openai.com/v1/live/sessions',
  // Allow the provider to return final usage after the closing command.
  closeGraceMs: 1500,
};
export const gptStoredCloseGraceMs = 10000;

export function gptAuthorization(secret: LiveSecret) {
  return { header: 'Authorization', prefix: 'Bearer ', secret };
}
