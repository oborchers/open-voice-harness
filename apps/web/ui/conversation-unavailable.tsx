import { Button } from './button';

/** The same quiet page for an unknown, deleted or foreign conversation, so it names none of them. */
export function ConversationUnavailable({
  start,
  signIn,
}: {
  start: () => void;
  /** Set when the session ended: signing in again may open the conversation. */
  signIn?: () => void;
}) {
  return (
    <section
      aria-labelledby="conversation-unavailable"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center"
    >
      <h2 id="conversation-unavailable" className="text-lg font-semibold text-balance">
        {signIn ? 'Sign in to open this conversation' : 'This conversation isn’t available'}
      </h2>
      <p className="max-w-sm text-sm text-muted text-balance">
        {signIn
          ? 'Your session has ended.'
          : 'It may have been deleted, or this browser may not be allowed to open it.'}
      </p>
      {signIn ? (
        <Button variant="primary" onClick={signIn}>
          Sign in
        </Button>
      ) : (
        <Button variant="primary" onClick={start}>
          Start a new conversation
        </Button>
      )}
    </section>
  );
}
