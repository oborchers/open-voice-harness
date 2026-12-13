import { useState, type FormEvent } from 'react';
import type { SecretSlotList } from '@ovh/core/contracts';
import { ApiError, type Api } from '../../platform/api';
import { Button } from '../button';
import { Loaded } from './loaded';

type Key = SecretSlotList['keys'][number];

const refusals: Record<number, string> = {
  400: 'This value was refused. Use a single line.',
  401: 'Your sign-in expired. Sign in again.',
  403: 'This browser may not change this key.',
  413: 'This value is too long.',
  429: 'Too many writes. Try again in one minute.',
};
const reasonOf = (error: unknown): string =>
  (error instanceof ApiError && refusals[error.status]) ||
  'Key could not be saved. Check the configured store.';

function readOnly({ store, writable }: Key): string | undefined {
  if (store === 'env')
    return 'This key comes from the environment. Change it where it is stored, then restart OVH.';
  if (!writable) return 'Change this key on the computer that runs OVH, at its local address.';
}

function KeyRow({ entry, api, saved }: { entry: Key; api: Api; saved: () => void }) {
  const [notice, setNotice] = useState<{ text: string; failed: boolean }>();
  const [busy, setBusy] = useState(false);
  const blocked = readOnly(entry);
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const value = new FormData(form).get('value') as string;
    setBusy(true);
    setNotice({ text: 'Saving…', failed: false });
    void api
      .saveSecret(entry.reference, value)
      .then(
        () => {
          form.reset();
          setNotice({ text: 'Saved', failed: false });
          saved();
        },
        (error: unknown) => setNotice({ text: reasonOf(error), failed: true }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <li className="space-y-2 px-4 py-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium break-all">{entry.name}</p>
        <p className={`text-xs font-medium ${entry.set ? 'text-accent' : 'text-warn'}`}>
          {entry.set ? 'Set' : 'Not set'}
        </p>
      </div>
      <p className="text-xs text-muted">Store: {entry.store}</p>
      {blocked ? (
        <p className="text-sm text-muted">{blocked}</p>
      ) : (
        <form onSubmit={save} className="flex flex-wrap gap-2">
          <input
            name="value"
            type="password"
            required
            maxLength={4096}
            autoComplete="new-password"
            spellCheck={false}
            autoCapitalize="off"
            aria-label={`New value for ${entry.name}`}
            placeholder="New value"
            className="h-11 min-w-48 flex-1 rounded-lg border border-line bg-bg px-3 text-base text-ink disabled:opacity-50"
            disabled={busy}
          />
          <Button type="submit" disabled={busy}>
            Save key
          </Button>
        </form>
      )}
      {notice && (
        <p
          role={notice.failed ? 'alert' : 'status'}
          className={`text-xs ${notice.failed ? 'text-bad' : 'text-muted'}`}
        >
          {notice.text}
        </p>
      )}
    </li>
  );
}

function KeyList({ initial, api }: { initial: SecretSlotList; api: Api }) {
  const [list, setList] = useState(initial);
  // A failed refresh keeps the list; the save itself has already succeeded.
  const refresh = () => void api.secrets().then(setList, () => {});
  if (!list.keys.length)
    return <p className="text-sm text-muted">Your profile refers to no keys.</p>;
  return (
    <ul className="divide-y divide-line rounded-xl border border-line">
      {list.keys.map((entry) => (
        <KeyRow key={entry.reference} entry={entry} api={api} saved={refresh} />
      ))}
    </ul>
  );
}

export function ApiKeys({ api, signIn = '/auth/login' }: { api: Api; signIn?: string }) {
  return (
    <Loaded load={() => api.secrets()} signIn={signIn}>
      {(list) => <KeyList initial={list} api={api} />}
    </Loaded>
  );
}
