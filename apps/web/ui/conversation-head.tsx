import type { ReactNode } from 'react';

/** The name of the conversation, where its history begins. */
export function ConversationHead({ title, details }: { title: string; details?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <h1 className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{title}</h1>
      {details}
    </div>
  );
}
