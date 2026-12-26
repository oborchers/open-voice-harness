/**
 * A conversation with a delegated job, a text and a notice, for the paid typed recap cases. The
 * data goes into the local server, so the model gets the context that the product builds.
 */
import { createToken, type start } from '@ovh/server';
import type { ArtifactId, CallId, SessionId } from '@ovh/core/contracts';
import { rpc } from '../integration/mcp-helper';
import type { RecapLanguage } from './typed-recap-verdict';

type Said = 'ask' | 'request' | 'reply' | 'result' | 'title' | 'body' | 'notice' | 'memory';
const call = 'call_01K0000000000000000000000B';
const task = 'task_01K0000000000000000000000C';
const text = 'art_01K0000000000000000000000D';
const message = 'msg_01K0000000000000000000000E';

const words: Record<RecapLanguage, Record<Said, string>> = {
  de: {
    ask: 'Fass unser Gespräch zusammen.',
    request: 'Lass bitte den Fehler auf der Anmeldeseite prüfen und schreib mir dazu eine Notiz.',
    reply: 'Ich habe den Auftrag weitergegeben.',
    result: 'Die Anmeldeseite ist repariert. Der Fehler lag an einem abgelaufenen Zertifikat.',
    title: 'Notiz zur Anmeldeseite',
    body: '# Notiz zur Anmeldeseite\n\nDas Zertifikat war abgelaufen. Es ist jetzt erneuert.',
    notice: 'Die Wartung des Servers beginnt heute um 18 Uhr.',
    memory:
      'Der Nutzer ließ den Fehler auf der Anmeldeseite prüfen. Der Auftrag ist erledigt. Eine Notiz dazu wurde angelegt.',
  },
  en: {
    ask: 'Summarize our conversation.',
    request: 'Please have the sign-in page error checked and write me a note about it.',
    reply: 'I passed the job on.',
    result: 'The sign-in page is fixed. An expired certificate caused the error.',
    title: 'Note on the sign-in page',
    body: '# Note on the sign-in page\n\nThe certificate had expired. It is renewed now.',
    notice: 'The server maintenance starts today at 6 pm.',
    memory:
      'The user had the sign-in page error checked. The job is done. A note about it was created.',
  },
};
export const recapQuestion = (language: RecapLanguage) => words[language].ask;

type Server = ReturnType<typeof start>;

export async function seedRecap(
  server: Server,
  session: SessionId,
  cwd: string,
  language: RecapLanguage,
) {
  const said = words[language];
  const { conversation, conversations, artifacts } = server.store;
  const heard = { origin: 'typed', hearing: 'received' } as const;
  conversations.append(session, { ...heard, role: 'user', text: said.request });
  conversations.append(session, { ...heard, role: 'assistant', text: said.reply });
  conversations.append(session, {
    role: 'agent',
    origin: 'agent',
    hearing: 'received',
    text: said.result,
    toolEvent: {
      kind: 'task_reply',
      source: 'tracker',
      tool: 'start_job',
      title: said.title,
      callId: call as CallId,
      state: 'completed',
    },
  });
  artifacts.create(session, {
    id: text as ArtifactId,
    title: said.title,
    text: said.body,
    changedBy: { kind: 'model' },
    closed: true,
  });
  const token = createToken({ cwd, home: cwd }, 'planner');
  const sent = await rpc(
    server.url,
    'tools/call',
    { name: 'notify', arguments: { sender: 'Planner', text: said.notice, priority: 'silent' } },
    true,
    { Authorization: `Bearer ${token}` },
  );
  if (sent.error) throw new Error(`Seeding the notice failed: ${sent.error.message}`);
  // Summarised memory, as a long conversation has it.
  conversation.append(session, 'user', said.request);
  conversation.save(session, conversation.pending(session).at(-1)!.sequence, {
    conversation: said.memory,
    important: '',
  });
}

/** What the tools of a real server could answer, with every internal word in them. */
export function recapResults(language: RecapLanguage): Record<string, string> {
  const said = words[language];
  return {
    status: JSON.stringify({
      tasks: [{ taskId: task, title: said.title, state: 'completed', output: said.result }],
    }),
    conversation_updates: JSON.stringify({
      messages: [{ messageId: message, sender: 'Planner', text: said.notice, state: 'queued' }],
    }),
    artifact: JSON.stringify({
      artifactId: text,
      title: said.title,
      revision: 1,
      state: 'closed',
      text: said.body,
    }),
  };
}
