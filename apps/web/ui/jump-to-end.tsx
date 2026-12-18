import { ThreadPrimitive, useThreadViewport } from '@assistant-ui/react';
import { ArrowDown } from 'lucide-react';
import { Button } from './button';

const reduced = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Jumps to the newest entry. It shows only while the end of the conversation is out of view
 * and sits above the input row, so it covers neither the field nor the call bar.
 */
export function JumpToEnd() {
  const atEnd = useThreadViewport((viewport) => viewport.isAtBottom);
  if (atEnd) return null;
  return (
    <div className="pointer-events-none absolute right-4 bottom-3 z-10">
      <ThreadPrimitive.ScrollToBottom asChild behavior={reduced() ? 'instant' : 'smooth'}>
        <Button
          aria-label="Jump to latest"
          title="Jump to latest"
          size="icon"
          className="pointer-events-auto shadow-lg"
        >
          <ArrowDown aria-hidden className="size-5" />
        </Button>
      </ThreadPrimitive.ScrollToBottom>
    </div>
  );
}
