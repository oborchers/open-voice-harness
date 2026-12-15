import { useCallback, useEffect, useRef, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { audioOutputKey } from '../platform/audio-output';
import { AudioDeviceSetting } from './audio-device-setting';
import { Button } from './button';

function useOutputTest(env: BrowserEnv, calling: boolean, selected: string) {
  const [playing, setPlaying] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const test = useRef<AbortController>(null);
  const stop = useCallback(() => {
    test.current?.abort();
    setPlaying(false);
  }, []);
  useEffect(() => {
    const unlisten = env.onPageHide(stop, true);
    return () => {
      test.current?.abort();
      unlisten();
    };
  }, [env, stop]);
  useEffect(() => {
    if (calling) stop();
  }, [calling, stop]);
  const play = async () => {
    const controller = new AbortController();
    test.current = controller;
    setFeedback(undefined);
    setPlaying(true);
    try {
      await env.testOutput(controller.signal, (sink) => {
        if (selected && !sink)
          setFeedback({
            text: 'The saved output could not be opened. Playing on the system default.',
          });
      });
    } catch {
      if (!controller.signal.aborted)
        setFeedback({
          text: 'The test sound could not play. Check your audio output and try again.',
          error: true,
        });
    } finally {
      if (!controller.signal.aborted) setPlaying(false);
    }
  };
  return { play, stop, playing, feedback, clear: () => setFeedback(undefined) };
}

export function OutputSetting({
  env,
  devices,
  calling,
}: {
  env: BrowserEnv;
  devices: MediaDeviceInfo[] | undefined;
  calling: boolean;
}) {
  const [selected, setSelected] = useState(() => env.stored(audioOutputKey) ?? '');
  const { play, stop, playing, feedback, clear } = useOutputTest(env, calling, selected);
  return (
    <section className="space-y-3 border-t border-line pt-5">
      {env.outputs.supported() ? (
        <AudioDeviceSetting
          label="Audio output"
          deviceName="Output"
          devices={devices}
          selected={selected}
          choose={(id) => {
            stop();
            clear();
            env.store(audioOutputKey, id);
            setSelected(id);
          }}
        />
      ) : (
        <>
          <h3 className="text-sm font-medium">Audio output</h3>
          <p className="text-sm text-muted">
            Your browser manages audio output. Change it in your system sound settings.
          </p>
        </>
      )}
      <Button disabled={calling} onClick={playing ? stop : () => void play()}>
        {playing ? 'Stop test sound' : 'Play test sound'}
      </Button>
      {feedback && (
        <p
          role={feedback.error ? 'alert' : 'status'}
          className={feedback.error ? 'text-sm text-bad' : 'text-sm text-muted'}
        >
          {feedback.text}
        </p>
      )}
    </section>
  );
}
