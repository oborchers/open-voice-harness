import { useState } from 'react';
import { written } from '../state/approvals';
import type { Answer } from './approval-card';
import type { Ports } from './hooks';
import { useDraft } from './use-draft';
import type { Workspace } from './workspace';

/** Requests belong to the live conversation, so only there is a question shown. */
function openQuestion({ viewed, live, board }: Workspace) {
  if (!viewed || viewed !== live) return undefined;
  const open = [...board.loose, ...board.tasks.flatMap((task) => task.approvals)];
  return open.find((item) => item.reply);
}

/**
 * What the input row writes into: a message, or the answer to the question an agent
 * waits for. A question never takes over text that is already being written.
 */
export function useInput(ports: Ports, ws: Workspace, answer: Answer | undefined) {
  const message = useDraft(
    ports,
    ws.viewed ?? 'home',
    ws.conversations.page?.attachments,
    ws.deliver,
  );
  const question = answer ? openQuestion(ws) : undefined;
  const reply = useDraft(ports, `answer ${question?.id}`, undefined, ({ text }) =>
    answer!(written(question!, text.trim())),
  );
  const [engaged, setEngaged] = useState<string>();
  const [declined, setDeclined] = useState<string>();
  const idle = !message.text && !message.files.length;
  if (question && idle && engaged !== question.id && declined !== question.id)
    setEngaged(question.id);
  // A dropped file makes it a message again, since an answer carries none.
  const answering = !!question && engaged === question.id && !message.files.length;
  const stop = () => {
    setDeclined(question?.id);
    setEngaged(undefined);
  };
  return {
    draft: answering ? reply : message,
    attach: message.add,
    ...(answering ? { asked: { question: question.question, cancel: stop } } : {}),
  };
}
