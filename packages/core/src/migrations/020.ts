/**
 * Removes the per-sender message rights: grants, previous-routing allowances and the policy mode.
 * An authenticated sender needs no stored right to send notices and questions.
 */
export const migration20 = {
  version: 20,
  sql: `
    DROP TRIGGER standalone_messages_delete_token;
    DROP TRIGGER standalone_messages_delete_oauth;
    DROP TABLE standalone_message_grants;
    DROP TABLE transition_message_senders;
    DROP TABLE standalone_message_policy;
  `,
};
