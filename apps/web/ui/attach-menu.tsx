import { Camera, FileText, Image, Plus } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useRef } from 'react';
import { IconButton } from './button';

const item =
  'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm outline-none data-highlighted:bg-line';

function Picker({
  input,
  label,
  accept,
  camera,
  add,
}: {
  input: React.RefObject<HTMLInputElement | null>;
  label: string;
  accept: string;
  camera?: boolean;
  add: (files: File[]) => void;
}) {
  return (
    <input
      ref={input}
      type="file"
      aria-label={label}
      className="hidden"
      accept={accept}
      multiple={!camera}
      {...(camera ? { capture: 'environment' as const } : {})}
      onChange={(event) => {
        add([...(event.target.files ?? [])]);
        // The same file can be chosen again after it was removed.
        event.target.value = '';
      }}
    />
  );
}

/** A touch device offers camera, photos and files; elsewhere the file dialog opens at once. */
export function AttachMenu({
  touch,
  accept,
  disabled,
  add,
}: {
  touch: boolean;
  accept: string | undefined;
  disabled: boolean;
  add: (files: File[]) => void;
}) {
  const files = useRef<HTMLInputElement>(null);
  const photos = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const off = disabled || !accept;
  const trigger = (
    <IconButton
      label="Add attachment"
      disabled={off}
      {...(touch ? {} : { onClick: () => files.current!.click() })}
    >
      <Plus className="size-5" />
    </IconButton>
  );
  return (
    <>
      <Picker input={files} label="Choose files" accept={accept ?? ''} add={add} />
      {touch ? (
        <>
          <Picker input={photos} label="Choose photos" accept="image/*" add={add} />
          <Picker input={camera} label="Take a photo" accept="image/*" camera add={add} />
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild disabled={off}>
              <button
                type="button"
                aria-label="Add attachment"
                className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted hover:bg-soft hover:text-ink disabled:cursor-default disabled:opacity-50"
              >
                <Plus className="size-5" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                side="top"
                align="start"
                // Clears the input row, which reaches above the plus itself.
                sideOffset={16}
                className="z-50 min-w-48 rounded-xl border border-line bg-menu p-1 shadow-lg"
              >
                <DropdownMenu.Item className={item} onSelect={() => camera.current!.click()}>
                  <Camera className="size-5 text-muted" /> Camera
                </DropdownMenu.Item>
                <DropdownMenu.Item className={item} onSelect={() => photos.current!.click()}>
                  <Image className="size-5 text-muted" /> Photos
                </DropdownMenu.Item>
                <DropdownMenu.Item className={item} onSelect={() => files.current!.click()}>
                  <FileText className="size-5 text-muted" /> Files
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </>
      ) : (
        trigger
      )}
    </>
  );
}
