import { cn } from './cn';

/**
 * As a microphone sign the whole mark is grey at rest and takes the accent colour
 * while it listens, with pulsing sound arcs.
 */
export function Logo({
  className,
  tone = 'brand',
}: {
  className?: string;
  tone?: 'brand' | 'idle' | 'listening';
}) {
  const ink = { brand: 'stroke-logo-ink', idle: 'stroke-muted', listening: 'stroke-accent' }[tone];
  const accent = tone === 'brand' ? 'stroke-logo-accent' : ink;
  return (
    <svg
      viewBox="20 120 500 250"
      aria-hidden="true"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('h-5 w-10 shrink-0', className)}
    >
      <circle cx="108" cy="276" r="62" strokeWidth="38" className={ink} />
      <path d="M300 214 232 276 300 338" strokeWidth="38" className={accent} />
      <path
        d="M326 250Q338 276 326 302M352 232Q372 276 352 320"
        strokeWidth="14"
        className={cn(accent, tone === 'listening' && 'motion-safe:animate-pulse')}
      />
      <path d="M402 150V338M402 272C402 226 482 226 482 272V338" strokeWidth="38" className={ink} />
    </svg>
  );
}
