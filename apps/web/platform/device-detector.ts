import type { AudioWelcome } from '@ovh/core/contracts';
import { SpeechSuspicion } from '../audio/speech-suspicion';
import { SileroDetector } from '../audio/detector';
import { duckingDecision } from './ducking-devices';
import type { DeviceContext } from './device-context';

export async function configureDetector(
  c: DeviceContext,
  config: AudioWelcome['detector'],
): Promise<void> {
  if (config.implementation === 'manual') return;
  if (config.implementation !== 'silero') throw new Error('Unknown barge-in detector');
  const model = await c.environment.model();
  if (c.closed) {
    await model.close();
    return;
  }
  const suspicion = new SpeechSuspicion((speaking, probability) => {
    c.suspecting = speaking;
    c.duckProbability = probability;
    applySuspicion(c);
  }, config);
  c.detector = new SileroDetector(model, config, {
    probability: (value) => suspicion.observe(value),
    speech: (event) => {
      // Record the cause before RTC emits clear, so reports can correlate the stop.
      c.events.speech(event);
      if (c.rtc) c.rtc.speech(event.speaking && event.mode === 'barge-in');
      else c.post({ type: 'speech', event });
    },
    error: () => c.events.error(),
    now: () => c.context.currentTime * 1000,
  });
  c.events.startup?.('detector_ready');
}
export async function updateDucking(c: DeviceContext): Promise<void> {
  const stream = c.stream;
  const generation = c.captureGeneration;
  let devices: MediaDeviceInfo[] = [];
  try {
    devices = (await c.environment.devices?.()) ?? [];
  } catch {
    // Missing permission or output enumeration means unknown, preserving ducking.
  }
  if (c.closed || stream !== c.stream || generation !== c.captureGeneration) return;
  const decision = duckingDecision(
    c.ducking,
    stream?.getAudioTracks()[0]?.getSettings(),
    devices,
    c.rtc?.outputSink ?? c.outputSink,
  );
  // On an iPhone leftovers of the voice reach the detector, and ducking would follow the voice itself.
  c.duckingAllowed = decision.duckingAllowed && !(c.tapForCapture && !c.rtc);
  c.rtc?.allowDucking(c.duckingAllowed);
  c.post({ type: 'duck-policy', allowed: c.duckingAllowed });
  c.events.state({ ...c.state(), ...decision, duckingAllowed: c.duckingAllowed });
  applySuspicion(c);
}
function applySuspicion(c: DeviceContext): void {
  const speaking = c.suspecting && c.duckingAllowed;
  if (speaking === c.duckingActive) return;
  c.duckingActive = speaking;
  const time = c.context.currentTime * 1000;
  c.events.state({ time, ducking: speaking, duckProbability: c.duckProbability });
  if (c.rtc) c.rtc.suspect(speaking);
  else {
    c.post({ type: 'duck', speaking, time });
    const reason = speaking ? 'speech_suspected' : 'suspicion_over';
    c.media.intervention('output', speaking ? 'lowered' : 'released', reason);
  }
}
