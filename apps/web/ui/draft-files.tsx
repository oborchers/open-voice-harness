import { FileText, X } from 'lucide-react';
import { fileSize, unreadByModel } from '../state/attachments';
import type { DraftFile } from '../state/attachments';

/** What will go with the next message, each removable. */
export function DraftFiles({
  files,
  disabled,
  remove,
  native,
}: {
  files: DraftFile[];
  disabled: boolean;
  remove: (key: string) => void;
  /** What the text model reads as it is. Unknown until the server has told. */
  native: readonly string[] | undefined;
}) {
  if (!files.length) return null;
  return (
    <ul aria-label="Attachments" className="flex gap-2 overflow-x-auto px-2 pt-2 pb-1">
      {files.map((file) => (
        <li key={file.key} className="relative shrink-0 pt-2 pr-2">
          {file.preview ? (
            <img
              src={file.preview.url}
              alt={file.name}
              className="size-16 rounded-xl border border-line object-cover"
            />
          ) : (
            <span className="flex h-16 w-44 items-center gap-2 rounded-xl border border-line bg-soft px-3">
              <FileText className="size-5 shrink-0 text-muted" />
              <span className="min-w-0 text-left">
                <span className="block truncate text-sm">{file.name}</span>
                <span className="block text-xs text-muted">{fileSize(file.file.size)}</span>
                {unreadByModel(file.mediaType, native) && (
                  <span className="block truncate text-xs text-muted">Model can’t read it</span>
                )}
              </span>
            </span>
          )}
          <button
            type="button"
            aria-label={`Remove ${file.name}`}
            disabled={disabled}
            onClick={() => remove(file.key)}
            // Small to look at, 40 px to hit.
            className="absolute top-0 right-0 flex size-6 cursor-pointer items-center justify-center rounded-full bg-ink/80 text-bg before:absolute before:-inset-2 disabled:opacity-50"
          >
            <X className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  );
}
