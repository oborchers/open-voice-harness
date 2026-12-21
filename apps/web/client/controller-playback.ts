import { encodeAudio } from '@ovh/core/contracts';
import type { AudioWelcome } from '@ovh/core/contracts';
import type { WorkletEvent } from '../audio/bridge';
import type { ClientContext } from './controller-context';

export function audio(c: ClientContext, event: WorkletEvent): void {
  if (!c.welcome) return;
  if (event.type === 'mic') {
    if (c.welcome.transport === 'webrtc') return;
    if (!['active', 'waking'].includes(c.phase) && !(c.phase === 'standby' && !c.localCapture))
      return;
    const frame = encodeAudio({
      header: {
        version: 1,
        ...c.generations(),
        segment: event.segment,
        position: event.position,
        sampleRate: 24000,
        samples: event.samples.length,
      },
      samples: event.samples,
    });
    c.link?.send(frame);
  } else if (event.type === 'wake') {
    c.send({
      type: 'diagnostic',
      ...c.generations(),
      time: (event.frame / event.rate) * 1000,
      ...(event.prefixSamples !== undefined ? { wakePrefixSamples: event.prefixSamples } : {}),
      ...(event.toRenderMs !== undefined ? { wakeToRenderMs: event.toRenderMs } : {}),
    });
  } else if (event.type === 'stop') playbackStopped(c, event.stop, c.welcome);
  else if (event.type === 'progress') playbackProgress(c, event, c.welcome);
}
function playbackStopped(
  c: ClientContext,
  stop: Extract<WorkletEvent, { type: 'stop' }>['stop'],
  welcome: AudioWelcome,
): void {
  c.ports.output?.(false);
  welcome.playbackEpoch = stop.epoch;
  const progress = stop.progress;
  c.lastProgress = progress;
  c.send({
    type: 'clear',
    ...c.generations(),
    rendered: progress.rendered,
    discarded: progress.discarded,
    reason: c.stopReason ?? 'speech',
    ...(stop.speechEvidence ? { speechEvidence: stop.speechEvidence } : {}),
  });
  c.stopReason = undefined;
  c.send({ type: 'receipt', progress });
  c.send({
    type: 'diagnostic',
    ...c.generations(),
    time: (stop.flushFrame / stop.sampleRate) * 1000,
    sampleRate: stop.sampleRate,
    requestedFrame: stop.requestedFrame,
    flushFrame: stop.flushFrame,
  });
}
function playbackProgress(
  c: ClientContext,
  event: Extract<WorkletEvent, { type: 'progress' }>,
  welcome: AudioWelcome,
): void {
  c.ports.output?.(event.playing);
  c.lastProgress = event.progress;
  c.send({ type: 'receipt', progress: event.progress });
  c.send({
    type: 'diagnostic',
    ...c.generations(),
    time: (event.frame / event.rate) * 1000,
    sampleRate: event.rate,
    renderFrame: event.frame,
    quantumFrames: event.quantum,
    queueSamples: event.queue,
    targetMs: event.targetMs,
    underruns: event.metrics.underruns,
    rebufferings: event.metrics.rebufferings,
    renderDelayMs: event.renderDelayMs,
  });
  c.send({
    type: 'media_output',
    ...c.generations(),
    time: (event.frame / event.rate) * 1000,
    playing: event.playing,
  });
  c.notices.latency(event.renderDelayMs > (welcome.player.backlogMs ?? 500), c.phase);
}
