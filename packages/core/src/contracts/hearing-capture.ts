import type { AudioControl, SessionId } from './generated';

export type HearingPcm = Extract<AudioControl, { type: 'hearing_pcm' }>;

export interface HearingChunk {
  source: 'webrtc-track';
  receivedAtMs: number;
  rate: number;
  providerGen: number;
  clientGen: number;
  playbackEpoch: number;
  pcm: string;
  timeMs?: number;
  frame?: number;
}

export interface HearingCapture {
  enabled(id: SessionId): boolean;
  write(id: SessionId, chunk: HearingChunk): void;
}
