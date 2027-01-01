import { parseId } from '@ovh/core/contracts';

/** Settings pages cover the working view; they have their own addresses. */
export function isSettingsPath(path: string): boolean {
  return path === '/settings' || path.startsWith('/settings/');
}

export const canvasPath = '/canvas';

/** The canvas lists what waits for the user. Like settings it has its own address. */
export function isCanvasPath(path: string): boolean {
  return path === canvasPath;
}

/** Views that lie over the working view, which stays as it was underneath. */
export function coversWorkingView(path: string): boolean {
  return isSettingsPath(path) || isCanvasPath(path);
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

/** Sign-in may return to settings, to the canvas or to one well-formed conversation. */
export function returnsAfterSignIn(path: string): boolean {
  const id = conversationAt(path);
  return coversWorkingView(path) || (id !== undefined && isConversationId(id));
}
