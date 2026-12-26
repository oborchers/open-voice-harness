import { useId, useState, type FormEvent } from 'react';
import type { ProviderCredential, ProviderCredentialCheck } from '@ovh/core/contracts';
import { ApiError, type Api } from '../../platform/api';
import { Button } from '../button';
import { Loaded } from './loaded';
import { settingsQueries } from '../settings-queries';
import { agentLabel } from '../unlock-agents';

const statusText: Record<ProviderCredential['status'], string> = {
  no_reference: 'No key reference',
  missing: 'Key missing',
  unreadable: 'Source unreadable',
  unverified: 'Key available',
  verified: 'Model list verified',
  rejected: 'Key rejected',
};

const stores: Record<string, string> = {
  env: 'Server environment',
  bun: 'Server keychain',
  file: 'Private file on the server',
  op: '1Password',
};

const refusals: Record<number, string> = {
  400: 'This action was refused. For a key, enter a single line.',
  401: 'Your sign-in expired. Sign in again.',
  403: 'This browser may not perform that action.',
  409: 'The credential source changed. Reload the page and check which uses will be affected.',
  413: 'This value is too long.',
  429: 'Too many attempts. Try again in one minute.',
};
const reasonOf = (error: unknown, fallback: string): string =>
  (error instanceof ApiError && refusals[error.status]) || fallback;

const checked: Record<ProviderCredentialCheck['status'], { text: string; failed: boolean }> = {
  verified: {
    text: 'The provider returned its model list. Call access was not tested.',
    failed: false,
  },
  rejected: { text: 'The provider rejected the key for its model list.', failed: true },
  forbidden: {
    text: 'The provider denied permission to list models. Key validity is unconfirmed.',
    failed: true,
  },
  inconclusive: { text: 'The model list check did not finish. Try again later.', failed: true },
  missing: { text: 'The key is missing from its source.', failed: true },
  unreadable: { text: 'The key source could not be read.', failed: true },
};

function sourceHelp(entry: ProviderCredential): string | undefined {
  if (entry.status === 'unreadable') {
    const source = entry.source ? (stores[entry.source] ?? entry.source) : 'the configured source';
    return `Ask the server operator to restore access to ${source}, then reload this page.`;
  }
  if (entry.source === 'env')
    return 'Set or change this variable on the server, then restart Open Voice Harness.';
  if (entry.status === 'no_reference')
    return 'Add a credential reference in the settings for this integration if its endpoint requires a key.';
  if (!entry.writable) return 'To change this key, open Settings at the server’s local address.';
}

