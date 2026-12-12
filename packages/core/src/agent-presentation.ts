import { parseAgentActivity } from './validation';
import type { InputPresentation, PendingInput } from './contracts';

export interface PresentationOptions {
  maxChars: number;
  truncated: string;
}
/** Limits presentation only. Canonical questions, actions and exact options stay intact. */
export function boundedText(
  text: string,
  options: PresentationOptions,
): { text: string; remaining: number } {
  if (text.length <= options.maxChars) return { text, remaining: 0 };
  let available = options.maxChars;
  let marker = '';
  for (let pass = 0; pass < 3; pass++) {
    marker =
      '[' + options.truncated.replaceAll('{remaining}', String(text.length - available)) + ']';
    available = Math.max(0, options.maxChars - marker.length - 1);
  }
  return {
    text: (text.slice(0, available) + ' ' + marker).slice(0, options.maxChars),
    remaining: text.length - available,
  };
}
export function inputPresentation(
  input: PendingInput,
  options: PresentationOptions,
): InputPresentation {
  const question = boundedText(input.question, options);
  const details = boundedText(JSON.stringify(input.details), options);
  return {
    question: question.text,
    details: details.text,
    questionRemaining: question.remaining,
    detailsRemaining: details.remaining,
  };
}

export function activityData(
  value: { activity?: unknown },
  state?: import('./contracts').AgentActivity['freshness'],
) {
  if (!value.activity) return {};
  const activity = parseAgentActivity(value.activity);
  return {
    activity: {
      ...activity,
      subagents: activity.subagents.map((child) => ({ ...child })),
      toolCalls: activity.toolCalls.map((call) => ({ ...call })),
      plan: activity.plan.map((entry) => ({ ...entry })),
      ...(state ? { freshness: state } : {}),
    },
  };
}
