import { Button } from './button';

/** Shown while a call runs behind another view. */
export function CallElsewhere({
  back,
  finish,
  label = 'Your call is in another conversation',
}: {
  back: () => void;
  finish: () => void;
  /** What the view says: the settings page is no conversation. */
  label?: string;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-t border-line px-4 py-3 text-sm">
      <span role="status" className="font-medium text-accent">
        {label}
      </span>
      <Button size="sm" onClick={back}>
        Go to call
      </Button>
      <Button size="sm" variant="danger" onClick={finish}>
        End call
      </Button>
    </div>
  );
}