function KeyForm({
  entry,
  affected,
  separate,
  busy,
  save,
}: {
  entry: ProviderCredential;
  affected: string[];
  separate: boolean;
  busy: boolean;
  save: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const hint = useId();
  return (
    <form onSubmit={save} className="space-y-2">
      <p id={hint} className="text-sm text-muted">
        {separate
          ? `Save a key in a private file for ${entry.use.toLowerCase()} in this working folder.`
          : `Saving updates the key for ${entry.use.toLowerCase()}.`}{' '}
        {affected.length > 0 &&
          (separate
            ? `${affected.join(', ')} will keep using the current source.`
            : `Saving here also replaces the key for ${affected.join(', ')}.`)}
      </p>
      <div className="flex flex-wrap gap-2">
        <input
          name="value"
          type="password"
          required
          maxLength={4096}
          autoComplete="new-password"
          spellCheck={false}
          autoCapitalize="off"
          aria-label={`New key for ${entry.provider}, ${entry.use}`}
          aria-describedby={hint}
          placeholder="New API key"
          className="h-11 min-w-0 flex-[1_1_12rem] rounded-lg border border-line bg-bg px-3 text-base text-ink disabled:opacity-50"
          disabled={busy}
        />
        <Button type="submit" disabled={busy} className="whitespace-normal">
          {separate && affected.length
            ? 'Save separate key'
            : !separate && affected.length
              ? 'Save shared key'
              : 'Save key'}
        </Button>
        {entry.keyUrl && (
          <a
            className="inline-flex min-h-11 items-center px-2 text-sm text-accent underline"
            href={entry.keyUrl}
            target="_blank"
            rel="noreferrer"
          >
            Get an API key
          </a>
        )}
      </div>
    </form>
  );
}

function CheckAccess({
  entry,
  busy,
  check,
}: {
  entry: ProviderCredential;
  busy: boolean;
  check: () => void;
}) {
  const hint = useId();
  if (!entry.catalogCheck)
    return (
      <p className="text-sm text-muted">
        This integration has no model list check. Testing model access could incur usage charges.
      </p>
    );
  return (
    <div className="space-y-2">
      <p id={hint} className="text-sm text-muted">
        Lists provider models without starting a call or running billable inference.
      </p>
      <Button
        onClick={() => {
          if (!busy) check();
        }}
        aria-disabled={busy}
        className="aria-disabled:opacity-50"
        aria-describedby={hint}
      >
        Check model list access
      </Button>
    </div>
  );
}

function CredentialDetails({ entry }: { entry: ProviderCredential }) {
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-sm font-medium">
          {entry.agent ? agentLabel(entry.agent) : entry.provider}{' '}
          <span className="font-normal text-muted">
            ({entry.agent ? `${entry.use}, ${entry.slot}` : entry.use})
          </span>
        </p>
        <p
          className={
            entry.status === 'rejected' || entry.status === 'unreadable'
              ? 'text-sm text-bad'
              : 'text-sm text-muted'
          }
        >
          {statusText[entry.status]}
        </p>
      </div>
      {entry.status === 'unverified' && entry.catalogCheck && (
        <p className="text-sm text-muted">Model list not checked.</p>
      )}
      {entry.status === 'verified' && (
        <p className="text-sm text-muted">
          This use could list provider models. Call and inference access have not been tested.
        </p>
      )}
    </>
  );
}

type Editor = 'source' | 'separate' | undefined;
type Notice = { text: string; failed: boolean };
function KeyActions({
  entry,
  shared,
  busy,
  editor,
  edit,
}: {
  entry: ProviderCredential;
  shared: boolean;
  busy: boolean;
  editor: Editor;
  edit: (mode: Editor) => void;
}) {
  if (!entry.writable && !entry.separateKey) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {entry.writable && (
        <Button
          disabled={busy}
          aria-expanded={editor === 'source'}
          onClick={() => edit(editor === 'source' ? undefined : 'source')}
        >
          {entry.status === 'missing' ? 'Enter key' : 'Change key'}
        </Button>
      )}
      {entry.separateKey && (
        <Button
          disabled={busy}
          aria-expanded={editor === 'separate'}
          onClick={() => edit(editor === 'separate' ? undefined : 'separate')}
        >
          {shared ? 'Use a separate key' : 'Save a key on this server'}
        </Button>
      )}
    </div>
  );
}

interface KeyRowProps {
  entry: ProviderCredential;
  api: Api;
  affected: string[];
  sourceEditor: boolean;
  notice: Notice | undefined;
  report: (notice: Notice) => void;
  update: () => void;
}

