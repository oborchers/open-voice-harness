import type { ConnectionRequest, Digest, Session, SessionId } from '../contracts';
import { Conflict } from '../kernel-errors';
import type { Kernel } from '../kernel';
import type { VoiceClaim, VoiceState } from './state';

/** Call owns connection generations and voice transitions within the shared transaction. */
export class CallConnections {
  constructor(
    private readonly kernel: Pick<Kernel, 'transaction' | 'session' | 'saveSession' | 'append'>,
    private readonly voice: Pick<VoiceState, 'claim'>,
  ) {}
  connect(id: SessionId, kind: ConnectionRequest['kind'], source?: 'audio'): Session {
    return this.kernel.transaction(() => {
      const session = this.kernel.session(id);
      const field = {
        client: 'clientGen',
        provider: 'providerGen',
        backend: 'backendGen',
        playback: 'playbackEpoch',
      } as const;
      session[field[kind]]++;
      if (kind === 'client') session.state = 'live';
      this.kernel.saveSession(session);
      this.kernel.append(session, `connection.${kind}`, source ?? 'runtime', [id], session);
      return session;
    });
  }
  claimVoice(id: SessionId, expected: number, input: VoiceClaim, digest: Digest) {
    return this.kernel.transaction(() => {
      if (this.kernel.session(id).clientGen !== expected) throw new Conflict('taken_over');
      const recovery = this.voice.claim(id, input, digest);
      if (!recovery) throw new Conflict('resume_unavailable');
      const session = this.connect(id, 'client');
      return { session, ...recovery };
    });
  }
  voiceStatus(id: SessionId, state: Session['state']): void {
    this.kernel.transaction(() => {
      const session = this.kernel.session(id);
      session.state = state;
      this.kernel.saveSession(session);
      this.kernel.append(session, 'session.voice', 'audio', [id], { state });
    });
  }
  accepts(
    id: SessionId,
    generations: Partial<
      Pick<Session, 'clientGen' | 'providerGen' | 'backendGen' | 'playbackEpoch'>
    >,
  ): boolean {
    const session = this.kernel.session(id);
    return Object.entries(generations).every(
      ([key, value]) => session[key as keyof Session] === value,
    );
  }
}
