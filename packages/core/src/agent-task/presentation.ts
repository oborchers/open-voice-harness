import { parseAgentActivity } from '../validation';
export function activityData(
  value: { activity?: unknown },
  state?: import('../contracts').AgentActivity['freshness'],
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
