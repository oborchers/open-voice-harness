/** Removes the transcript verification grant and the stored transcript proofs of MCP calls. */
export const migration18 = {
  version: 18,
  sql: `
    ALTER TABLE issued_tokens DROP COLUMN transcript_verify;
    UPDATE records SET value=json_remove(value,'$.data.userTranscript')
      WHERE json_extract(value,'$.data.userTranscript') IS NOT NULL;
  `,
};
