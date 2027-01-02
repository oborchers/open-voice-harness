import { useMenuLayer } from './layers';
import { Camera, FileText, Image, Plus } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useRef } from 'react';

const item =
  'flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm outline-none data-disabled:cursor-default data-disabled:opacity-50 data-highlighted:bg-line';

/** An action that does not attach anything and is needed rarely. */
export interface RareAction {
  label: string;
  icon: LucideIcon;
  run: () => void;
}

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

/** The plus opens a menu with camera (touch only), photos, files and the rare actions. */
export function AttachMenu({
  touch,
  accept,
  disabled,
  add,
  actions = [],
}: {
  touch: boolean;
  accept: string | undefined;
  disabled: boolean;
  add: (files: File[]) => void;
  actions?: RareAction[];
}) {
  const files = useRef<HTMLInputElement>(null);
  const photos = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  // An empty list of types means every file; none at all means the limits are not there yet.
  const off = disabled || accept === undefined;
  const menu = useMenuLayer();
  return (
    <>
      <Picker input={files} label="Choose files" accept={accept ?? ''} add={add} />
      <Picker input={photos} label="Choose photos" accept="image/*" add={add} />
      <Picker input={camera} label="Take a photo" accept="image/*" camera add={add} />
      <DropdownMenu.Root {...menu}>
        <DropdownMenu.Trigger asChild disabled={off && !actions.length}>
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
            sideOffset={8}
            collisionPadding={16}
            className="z-50 min-w-52 rounded-xl border border-line bg-menu p-1 shadow-lg"
          >
            {touch && (
              <DropdownMenu.Item
                className={item}
                disabled={off}
                onSelect={() => camera.current!.click()}
              >
                <Camera className="size-5 text-muted" /> Camera
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item
              className={item}
              disabled={off}
              onSelect={() => photos.current!.click()}
            >
              <Image className="size-5 text-muted" /> Photos
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={item}
              disabled={off}
              onSelect={() => files.current!.click()}
            >
              <FileText className="size-5 text-muted" /> Files
            </DropdownMenu.Item>
            {actions.length > 0 && <DropdownMenu.Separator className="my-1 h-px bg-line" />}
            {actions.map(({ label, icon: Icon, run }) => (
              <DropdownMenu.Item key={label} className={item} onSelect={run}>
                <Icon className="size-5 text-muted" /> {label}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </>
  );
}
