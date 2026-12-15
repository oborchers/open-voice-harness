import type { AgentExecutionRoute } from '@ovh/core/contracts';

export const executionRouteLabel: Record<AgentExecutionRoute, string> = {
  direct_model_api: 'Direct model API',
  agent_managed: 'Agent-managed access',
  unknown: 'Execution route unknown',
};
