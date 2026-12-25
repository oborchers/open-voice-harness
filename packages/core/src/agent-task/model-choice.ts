import { InputError } from '../contracts';
import type {
  AgentBackend,
  AgentModelChoice,
  AgentRejectionDetail,
  AgentRunSettings,
} from '../contracts';

/** As a request carries it. Tools send null or an empty text for what the caller did not name. */
export interface RequestedChoice {
  model?: string | null | undefined;
  effort?: string | null | undefined;
}

export function namedChoice(input: RequestedChoice | undefined): AgentModelChoice | undefined {
  const model = input?.model?.trim();
  const effort = input?.effort?.trim();
  if (!model && !effort) return;
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

/** A new name wins over the choice of the task being continued, field by field. */
export function taskChoice(
  requested: RequestedChoice | undefined,
  inherited: AgentModelChoice | undefined,
): AgentModelChoice | undefined {
  return namedChoice({ ...inherited, ...namedChoice(requested) });
}

/** Only ACP agents choose per task. Others may only be asked for what they run anyway. */
export function assertChoice(
  name: string,
  target: {
    backend: AgentBackend;
    model?: string | undefined;
    runsChoice?: (choice: AgentModelChoice) => boolean;
  },
  choice: AgentModelChoice | undefined,
): void {
  if (!choice || target.backend.capabilities.protocolRevision === 'acp.v1') return;
  if (target.runsChoice?.(choice)) return;
  const fixed = target.model ? ` It runs ${target.model}.` : '';
  throw new InputError(
    `Agent ${name} offers no choice of model or effort.${fixed} Nothing was sent.`,
  );
}

export function choiceFields(value: {
  ran?: AgentRunSettings;
  rejectionDetail?: AgentRejectionDetail;
}): { ran?: AgentRunSettings; rejectionDetail?: AgentRejectionDetail } {
  const { ran, rejectionDetail } = value;
  return {
    ...(ran ? { ran: { ...ran } } : {}),
    ...(rejectionDetail
      ? {
          rejectionDetail: { ...rejectionDetail, candidates: [...rejectionDetail.candidates] },
        }
      : {}),
  };
}
