import type { Decision, DecisionPut } from '@ovh/core/contracts';

export const decisionId = (n: number) => `dec_${String(n).padStart(26, '0')}` as Decision['id'];

/** An open question of a fictional agent, created in the order of its number. */
export function decision(
  n: number,
  content: Partial<Record<keyof DecisionPut, unknown>> = {},
  extra: Partial<Record<keyof Decision, unknown>> = {},
): Decision {
  const at = new Date(Date.parse('2027-01-01T08:00:00.000Z') + n * 60_000).toISOString();
  return {
    id: decisionId(n),
    state: 'open',
    revision: 1,
    principal: 'web-agent',
    content: {
      key: `q${n}`,
      form: 'choice',
      question: `Question ${n}?`,
      options: [
        { id: 'A', label: 'First' },
        { id: 'B', label: 'Second' },
      ],
      ...content,
    },
    created_at: at,
    updated_at: at,
    ...extra,
  } as Decision;
}
