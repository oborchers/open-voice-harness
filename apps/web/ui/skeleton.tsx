/** A value that has not loaded yet, drawn in the place and size of the value it becomes. */
export function Skeleton({ className = 'w-28' }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-skeleton
      className={`block h-4 rounded bg-soft motion-safe:animate-pulse ${className}`}
    />
  );
}
