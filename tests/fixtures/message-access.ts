import { Tokens, jobPrincipal } from '@ovh/core';
import type { SessionId } from '@ovh/core/contracts';
import { configuration, createToken, type LaunchOptions } from '@ovh/server';
import { openState } from '../../packages/server/src/bootstrap/tokens';
import { digest, identity } from '../../packages/server/src/platform/runtime';

function withSender(
  options: LaunchOptions,
  bearer: string | undefined,
  use: (state: ReturnType<typeof openState>, principal: string) => void,
): void {
  const state = openState(configuration(options).statePath);
  try {
    const credential = bearer && new Tokens(state.db, digest, identity).credential(bearer);
    if (bearer && !credential) throw new Error('Fixture token not found');
    use(state, credential ? jobPrincipal(credential.owner) : 'local');
  } finally {
    state.store.close();
  }
}

/** Set up an existing client's transition allowance for tests of the previous contract. */
export function previousMessageRouting(options: LaunchOptions, bearer?: string): void {
  withSender(options, bearer, ({ db, store }, principal) => {
    db.query('INSERT OR IGNORE INTO transition_message_senders(principal) VALUES(?)').run(principal);
    store.messageAccess.setMode('transition');
  });
}

export function previousMessageToken(
  options: LaunchOptions,
  sender: string,
  agentSubmit = false,
): string {
  const token = createToken(options, sender, agentSubmit);
  previousMessageRouting(options, token);
  return token;
}

export function grantFixtureMessages(options: LaunchOptions, bearer: string, id: SessionId | null): void {
  withSender(options, bearer, ({ store }, principal) => store.messageAccess.set(principal, id));
}
