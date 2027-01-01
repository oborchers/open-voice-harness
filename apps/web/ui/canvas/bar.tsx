import { Keyboard, Phone } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DockKey } from '../call-dock';
import { DockStack } from '../dock-stack';

export interface BarProps {
  /** The call bar with a further key. Absent while there is no call. */
  dock: ((extra: ReactNode) => ReactNode) | undefined;
  /** The input row of the conversation. Absent where nothing can be written. */
  composer: ReactNode;
  /** Starts a call. Absent while a call runs or none can start. */
  start: (() => void) | undefined;
}

/** The input row, opened by its key. Escape closes it and what was begun stays. */
function Writing({ children, close }: { children: ReactNode; close: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.querySelector('textarea')?.focus(), []);
  return (
    <div
      ref={box}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        close();
      }}
    >
      {children}
    </div>
  );
}

/** The call keys under the canvas, with one key that opens the input row. */
export function CanvasBar({ dock, composer, start }: BarProps) {
  const [writing, setWriting] = useState(false);
  const key = useRef<HTMLSpanElement>(null);
  const close = () => {
    setWriting(false);
    key.current?.querySelector('button')?.focus();
  };
  const text = (
    <span ref={key} className="contents">
      <DockKey
        label={writing ? 'Close text' : 'Write a message'}
        text="Text"
        icon={Keyboard}
        aria-expanded={writing}
        disabled={!composer}
        onClick={() => (writing ? close() : setWriting(true))}
      />
    </span>
  );
  return (
    <DockStack>
      {writing && composer && <Writing close={close}>{composer}</Writing>}
      {dock ? (
        dock(text)
      ) : (
        <section
          aria-label="Call"
          className="call-dock pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        >
          <div className="call-dock-inner">
            <div className="call-dock-keys justify-center">
              {text}
              <DockKey
                label="Start call"
                text="Call"
                icon={Phone}
                disabled={!start}
                onClick={start}
              />
            </div>
          </div>
        </section>
      )}
    </DockStack>
  );
}
