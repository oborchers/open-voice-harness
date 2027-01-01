/** Earlier, invented conversations for a run that asks about them. */
import { realpathSync } from 'node:fs';
import type { Runtime } from './turn';

export function seedPast(runtime: Runtime, folder: string, conversations: string[][]): void {
  const { store } = runtime;
  // The runtime names its working folder without links.
  folder = realpathSync(folder);
  const current = store.conversations.selected(folder)!;
  for (const turns of conversations) {
    const { id } = store.create(folder);
    turns.forEach((text, index) =>
      store.transcript(id, {
        role: index % 2 ? 'assistant' : 'user',
        origin: 'typed',
        hearing: 'received',
        text,
      }),
    );
  }
  store.conversations.select(folder, current);
}
