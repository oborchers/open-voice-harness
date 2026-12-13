import type { Event } from '@ovh/core/contracts';
import { eventData } from './report-data';

type Finding = { check: string; seq: number; detail: string };

function muteBoundary(e: Event): boolean {
  return (
    e.type === 'playback.clear' ||
    (e.type === 'playback.media_output' && eventData(e)['playing'] === true)
  );
}

/** Counter restarts from short quiet gaps do not erase received-but-muted sound. */
function mutedOutput(events: Event[], limit: number): Finding[] {
  const findings: Finding[] = [];
  let generation = '';
  let previous = 0;
  let total = 0;
  let reported = false;
  for (const e of events) {
    const next = `${e.clientGen}:${e.providerGen}`;
    if (generation !== next || muteBoundary(e)) {
      generation = next;
      previous = total = 0;
      reported = false;
    }
    const muted = eventData(e)['rtcMutedOutputMs'];
    if (e.type !== 'playback.diagnostic' || typeof muted !== 'number') continue;
    total += muted >= previous ? muted - previous : muted;
    previous = muted;
    if (reported || total <= limit * 1000) continue;
    reported = true;
    findings.push({
      check: 'sustained_muted_output',
      seq: e.seq,
      detail: `Received sound suppressed for ${(total / 1000).toFixed(1)} seconds across counter resets (limit ${limit} seconds) at ${e.time}.`,
    });
  }
  return findings;
}

interface PendingInput {
  event: Event;
  check: string;
  ended: number | undefined;
}

class UnconfirmedInputs {
  readonly findings: Finding[] = [];
  readonly information: Finding[] = [];
  private generation = '';
  private speaking = false;
  private pending: PendingInput[] = [];

  private report(input: PendingInput, reason: string): void {
    const target =
      input.check === 'duck_without_user_transcript' ? this.information : this.findings;
    target.push({
      check: input.check,
      seq: input.event.seq,
      detail: `No user transcript after ${input.event.type} at ${input.event.time} (${reason}). Missing confirmation is not acoustic proof of a false alarm.`,
    });
  }
  private finish(reason: string): void {
    for (const input of this.pending) this.report(input, reason);
    this.pending = [];
  }
  private expire(now: number): void {
    this.pending = this.pending.filter((input) => {
      if (input.ended === undefined || now - input.ended < 5000) return true;
      this.report(input, '5 seconds after local speech end');
      return false;
    });
  }
  event(e: Event): void {
    const next = `${e.clientGen}:${e.providerGen}`;
    if (this.generation !== next) {
      this.finish('generation ended');
      this.generation = next;
      this.speaking = false;
    }
    if (e.type === 'playback.interruption_released') {
      this.release(e);
      return;
    }
    const d = eventData(e),
      now = Date.parse(e.time);
    this.expire(now);
    if (e.type === 'playback.activity') {
      this.speaking = d['speaking'] === true;
      for (const input of this.pending) input.ended = this.speaking ? undefined : now;
    }
    if (e.type === 'live.transcript' && d['role'] === 'user') this.pending = [];
    if (e.type === 'playback.clear') this.clear(e);
    if (e.type === 'playback.diagnostic' && d['ducking'] === true)
      this.add(e, 'duck_without_user_transcript');
    if (
      ['provider.close_requested', 'live.closed'].includes(e.type) ||
      (e.type === 'session.voice' && d['state'] === 'detached')
    )
      this.finish('session or provider ended');
  }
  private clear(event: Event): void {
    this.pending = this.pending.filter((input) => {
      if (input.check !== 'stop_without_user_transcript') return true;
      this.report(input, 'next stop');
      return false;
    });
    const data = eventData(event);
    if (
      data['reason'] === 'speech' &&
      !['transcript', 'sustained'].includes(String(data['speechEvidence']))
    )
      this.add(event, 'stop_without_user_transcript');
  }
  private release(e: Event): void {
    this.pending = this.pending.filter((input) => {
      if (input.check !== 'stop_without_user_transcript') return true;
      this.information.push({
        check: 'stop_released',
        seq: input.event.seq,
        detail: `Client released the stop at ${e.time}.`,
      });
      return false;
    });
  }
  private add(event: Event, check: string): void {
    this.pending.push({ event, check, ended: this.speaking ? undefined : Date.parse(event.time) });
  }
}

export function interruptionReport(events: Event[], mutedLimitSeconds: number) {
  const inputs = new UnconfirmedInputs();
  for (const e of events) inputs.event(e);
  return {
    findings: [...mutedOutput(events, mutedLimitSeconds), ...inputs.findings],
    information: inputs.information,
  };
}
