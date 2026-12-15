export const migration9 = {
  version: 9,
  sql: `
    CREATE TABLE standalone_message_grants (
      principal TEXT PRIMARY KEY NOT NULL,
      session_id TEXT NOT NULL REFERENCES conversations(session_id) ON DELETE CASCADE
    );
    CREATE TABLE transition_message_senders (
      principal TEXT PRIMARY KEY NOT NULL,
      configured_digest TEXT
    );

    INSERT INTO transition_message_senders SELECT 'token:' || id, NULL FROM issued_tokens;
    INSERT INTO transition_message_senders
      SELECT 'token:' || id, digest FROM configured_token WHERE enabled=1 AND revoked=0;
    INSERT INTO transition_message_senders
      SELECT 'oauth:' || id, NULL FROM oauth_clients WHERE confirmed=1;
    INSERT INTO transition_message_senders
      SELECT 'local', NULL WHERE EXISTS (SELECT 1 FROM sessions);

    CREATE TABLE standalone_message_policy (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1),
      mode TEXT NOT NULL CHECK(mode IN ('transition','restricted'))
    );
    INSERT INTO standalone_message_policy VALUES
      (1, CASE WHEN EXISTS (SELECT 1 FROM transition_message_senders)
               THEN 'transition' ELSE 'restricted' END);

    CREATE TRIGGER standalone_messages_delete_token AFTER DELETE ON issued_tokens BEGIN
      DELETE FROM standalone_message_grants WHERE principal='token:' || OLD.id;
      DELETE FROM transition_message_senders WHERE principal='token:' || OLD.id;
    END;
    CREATE TRIGGER standalone_messages_delete_oauth AFTER DELETE ON oauth_clients BEGIN
      DELETE FROM standalone_message_grants WHERE principal='oauth:' || OLD.id;
      DELETE FROM transition_message_senders WHERE principal='oauth:' || OLD.id;
    END;
  `,
};
