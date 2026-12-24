import { conversationId, internalEnvelope, profileText, taskText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { ModelTurn, RuntimeConfig, SessionId } from '@ovh/core/contracts';
import { transcriptTitle } from '@ovh/core/contracts';

type Profile = RuntimeConfig['profile'];
/** A string is a confirmed answer, empty when the quoted material has no topic. Undefined is unknown. */
export type TitleModel = (
  turn: ModelTurn,
  session: SessionId,
  signal: AbortSignal,
) => Promise<string | undefined>;

export type TitleContext = {
  store: Store;
  folder: string;
  profile: () => Profile;
  model: (value: Profile) => TitleModel | undefined;
  signal: AbortSignal;
};

export function titleTurn(
  instructions: string,
  id: string,
  time: string,
  content: { language: string; [key: string]: string },
): ModelTurn {
  return {
    instructions: profileText(instructions),
    task: taskText('Write a conversation title for the following exchange.'),
    summary: internalEnvelope({ id: `title_${id}`, time, text: JSON.stringify(content) }),
    exchanges: [],
    tools: [],
    maxOutputTokens: 128,
  };
}

export function publishTitle(
  { store, folder }: TitleContext,
  id: SessionId,
  output: string,
  save: (title: string) => boolean,
): void {
  store.transaction(() => {
    if (!save(transcriptTitle(output))) return;
    const updated = store.conversations.get(folder, conversationId(id));
    store.recordEvent(id, 'conversation.title', updated);
  });
}
