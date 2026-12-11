import type {
  AgentOperations,
  AgentSteerOperation,
  AgentCancelOperation,
  AgentAnswerOperation,
} from '@ovh/core/contracts';

/** A future operations adapter supplies peer-side counters, not local method-call counters. */
export async function assertMutationRetries(probe: {
  operations: AgentOperations;
  steer: AgentSteerOperation;
  cancel: AgentCancelOperation;
  answer: AgentAnswerOperation;
  effects(): { steer: number; cancel: number; answer: number };
}): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    await probe.operations.steer(probe.steer);
    if ((await probe.operations.cancel(probe.cancel)) !== 'requested')
      throw new Error('Cancel must return requested');
    await probe.operations.answer(probe.answer);
  }
  const counts = probe.effects();
  if (counts.steer !== 1 || counts.cancel !== 1 || counts.answer !== 1)
    throw new Error('Repeated operation key repeated a backend mutation');
}
