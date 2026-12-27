import { Check, Copy } from 'lucide-react';
import { useContext, useEffect, useState } from 'react';
import { IconButton } from './button';
import { EnvContext } from './env-context';

/** Copies a text and confirms it, also to a screen reader. */
export function CopyButton({ label, text }: { label: string; text: string }) {
  const env = useContext(EnvContext)!;
  const [state, setState] = useState<'copied' | 'failed'>();
  useEffect(() => {
    if (state) return env.later(() => setState(undefined), 2000);
    return undefined;
  }, [env, state]);
  return (
    <>
      {/* A failure is also shown, because the key itself then does not change. */}
      <span role="status" className={state === 'failed' ? 'text-xs text-warn' : 'sr-only'}>
        {state === 'copied' ? 'Copied' : ''}
        {state === 'failed' ? 'Couldn’t copy' : ''}
      </span>
      <IconButton
        label={label}
        onClick={() =>
          void env.copy(text).then(
            () => setState('copied'),
            () => setState('failed'),
          )
        }
      >
        {state === 'copied' ? (
          <Check className="size-4" aria-hidden="true" />
        ) : (
          <Copy className="size-4" aria-hidden="true" />
        )}
      </IconButton>
    </>
  );
}
