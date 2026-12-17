import { parseId } from '@ovh/core/contracts';

/** Settings pages cover the working view; they have their own addresses. */
export function isSettingsPath(path: string): boolean {
  return path === '/settings' || path.startsWith('/settings/');
}

/** The address of one conversation. It carries only its public ID. */
export function conversationPath(id: string): string {
  return `/c/${id}`;
}

/** The ID in a conversation address, readable or not. Any other address has none. */
export function conversationAt(path: string): string | undefined {
  return /^\/c\/([A-Za-z0-9_-]{1,64})$/.exec(path)?.[1];
}

/** The start view or one conversation: the places where the working view is shown. */
export function isWorkingView(path: string): boolean {
  return path === '/' || conversationAt(path) !== undefined;
}

/** Only an ID of the right shape is ever sent to the server. */
export function isConversationId(id: string): boolean {
  try {
    parseId('conv', id);
    return true;
  } catch {
    return false;
  }
}

/** Sign-in may return to settings or to one well-formed conversation. */
export function returnsAfterSignIn(path: string): boolean {
  const id = conversationAt(path);
  return isSettingsPath(path) || (id !== undefined && isConversationId(id));
}
