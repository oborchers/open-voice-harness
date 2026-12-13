import { closeSync, mkdirSync, openSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { HearingChunk } from '@ovh/core/contracts';

interface Track {
  fd: number;
  offset: number;
}

/** Raw mono PCM keeps native sample rates and avoids a WAV size limit on long runs. */
export function exportHearingFiles(
  directory: string,
  report: unknown,
  rows: Iterable<{ metadata: string; pcm: Uint8Array }>,
): void {
  mkdirSync(directory, { mode: 0o700 });
  try {
    writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
    writeTracks(directory, rows);
  } catch (error) {
    rmSync(directory, { recursive: true });
    throw error;
  }
}

function writeTracks(
  directory: string,
  rows: Iterable<{ metadata: string; pcm: Uint8Array }>,
): void {
  const index = openSync(join(directory, 'audio.jsonl'), 'wx', 0o600);
  const tracks = new Map<string, Track>();
  try {
    for (const { metadata, pcm } of rows) {
      const chunk = JSON.parse(metadata) as Omit<HearingChunk, 'pcm'>;
      const file = `${chunk.source}-${chunk.rate}.s16le`;
      let track = tracks.get(file);
      if (!track) {
        track = { fd: openSync(join(directory, file), 'wx', 0o600), offset: 0 };
        tracks.set(file, track);
      }
      writeSync(
        index,
        JSON.stringify({
          ...chunk,
          turnId: chunk.turnId ?? null,
          responseId: chunk.responseId ?? null,
          file,
          byteOffset: track.offset,
          samples: pcm.byteLength / 2,
        }) + '\n',
      );
      writeFileSync(track.fd, pcm);
      track.offset += pcm.byteLength;
    }
  } finally {
    closeSync(index);
    for (const { fd } of tracks.values()) closeSync(fd);
  }
}
