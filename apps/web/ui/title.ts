/** The server's name for a conversation nobody has spoken in yet. */
export const emptyTitle = 'New conversation';

/** Next to the "New conversation" action, that name would read as the action. */
export function displayTitle(title: string): string {
  return title === emptyTitle ? 'Untitled' : title;
}
