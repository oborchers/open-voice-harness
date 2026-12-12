import { useCallback, useEffect, useRef, useState } from 'react';
import type { BrowserEnv, SoundPreview } from '../platform/browser';

export function useSoundPreview(env: BrowserEnv, enabled: boolean, revision: unknown) {
  const sound = useRef<{ name: string; audio: SoundPreview } | undefined>(undefined);
  const [current, setCurrent] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const stop = useCallback(() => {
    sound.current?.audio.stop();
    sound.current = undefined;
    setCurrent(undefined);
  }, []);
  useEffect(() => {
    stop();
  }, [enabled, revision, stop]);
  useEffect(
    () => () => {
      sound.current?.audio.stop();
      sound.current = undefined;
    },
    [],
  );
  const toggle = async (name: string, path: string) => {
    if (sound.current?.name === name) {
      stop();
      return;
    }
    stop();
    setFailed(undefined);
    const audio = env.sound(path, () => {
      if (sound.current?.audio !== audio) return;
      stop();
    });
    sound.current = { name, audio };
    setCurrent(name);
    try {
      await audio.play();
    } catch {
      if (sound.current?.audio !== audio) return;
      stop();
      setFailed(name);
    }
  };
  return { current, failed, toggle };
}
