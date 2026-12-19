import type { Messages } from '@ovh/core';
import { ServiceUnavailable } from './api-errors';
import { principal, jobCredential, backendSender, type RequestIdentity } from './credentials';
import { messageApi, webhookNoticeApi } from './message-api';

export async function messagesRoute(
  request: Request,
  options: {
    messages?: Messages;
    mcp?: (request: Request, identity: RequestIdentity) => Promise<Response>;
  },
  identity: RequestIdentity,
): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path === '/mcp' && options.mcp) return options.mcp(request, identity);
  const paths = [
    '/v1/webhooks/notify',
    '/v1/messages/notify',
    '/v1/messages/ask',
    '/v1/messages/get',
    '/v1/messages/cancel',
  ];
  if (request.method !== 'POST' || !paths.includes(path)) return;
  if (!options.messages) throw new ServiceUnavailable('Back-channel unavailable');
  if (path === '/v1/webhooks/notify')
    return webhookNoticeApi(
      request,
      options.messages,
      principal(identity),
      jobCredential(identity),
    );
  return messageApi(
    request,
    options.messages,
    principal(identity),
    jobCredential(identity),
    backendSender(identity),
  );
}
