import type { AudioContext } from '@ovh/core/contracts';
import { Popover } from 'radix-ui';
import { Button } from './button';
import { useMenuLayer } from './layers';

const sources = {
  'provider-measured': {
    label: 'Last measured',
    detail: 'The voice provider reports the fraction of the context window in use.',
  },
  'prompt-estimate': {
    label: 'Estimated',
    detail:
      'The voice provider reports the prompt token count. The estimate divides it by the model input limit.',
  },
};
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const tokens = new Intl.NumberFormat();
const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

export function ContextRing({ snapshot }: { snapshot: AudioContext | null }) {
  const ratio = snapshot?.reading.ratio ?? 0;
  const source = snapshot && sources[snapshot.reading.source];
  const fill = ratio >= 0.9 ? 'var(--bad)' : ratio >= 0.75 ? 'var(--warn)' : 'var(--accent)';
  const label = source
    ? `${percent.format(ratio)} used, ${source.label.toLowerCase()}`
    : 'Context value missing';
  const menu = useMenuLayer();
  return (
    <Popover.Root {...menu}>
      <Popover.Trigger asChild>
        <Button
          size="icon"
          variant="ghost"
          className="focus-visible:outline-2 focus-visible:outline-accent"
          aria-label={`Context window. ${label}`}
          title={label}
        >
          {snapshot ? (
            <span
              aria-hidden="true"
              className="grid size-5 place-items-center rounded-full"
              style={{
                background: `conic-gradient(${fill} ${Math.min(ratio, 1)}turn, var(--muted) 0)`,
              }}
            >
              <span className="size-3 rounded-full bg-bg" />
            </span>
          ) : (
            <span
              aria-hidden="true"
              className="size-5 rounded-full border-2 border-dashed border-muted"
            />
          )}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label="Context window details"
          className="z-[60] w-[min(20rem,calc(100vw-1.5rem))] space-y-3 rounded-2xl border border-line bg-raise p-4 text-sm text-ink shadow-lg"
        >
          <h2 className="font-semibold">Context window</h2>
          {snapshot && source ? (
            <>
              <p>
                {percent.format(ratio)} used · {percent.format(Math.max(0, 1 - ratio))} remaining
              </p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                <dt className="text-muted">Model</dt>
                <dd className="break-all">{snapshot.model}</dd>
                <dt className="text-muted">Limit</dt>
                <dd>{tokens.format(snapshot.reading.limit)} tokens</dd>
                <dt className="text-muted">Received</dt>
                <dd>
                  <time dateTime={snapshot.receivedAt}>
                    {time.format(new Date(snapshot.receivedAt))}
                  </time>
                </dd>
                <dt className="text-muted">Source</dt>
                <dd>
                  {source.label} ({snapshot.adapter})
                </dd>
              </dl>
              <p className="text-muted">{source.detail}</p>
            </>
          ) : (
            <p className="text-muted">Context value missing</p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
