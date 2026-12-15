import { useEffect, useRef, useState, type RefObject } from 'react';
import type { McpServerStatus } from '@ovh/core/contracts';
import { ApiError, type Api } from '../../platform/api';
import { Button } from '../button';
import { useConnectionForm } from './mcp-connection-form';

export function McpSelection({
  api,
  server,
  refresh,
  busy,
}: {
  api: Api;
  server: McpServerStatus;
  refresh: () => void;
  busy: boolean;
}) {
  const review = useConnectionForm();
  const summary = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (review.open) summary.current?.focus();
  }, [review.open]);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error?: true }>();
  const { name, selected, selectionRevision, transport } = server;
  async function save() {
    if (!selectionRevision) return;
    setSaving(true);
    setFeedback(undefined);
    try {
      await api.mcpSetSelected({ server: name, revision: selectionRevision, selected: !selected });
      review.close();
      setFeedback({
        message: selected ? 'Removed from calls.' : 'Selected for this working folder.',
      });
    } catch (error) {
      setFeedback({
        message:
          error instanceof ApiError && error.reason
            ? error.reason
            : 'Could not save server selection.',
        error: true,
      });
    } finally {
      setSaving(false);
      refresh();
    }
  }
  if (!selectionRevision || transport === 'unsupported') return null;
  return (
    <div className="space-y-2">
      {review.open ? (
        <SelectionReview
          server={server}
          summary={summary}
          saving={saving}
          busy={busy}
          confirm={() => void save()}
          cancel={() => review.close()}
        />
      ) : (
        <Button
          ref={review.trigger}
          variant={selected ? 'ghost' : 'primary'}
          disabled={busy || saving}
          aria-label={selected ? `Remove ${name} from calls` : `Select ${name} for calls`}
          onClick={() => {
            review.show();
            setFeedback(undefined);
          }}
        >
          {selected ? 'Remove from calls' : 'Select for calls'}
        </Button>
      )}
      {feedback && (
        <p
          role={feedback.error ? 'alert' : 'status'}
          className={`text-sm ${feedback.error ? 'text-bad' : 'text-muted'}`}
        >
          {feedback.message}
        </p>
      )}
    </div>
  );
}

function SelectionReview({
  server: { name, selected, activeTarget },
  summary,
  saving,
  busy,
  confirm,
  cancel,
}: {
  server: McpServerStatus;
  summary: RefObject<HTMLParagraphElement | null>;
  saving: boolean;
  busy: boolean;
  confirm: () => void;
  cancel: () => void;
}) {
  return (
    <div className="space-y-2 rounded-lg border border-line p-3 text-sm">
      <p ref={summary} tabIndex={-1}>
        {selected ? 'Remove' : 'Select'} <strong className="break-all">{name}</strong>
        {activeTarget && (
          <>
            {' '}
            at <code className="break-all">{activeTarget}</code>
          </>
        )}{' '}
        for calls in this working folder?
      </p>
      <p className="text-muted">
        {selected
          ? 'This stops new tool calls immediately. Tool calls already sent can finish.'
          : 'This takes effect when saved. An enabled connection can load its catalog once discovery is allowed.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={saving || busy} onClick={confirm}>
          {saving ? 'Saving…' : selected ? 'Remove server' : 'Select server'}
        </Button>
        <Button disabled={saving} onClick={cancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
