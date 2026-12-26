import type { DatabasePort, SessionId, TranscriptEntry } from '../contracts';
import {
  joinsVoiceContribution,
  transcriptTitle,
  voiceContributionId,
  voiceOverlapOpen,
} from '../contracts';
import { transcriptInputId, transcriptProviderGen, transcriptUserVoice } from '../sqlite-schema';
import { transcriptRows } from './transcript';
interface Row {
  sequence: number;
  value: string;
}
export class OpeningTitle {
  constructor(private readonly db: DatabasePort) {}
  read(id: SessionId): string {
    const row = this.db
      .query(
        `SELECT sequence,value FROM transcript WHERE session_id=?
        AND json_extract(value,'$.role')='user' AND trim(json_extract(value,'$.text'))!=''
        ORDER BY sequence LIMIT 1`,
      )
      .get(id) as Row | null;
    if (!row) return '';
    const first = { ...(JSON.parse(row.value) as TranscriptEntry), sequence: row.sequence };
    if (first.origin !== 'voice') return transcriptTitle(first.text);
    const contributionId = voiceContributionId(first);
    if (contributionId !== undefined) return this.identifiedTitle(id, first, contributionId);
    return this.adjacentVoiceTitle(id, first);
  }

  private identifiedTitle(id: SessionId, first: TranscriptEntry, contributionId: string): string {
    const fragments = this.db.query(`SELECT sequence,json_extract(value,'$.text') AS text
      FROM transcript WHERE session_id=? AND ${transcriptUserVoice}
      AND ${transcriptProviderGen} IS ? AND ${transcriptInputId}=?
      AND sequence>? ORDER BY sequence LIMIT 32`);
    let text = first.text;
    let sequence = first.sequence;
    while (Array.from(transcriptTitle(text)).length < 120) {
      const rows = fragments.all(id, first.providerGen ?? null, contributionId, sequence) as {
        sequence: number;
        text: string;
      }[];
      if (!rows.length) break;
      for (const row of rows) text += row.text;
      sequence = rows.at(-1)!.sequence;
    }
    return transcriptTitle(text);
  }

  private adjacentVoiceTitle(id: SessionId, first: TranscriptEntry): string {
    let text = first.text;
    let previous = first;
    let last = first;
    while (Array.from(transcriptTitle(text)).length < 120) {
      const entries = transcriptRows(this.db, id, last.sequence, 32);
      if (!entries.length) break;
      for (const entry of entries) {
        if (joinsVoiceContribution(previous, entry, previous === last)) {
          text += entry.text;
          previous = entry;
        } else if (entry.role === 'user' || !voiceOverlapOpen(previous, entry)) {
          return transcriptTitle(text);
        }
        last = entry;
      }
    }
    return transcriptTitle(text);
  }
}