function KeyRow({ entry, api, affected, sourceEditor, notice, report, update }: KeyRowProps) {
  const [busy, setBusy] = useState(false);
  const [editor, edit] = useState<Editor>();
  const allowed = editor === 'source' ? entry.writable : entry.separateKey;
  const run = async (label: string, fallback: string, action: () => Promise<Notice>) => {
    setBusy(true);
    report({ text: label, failed: false });
    try {
      report(await action());
      update();
    } catch (error) {
      report({ text: reasonOf(error, fallback), failed: true });
    } finally {
      setBusy(false);
    }
  };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const value = new FormData(form).get('value') as string;
    void run('Saving key…', 'The key could not be saved. Check access to its source.', async () => {
      await api.saveSecret(entry.reference, value, entry.writeTarget, editor === 'separate');
      form.reset();
      edit(undefined);
      return { text: 'Key saved.', failed: false };
    });
  };
  const check = () =>
    void run('Checking model list…', 'The check could not be completed.', async () => {
      const result = await api.checkSecret(entry.reference, entry.writeTarget);
      return checked[result.status];
    });
  return (
    <li className="space-y-3 px-4 py-4">
      <CredentialDetails entry={entry} />
      <KeyActions
        entry={{ ...entry, writable: entry.writable && sourceEditor }}
        shared={affected.length > 0}
        busy={busy}
        editor={editor}
        edit={edit}
      />
      {editor && allowed && (
        <KeyForm
          entry={entry}
          affected={affected}
          separate={editor === 'separate'}
          busy={busy}
          save={save}
        />
      )}
      {!entry.agent && !['no_reference', 'unreadable', 'missing'].includes(entry.status) && (
        <CheckAccess entry={entry} busy={busy} check={check} />
      )}
      {notice && (
        <p
          role={notice.failed ? 'alert' : 'status'}
          className={notice.failed ? 'text-sm text-bad' : 'text-sm text-muted'}
        >
          {notice.text}
        </p>
      )}
    </li>
  );
}

function KeyList({
  entries,
  api,
  update,
}: {
  entries: ProviderCredential[];
  api: Api;
  update: () => void;
}) {
  const [notices, setNotices] = useState<Record<string, Notice>>({});
  if (!entries.length)
    return (
      <p className="text-sm text-muted">
        <a className="text-accent underline" href="/">
          Open setup
        </a>{' '}
        to choose your first voice provider and add its key.
      </p>
    );
  const byReference = new Map(entries.map((entry) => [entry.reference, entry]));
  const sources = new Map<string, ProviderCredential[]>();
  for (const entry of entries) {
    const identity =
      entry.source && entry.name
        ? JSON.stringify([entry.source, entry.name, [entry.reference, ...entry.shared].sort()])
        : entry.reference;
    const uses = sources.get(identity);
    if (uses) uses.push(entry);
    else sources.set(identity, [entry]);
  }
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">
        Saving a key configures its source. Model list checks are recorded separately for each use.
        Existing connections keep their current key until they reconnect.
      </p>
      {[...sources].map(([identity, uses]) => {
        const first = uses[0]!;
        const sourceEditor = uses.find((entry) => entry.writable);
        const help = sourceHelp(sourceEditor ?? first);
        return (
          <section
            key={identity}
            aria-label={`Key source ${first.name ?? first.reference}`}
            className="space-y-2"
          >
            <h2 className="text-base font-semibold">
              {first.source ? (stores[first.source] ?? first.source) : first.provider}
            </h2>
            {first.name && (
              <p className="text-sm text-ink [overflow-wrap:anywhere]">{first.name}</p>
            )}
            {help && <p className="text-sm text-muted">{help}</p>}
            <ul className="divide-y divide-line rounded-xl border border-line">
              {uses.map((entry) => (
                <KeyRow
                  key={entry.reference}
                  entry={entry}
                  sourceEditor={entry.reference === sourceEditor?.reference}
                  notice={notices[entry.reference]}
                  report={(notice) =>
                    setNotices((current) => ({ ...current, [entry.reference]: notice }))
                  }
                  api={api}
                  affected={entry.shared.map((reference) => {
                    const other = byReference.get(reference);
                    return other ? `${other.provider} (${other.use})` : reference;
                  })}
                  update={update}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

export function ApiKeys({ api, signIn = '/auth/login' }: { api: Api; signIn?: string }) {
  return (
    <Loaded query={settingsQueries.secrets(api)} signIn={signIn}>
      {(list, update) => (
        // A key that an agent could use but nothing configures is offered on its own page.
        <KeyList
          entries={(list.providers ?? []).filter(
            ({ optional, status }) => !optional || status !== 'missing',
          )}
          api={api}
          update={update}
        />
      )}
    </Loaded>
  );
}
