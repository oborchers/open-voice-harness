import type { Store } from '@ovh/core';
import type { RuntimeConfig } from '@ovh/core/contracts';

/** New settings keep every pull agent that still has a waiting or taken task. */
export function assertMailboxKept(
  store: Store,
  folder: string,
  profile: RuntimeConfig['profile'],
): void {
  for (const { data } of store.mailbox.open(folder)) {
    const agent = profile.agents?.[data.agent];
    // Another sender would hand the task to another token.
    if (agent?.backend !== 'pull' || (agent.sender ?? data.agent) !== data.mailbox?.sender)
      throw new Error(
        `${data.agent} still has a task that waits or is taken. Finish or cancel it before you remove or change the agent`,
      );
  }
}
