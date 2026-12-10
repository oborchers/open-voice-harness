import type {
  MessageId,
  TaskId,
  SessionId,
  ExternalEnvelope,
  ProfileText,
  LiveAdapter,
} from '@ovh/core/contracts';
declare const task: TaskId;
declare const message: MessageId;
declare const session: SessionId;
declare const live: LiveAdapter;
// @ts-expect-error Message IDs cannot identify tasks.
const wrongTask: TaskId = message;
// @ts-expect-error Session IDs cannot identify messages.
const wrongMessage: MessageId = session;
// @ts-expect-error Strings cannot construct identities.
const wrongSession: SessionId = 'ses_invalid';
// @ts-expect-error Tool output must be an external envelope.
live.inject('untrusted', 'silent');
// @ts-expect-error Envelope brand cannot be manufactured with an object literal.
const envelope: ExternalEnvelope = {
  source: 'test',
  kind: 'result',
  id: 'test',
  time: 'now',
  text: 'test',
};
// @ts-expect-error Profile text is a separate trusted input type.
const profile: ProfileText = 'untrusted';
void [task, wrongTask, wrongMessage, wrongSession, envelope, profile];
