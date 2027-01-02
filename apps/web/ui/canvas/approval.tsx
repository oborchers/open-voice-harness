import type { DecisionApproval } from '@ovh/core/contracts';
import { Details, facts, Line } from './facts';

/** Everything that an approval covers, as the sender gave it. Nothing is shortened. */
export function Approval({ approval }: { approval: DecisionApproval }) {
  const { action, account, recipients = [], subject, text, attachments = [] } = approval;
  const { details = [] } = approval;
  const missing = [
    account ? '' : 'account',
    recipients.length ? '' : 'recipients',
    attachments.length ? '' : 'attachments',
  ].filter(Boolean);
  return (
    <section aria-label="What you approve" className="rounded-2xl border border-line bg-raise p-3">
      <dl className={`${facts} text-sm`}>
        <Line name="Action">{action}</Line>
        {account && <Line name="Account">{account}</Line>}
        {recipients.length > 0 && <Line name="Recipients">{recipients.join(', ')}</Line>}
        {subject && <Line name="Subject">{subject}</Line>}
        <Details details={details} />
        {attachments.length > 0 && (
          <Line name="Attachments">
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
          </Line>
        )}
      </dl>
      {/* The content is text of another sender and is shown exactly as it will be used. */}
      <p className="mt-3 border-t border-line pt-3 text-base break-words whitespace-pre-wrap">
        {text}
      </p>
      {missing.length > 0 && (
        <p className="mt-2 text-sm text-muted">Not stated: {missing.join(', ')}</p>
      )}
    </section>
  );
}
