import { FileUp } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { DropPlace } from '../../platform/api-canvas';
import type { Point } from './bench-geometry';
import { Button } from '../button';
import type { Ports } from '../hooks';

const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');

/** A pasted picture is always called image.png, which says nothing. */
const named = ({ name }: File, now: Date) =>
  name === 'image.png'
    ? `Pasted image ${now.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}.png`
    : name;

const inField = (target: EventTarget | null) =>
  !!(target as Element | null)?.closest?.('input, textarea, [contenteditable]');

interface Arriving {
  file: File;
  place: DropPlace;
  /** Where on the screen it was let go. */
  point: Point | undefined;
}

/** Puts files on the canvas one after another, and says when one did not get there. */
function useAdding({ api }: Ports, { place, added }: Pick<FileDropProps, 'place' | 'added'>) {
  const client = useQueryClient();
  const [failed, setFailed] = useState<Arriving[]>([]);
  async function add(files: Arriving[]) {
    setFailed([]);
    for (const one of files) {
      try {
        const { items } = await api.dropFile(one.file, named(one.file, new Date()), one.place);
        added(
          items.map(({ ref }) => ref),
          one.point,
        );
      } catch {
        setFailed((now) => [...now, one]);
      }
    }
    await client.invalidateQueries({ queryKey: ['canvas-places'] });
  }
  // The place is the one that is in view when the file arrives.
  // Of several files only the first lies where they were let go; the others take free places.
  const take = (files: File[], point?: Point) => {
    const at = place();
    void add(files.map((file, n) => ({ file, place: at, point: n ? undefined : point })));
  };
  return { take, failed, retry: () => void add(failed) };
}

/** Cmd or Ctrl and V put pasted files on the canvas, unless the user writes in a field. */
function usePaste(root: () => Document | undefined, take: ((files: File[]) => void) | undefined) {
  const latest = useRef(take);
  useEffect(() => {
    latest.current = take;
  });
  const on = !!take;
  useEffect(() => {
    const page = root();
    if (!page || !on) return;
    const paste = (event: ClipboardEvent) => {
      const files = [...(event.clipboardData?.files ?? [])];
      if (!files.length || inField(event.target)) return;
      event.preventDefault();
      latest.current?.(files);
    };
    page.addEventListener('paste', paste);
    return () => page.removeEventListener('paste', paste);
  }, [root, on]);
}

const page = () => globalThis.document;

interface FileDropProps {
  ports: Ports;
  enabled: boolean;
  /** The topic and area that a file takes that arrives now. */
  place: () => DropPlace;
  /** Says which references have just become things, and where they were let go. */
  added: (refs: string[], point: Point | undefined) => void;
  children: ReactNode;
}

/**
 * Takes dropped and pasted files. Where nothing takes them the drop is still held back, so that the
 * browser never opens a file in place of the app.
 */
export function FileDrop({ ports, enabled, place, added, children }: FileDropProps) {
  const [over, setOver] = useState(false);
  const { take, failed, retry } = useAdding(ports, { place, added });
  usePaste(page, enabled ? take : undefined);
  const enter = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    if (enabled) setOver(true);
  };
  return (
    <div
      data-canvas-drop={enabled || undefined}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      onDragEnter={enter}
      onDragOver={enter}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        setOver(false);
        if (enabled) take([...event.dataTransfer.files], { x: event.clientX, y: event.clientY });
      }}
    >
      {children}
      {!!failed.length && (
        <p role="alert" className="flex items-center gap-2 px-4 py-2 text-sm text-warn">
          Couldn’t add {failed.map(({ file }) => file.name).join(', ')}.
          <Button onClick={retry}>Try again</Button>
        </p>
      )}
      {over && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-bg/95 text-accent">
          <p className="flex items-center gap-2 rounded-full border border-line bg-raise px-4 py-2 text-base font-semibold">
            <FileUp className="size-5" aria-hidden="true" />
            Drop to add to the canvas
          </p>
        </div>
      )}
    </div>
  );
}
