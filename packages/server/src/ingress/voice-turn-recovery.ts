import type { LiveEvent, SessionId } from '@ovh/core/contracts';
import type { Store } from '@ovh/core';

/** One local recovery command per voice turn, shared by the two recovery policies. */
class VoiceTurnRecovery {
  private turn = 0;
  private claimed = false;
  private answered = false;
  private speaking = false;
  private generation: number | undefined;
  private outputEnd: number | undefined;
  private lastEvent: LiveEvent | undefined;
  private lastEligible = false;
  activity(speaking: boolean): void {
    if (speaking && !this.speaking) this.begin();
    this.speaking = speaking;
  }
  private begin(): void {
    this.turn++;
    this.claimed = this.answered = false;
  }
  user(event: LiveEvent): number | undefined {
    if (event === this.lastEvent) return this.lastEligible ? this.turn : undefined;
    this.lastEvent = event;
    this.lastEligible = false;
    if (event.providerGen !== this.generation) {
      if (this.generation !== undefined) this.reset();
      this.generation = event.providerGen;
    }
    if (event.type !== 'transcript' || event.role !== 'user' || !event.text.trim()) return;
    const afterOutput =
      event.providerTiming !== undefined &&
      this.outputEnd !== undefined &&
      event.providerTiming.startMs >= this.outputEnd;
    if (this.answered && !afterOutput) return;
    if (!this.turn || this.answered) this.begin();
    this.lastEligible = true;
    return this.turn;
  }
  output(end?: number): void {
    this.answered = true;
    if (end !== undefined) this.outputEnd = Math.max(this.outputEnd ?? 0, end);
  }
  claim(turn: number): boolean {
    if (turn !== this.turn || this.claimed) return false;
    this.claimed = true;
    return true;
  }
  reset(): void {
    this.begin();
    this.outputEnd = undefined;
    this.speaking = false;
  }
}

const sessions = new WeakMap<Store, Map<SessionId, VoiceTurnRecovery>>();
export function voiceTurnRecovery(store: Store, id: SessionId): VoiceTurnRecovery {
  let turns = sessions.get(store);
  if (!turns) sessions.set(store, (turns = new Map<SessionId, VoiceTurnRecovery>()));
  let recovery = turns.get(id);
  if (!recovery) turns.set(id, (recovery = new VoiceTurnRecovery()));
  return recovery;
}
