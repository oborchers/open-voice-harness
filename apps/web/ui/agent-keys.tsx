import type { AgentModelEntry, ProviderCredential } from '@ovh/core/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { ApiError, type Api } from '../platform/api';
import { Button } from './button';
import { settingsQueries } from './settings-queries';
import { Skeleton } from './skeleton';
import { agentLabel } from './unlock-agents';
import { ConfirmGrant, field } from './unlock-kit';

type Quirk = NonNullable<AgentModelEntry['quirk']>;

/** What decides whether a key saved here will be used. */
const notes: Partial<Record<Quirk, string>> = {
  'never-asks': 'A sign-in stored in the agent wins over this key.',
  'changes-own-default': 'A sign-in stored in the agent wins over this key.',
  'own-mode': 'Goose also needs a provider and a model in its own settings or in the profile.',
};
const withoutKey: Partial<Record<Quirk, string>> = {
  'changes-own-default': 'With no key and no sign-in, tasks run on OpenCode’s own free models.',
};

const refusals: Record<number, string> = {
  400: 'This key was refused. Enter a single line.',
  401: 'Your sign-in expired. Sign in again.',
  403: 'Do this at the server’s local address.',
  409: 'The key source changed. Reload the page.',
  413: 'This key is too long.',
  429: 'Too many attempts. Try again in one minute.',
};

interface Notice {
  text: string;
  failed: boolean;
}

/** Saving and deleting both change what the list and the agent's model options show. */
function useKeyWrite(api: Api, agent: string) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const run = async (done: string, write: () => Promise<unknown>) => {
    setBusy(true);
    setNotice(undefined);
    try {
      await write();
      setNotice({ text: done, failed: false });
      await client.invalidateQueries({ queryKey: settingsQueries.secrets(api).queryKey });
      void client.invalidateQueries({ queryKey: ['agent-options', agent] });
      return true;
    } catch (error) {
      const known = error instanceof ApiError ? refusals[error.status] : undefined;
      setNotice({
        text: known ?? 'That did not work. Check that OVH is running and try again.',
        failed: true,
      });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, notice, run };
}

type Write = ReturnType<typeof useKeyWrite>;

function KeyInput({ label }: { label: string }) {
  return (
    <input
      name="value"
      type="password"
      required
      autoFocus
      maxLength={4096}
      autoComplete="new-password"
      spellCheck={false}
      autoCapitalize="off"
      aria-label={label}
      placeholder="Paste the key"
      className={`${field} flex-[1_1_12rem]`}
    />
  );
}

function state({ status, source, optional }: ProviderCredential) {
  if (status === 'unreadable') return { text: 'Source unreadable', tone: 'text-bad' };
  if (status === 'unverified')
    return {
      text: source === 'env' ? 'Set on the server' : 'Set',
      tone: 'text-muted',
    };
  return optional
    ? { text: 'Not set', tone: 'text-muted' }
    : { text: 'Missing', tone: 'text-warn' };
}

function KeyRow({
  api,
  entry,
  write,
  others,
}: {
  api: Api;
  entry: ProviderCredential;
  write: Write;
  /** Who else reads the same stored entry, and would get a new value too. */
  others: string[];
}) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const { text, tone } = state(entry);
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get('value') as string;
    void write
      .run(`${entry.slot} saved.`, () =>
        api.saveSecret(entry.reference, value, entry.writeTarget, false),
      )
      .then((saved) => saved && setEditing(false));
  };
  return (
    <li className="space-y-2 border-b border-line py-2 last:border-b-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <code className="min-w-0 text-sm [overflow-wrap:anywhere]">{entry.slot}</code>
        <span className={`text-sm ${tone}`}>{text}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={write.busy || !entry.writable}
          aria-expanded={editing}
          aria-label={`${entry.status === 'unverified' ? 'Change' : 'Set'} key ${entry.slot}`}
          onClick={() => setEditing(!editing)}
        >
          {entry.status === 'unverified' ? 'Change key' : 'Set key'}
        </Button>
        <Button
          variant="ghost"
          disabled={write.busy || !entry.removable}
          aria-label={`Remove key ${entry.slot}`}
          onClick={() => setAsking(true)}
        >
          Remove key
        </Button>
      </div>
      {editing && entry.writable && others.length > 0 && (
        <p className="text-sm text-warn">Saving also replaces the key for {others.join(', ')}.</p>
      )}
      {editing && entry.writable && (
        <form onSubmit={save} className="flex flex-wrap gap-2">
          <KeyInput label={`New key for ${entry.slot}`} />
          <Button type="submit" variant="primary" disabled={write.busy}>
            Save key
          </Button>
        </form>
      )}
      <ConfirmGrant
        title="Remove key?"
        action="Remove key"
        open={asking}
        close={() => setAsking(false)}
        confirm={() => {
          setAsking(false);
          void write.run(`${entry.slot} removed.`, () => api.removeSecret(entry.reference));
        }}
      >
        OVH deletes the stored value of {entry.slot}. It cannot show it to you again.
      </ConfirmGrant>
    </li>
  );
}

