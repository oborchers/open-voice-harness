export const migration10 = {
  version: 10,
  sql: `
    CREATE TABLE conversation_folders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      working_folder TEXT NOT NULL,
      name TEXT NOT NULL,
      UNIQUE (working_folder, name)
    );
    CREATE INDEX conversation_folders_scope ON conversation_folders(working_folder,id);

    ALTER TABLE conversations ADD COLUMN conversation_folder_id INTEGER REFERENCES conversation_folders(id);
    CREATE INDEX conversations_conversation_folder
      ON conversations(conversation_folder_id,ordinal) WHERE conversation_folder_id IS NOT NULL;
  `,
};
