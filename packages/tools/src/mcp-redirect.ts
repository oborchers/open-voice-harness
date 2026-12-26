import { OAuthClientInformationFullSchema } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { JsonValue, McpRuntime, McpSource } from '@ovh/core/contracts';

type Grant = { [key: string]: JsonValue };
interface Selection {
  source: McpSource;
  runtime: Pick<McpRuntime, 'callback'>;
  /** The grant of the running sign-in. A client registered for another address is removed. */
  grant: Grant;
  /** The grant as it was before the sign-in started. */
  stored: Grant;
  fallback: string;
  receive: (code: string, state: string) => Promise<boolean>;
  browserRedirect: string | undefined;
}

/** Chooses the address that the provider returns to, and listens there unless the browser does. */
export function selectRedirect(selection: Selection) {
  const { grant, stored, browserRedirect } = selection;
  const registered = stored['tokens'] ? registeredRedirect(grant) : undefined;
  if (browserRedirect) {
    if (registered !== browserRedirect) delete grant['client'];
    grant['browser'] = true;
    return { redirect: browserRedirect, listener: undefined };
  }
  if (stored['browser'] === true) delete grant['client'];
  delete grant['browser'];
  const listener = bindCallback(selection, stored['browser'] === true ? undefined : registered);
  return { redirect: listener.url, listener };
}

function bindCallback(selection: Selection, registered: string | undefined) {
  const { source, runtime, grant, fallback, receive } = selection;
  const configured = source.config.oauth_redirect_uri;
  if (configured && registered && configured !== registered) delete grant['client'];
  try {
    return runtime.callback(configured ?? registered ?? fallback, receive, source.name);
  } catch (error) {
    if (configured || !registered || (error as { code?: string }).code !== 'EADDRINUSE')
      throw error;
    delete grant['client'];
    return runtime.callback(fallback, receive, source.name);
  }
}

function registeredRedirect(grant: Grant): string | undefined {
  const saved = grant['redirect'];
  if (typeof saved === 'string') return saved;
  const client = OAuthClientInformationFullSchema.safeParse(grant['client']);
  return client.success ? client.data.redirect_uris[0] : undefined;
}
