import { cn } from './cn';

export function Logo({ className, label }: { className?: string; label?: string }) {
  return (
    <svg
      viewBox="20 120 500 250"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('h-5 w-10 shrink-0', className)}
    >
      <circle cx="108" cy="276" r="62" strokeWidth="38" className="stroke-logo-ink" />
      <path d="M300 214 232 276 300 338" strokeWidth="38" className="stroke-logo-accent" />
      <path
        d="M326 250Q338 276 326 302M352 232Q372 276 352 320"
        strokeWidth="14"
        className="stroke-logo-accent"
      />
      <path
        d="M402 150V338M402 272C402 226 482 226 482 272V338"
        strokeWidth="38"
        className="stroke-logo-ink"
      />
    </svg>
  );
}

export function Brand({ className }: { className: string }) {
  return <Logo label="Open Voice Harness" className={className} />;
}
