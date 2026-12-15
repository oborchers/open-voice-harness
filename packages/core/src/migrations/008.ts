import type { DatabasePort } from '../contracts';
import { acpReturnedFile, readAcpFrame, type AcpFrame } from '../acp-result-file';

export const migration8 = {
  version: 8,
  sql: `
    CREATE TABLE acp_result_files (
      id TEXT PRIMARY KEY NOT NULL DEFAULT ('upl_Z' || substr(hex(randomblob(13)), 1, 25)),
      task_id TEXT NOT NULL,
      start INTEGER NOT NULL,
      end INTEGER NOT NULL,
      name TEXT NOT NULL,
      media_type TEXT NOT NULL,
      UNIQUE (task_id, start),
      FOREIGN KEY (task_id, start) REFERENCES acp_output(task_id, start) ON DELETE CASCADE
    );
  `,
  data: indexEarlierAgentOutput,
};

function indexEarlierAgentOutput(db: DatabasePort): void {
  // The writer stores each header separately. JSON payload chunks contain a
  // literal newline only at the end of a record. Scan only turn records.
  const next = db.query(
    `SELECT p.rowid, p.task_id AS taskId, p.start,
       (SELECT tail.end FROM acp_output AS tail JOIN acp_output_text AS text ON text.id=tail.text_id
         WHERE tail.task_id=p.task_id AND tail.start>p.start AND substr(text.value,-1)=char(10)
         ORDER BY tail.start LIMIT 1) AS end
     FROM acp_output AS p
     WHERE p.text_id=(SELECT id FROM acp_output_text WHERE value='{"phase":"turn"')
       AND p.rowid>?
     ORDER BY p.rowid LIMIT 128`,
  );
  const put = db.query(
    'INSERT INTO acp_result_files(task_id,start,end,name,media_type) VALUES(?,?,?,?,?)',
  );
  let after = 0;
  for (;;) {
    const frames = next.all(after) as Array<AcpFrame & { rowid: number }>;
    if (!frames.length) break;
    for (const frame of frames) {
      const file = acpReturnedFile(readAcpFrame(db, frame));
      if (file) put.run(frame.taskId, frame.start, frame.end, file.name, file.mediaType);
    }
    after = frames.at(-1)!.rowid;
  }
}
