import type { ReactNode } from 'react';
import type { DecisionApproval } from '@ovh/core/contracts';

const missing = <span className="text-muted">Not stated</span>;

function Line({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3">
      <dt className="text-muted">{name}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

/** Everything that an approval covers, as the sender gave it. Nothing is shortened. */
export function Approval({ approval }: { approval: DecisionApproval }) {
  const { action, account, recipients, subject, text, attachments } = approval;
  return (
    <section aria-label="What you approve" className="rounded-2xl border border-line bg-raise p-3">
      <dl className="space-y-1.5 text-sm">
        <Line name="Action">{action}</Line>
        <Line name="Account">{account ?? missing}</Line>
        <Line name="Recipients">{recipients?.length ? recipients.join(', ') : missing}</Line>
        <Line name="Subject">{subject ?? missing}</Line>
        <Line name="Attachments">
          {attachments?.length ? (
            <ul>
              {attachments.map((file) => (
                <li key={`${file.name} ${file.sha256}`}>
                  {file.name}
                  <span className="block font-mono text-xs break-all text-muted">
                    SHA-256 {file.sha256}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            missing
          )}
        </Line>
      </dl>
      {/* The content is text of another sender and is shown exactly as it will be used. */}
      <p className="mt-3 border-t border-line pt-3 text-base break-words whitespace-pre-wrap">
        {text}
      </p>
    </section>
  );
}
