import type { PlaybackProgress } from '@ovh/core/contracts';
import type { VoiceDevice } from './ports';
import { endTone } from './reconnect';
import { failedStart } from './call-controls';
import type { Reconnect } from './reconnect';

function isHangup(reason: string): boolean {
  return reason === 'ended' || reason === 'call_ended';
}

export function captureOff(device: VoiceDevice | undefined, reason: string) {
  const time = isHangup(reason) ? device?.pauseCapture?.() : device?.stopCapture?.();
  return time === undefined
    ? undefined
    : { time, microphoneState: 'off' as const, microphoneReason: reason };
}

/** Server hangup never waits for the sound. Only local resources do. False: closing failed. */
export async function finishCallAudio({
  device,
  link,
  finalPosition,
  reason,
  finishLink,
  playTone,
  everReady,
}: {
  device: VoiceDevice | undefined;
  link: Reconnect | undefined;
  finalPosition: Promise<PlaybackProgress> | undefined;
  reason: string;
  finishLink: boolean;
  playTone: boolean;
  everReady: boolean;
}): Promise<boolean> {
  device?.stop();
  const tone = isHangup(reason) && playTone ? endTone(device, reason, everReady) : undefined;
  await link?.finish(finalPosition, finishLink, tone, failedStart(reason));
  if (tone) await tone;
  else if (playTone) await endTone(device, reason, everReady);
  if (isHangup(reason)) device?.stopCapture?.();
  try {
    await device?.close();
  } catch {
    return false;
  }
  return true;
}
