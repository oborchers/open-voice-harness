/** Remembers in this browser that the microphone was open once. It proves nothing to the server. */
const key = 'ovh.microphone.allowed';

export interface MicrophoneMemory {
  allowed(): boolean;
  write(allowed: boolean): void;
}

export const microphoneMemory: MicrophoneMemory = {
  allowed() {
    try {
      return localStorage.getItem(key) !== null;
    } catch {
      return false;
    }
  },
  write(allowed) {
    try {
      if (allowed) localStorage.setItem(key, 'yes');
      else localStorage.removeItem(key);
    } catch {
      // Storage can be unavailable. A call then asks for the microphone first, as before.
    }
  },
};
