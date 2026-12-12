import { Paperclip } from 'lucide-react';
import { useState } from 'react';
import type { DragEvent, ReactNode } from 'react';

const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');

/** The whole conversation takes dropped files. */
export function DropZone({
  add,
  children,
}: {
  /** Absent while nothing can be attached. */
  add: ((files: File[]) => void) | undefined;
  children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  const enter = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    // Without this the browser would open the file and leave the conversation.
    event.preventDefault();
    if (add) setOver(true);
  };
  return (
    <div
      data-drop
      className="relative flex min-h-0 flex-1 flex-col"
      onDragEnter={enter}
      onDragOver={enter}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        setOver(false);
        add?.([...event.dataTransfer.files]);
      }}
    >
      {children}
      {over && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-bg/95 text-accent backdrop-blur-sm">
          <p className="flex items-center gap-2 rounded-full border border-line bg-raise px-4 py-2 text-base font-semibold">
            <Paperclip className="size-5" />
            Drop files to attach
          </p>
        </div>
      )}
    </div>
  );
}