/** A variable that no list suggests. Only the operator at the server may name one. */
function OtherVariable({ api, agent, write }: { api: Api; agent: string; write: Write }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const variable = form.get('variable') as string;
    const value = form.get('value') as string;
    void write
      .run(`${variable} saved.`, () =>
        api.saveSecret(`agent.${agent}.${variable}`, value, '', false),
      )
      .then((saved) => saved && setOpen(false));
  };
  return (
    <div className="space-y-2">
      <Button
        variant="ghost"
        size="sm"
        className="-ml-3"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        Other variable
      </Button>
      {open && (
        <form id={id} onSubmit={save} className="space-y-2">
          <input
            name="variable"
            required
            pattern="[A-Za-z_][A-Za-z0-9_]*"
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            aria-label="Variable name"
            placeholder="Variable name, such as MY_API_KEY"
            className={field}
          />
          <div className="flex flex-wrap gap-2">
            <KeyInput label="Key for the variable" />
            <Button type="submit" variant="primary" disabled={write.busy}>
              Save key
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function sharedLabel({ agent, provider, use }: ProviderCredential) {
  return agent ? agentLabel(agent) : `${provider} (${use})`;
}

function Frame({ children }: { children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h4 id={id} className="text-sm font-medium">
        Key
      </h4>
      {children}
    </section>
  );
}

function KeyLoading({ failed, retry }: { failed: boolean; retry: () => void }) {
  if (!failed)
    return (
      <div role="status" aria-label="Loading keys">
        <Skeleton className="w-48" />
      </div>
    );
  return (
    <div className="space-y-2">
      <p role="alert" className="text-sm text-bad">
        Couldn’t load the keys.
      </p>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}

/** Only what changes a decision: whether a key saved here is used, and what runs without one. */
function KeyNotes({ quirk, rows }: { quirk: Quirk | undefined; rows: ProviderCredential[] }) {
  const fails = rows.some(({ optional, status }) => !optional && status === 'missing');
  const warning = fails && (
    <p role="status" className="text-sm text-warn">
      Tasks for this agent fail until every missing key is set.
    </p>
  );
  if (!quirk) return warning;
  const note = rows.length ? notes[quirk] : undefined;
  // Without any configured key the agent still starts. A configured one that is missing stops it.
  const unset = rows.every(({ optional, status }) => optional && status === 'missing');
  const free = unset ? withoutKey[quirk] : undefined;
  return (
    <>
      {warning}
      {note && <p className="text-sm text-muted">{note}</p>}
      {free && <p className="text-sm text-muted">{free}</p>}
    </>
  );
}

function Saved({ notice }: { notice: Notice | undefined }) {
  if (!notice) return null;
  return (
    <p
      role={notice.failed ? 'alert' : 'status'}
      className={notice.failed ? 'text-sm text-bad' : 'text-sm text-muted'}
    >
      {notice.text}
    </p>
  );
}

/** The keys that only this agent gets. A saved value is never shown again. */
export function AgentKeys({ api, entry }: { api: Api; entry: AgentModelEntry }) {
  const query = useQuery(settingsQueries.secrets(api));
  const write = useKeyWrite(api, entry.name);
  if (query.error instanceof ApiError && [401, 403].includes(query.error.status))
    return (
      <Frame>
        <p className="text-sm text-muted">Sign in, or open Settings at the server, to set keys.</p>
      </Frame>
    );
  if (!query.data)
    return (
      <Frame>
        <KeyLoading failed={query.isError} retry={() => void query.refetch()} />
      </Frame>
    );
  const uses = query.data.providers ?? [];
  const rows = uses.filter(({ agent }) => agent === entry.name);
  const others = (row: ProviderCredential) =>
    row.shared.map((reference) => {
      const other = uses.find((use) => use.reference === reference);
      return other ? sharedLabel(other) : reference;
    });
  const custom = query.data.customVariables === true;
  if (!rows.length && !custom) return null;
  return (
    <Frame>
      {rows.length > 0 && (
        <ul>
          {rows.map((row) => (
            <KeyRow key={row.reference} api={api} entry={row} write={write} others={others(row)} />
          ))}
        </ul>
      )}
      <KeyNotes quirk={entry.quirk} rows={rows} />
      {custom && <OtherVariable api={api} agent={entry.name} write={write} />}
      <Saved notice={write.notice} />
    </Frame>
  );
}
