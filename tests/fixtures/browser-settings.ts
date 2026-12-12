/** Invalid persisted settings must not prevent startup or erase another valid group. */
export const invalidSavedSettings = [
  { title: 'unknown settings group', value: 'unexpected=true\n[live.adapters.gpt-live]\nconfigVersion=1\n[live.adapters.gpt-live.values]\nvoice="juni"\n[earcons]\nenabled=false\n', live: true, sound: true, warning: 'unknown saved browser settings fields' },
  { title: 'unparseable TOML', value: '[live\nvoice="juni"', live: false, sound: false, warning: 'saved browser settings' },
  { title: 'invalid Live schema', value: '[live]\nvoice=42\n[earcons]\nenabled=false\n', live: false, sound: true, warning: 'saved Live settings' },
  { title: 'settings from a different adapter version', value: '[live.adapters.gpt-live]\nconfigVersion=99\n[live.adapters.gpt-live.values]\nmodel="gpt-live-1.1"\n[earcons]\nenabled=false\n', live: false, sound: true, warning: 'saved Live settings' },
  { title: 'retired voice', value: '[live.adapters.gpt-live]\nconfigVersion=1\n[live.adapters.gpt-live.values]\nvoice="retired-voice"\n[earcons]\nenabled=false\n', live: false, sound: true, warning: 'saved Live settings' },
  { title: 'invalid sound schema', value: '[live.adapters.gpt-live]\nconfigVersion=1\n[live.adapters.gpt-live.values]\nvoice="juni"\n[earcons]\nenabled="no"\n', live: true, sound: false, warning: 'saved sound settings' },
  { title: 'saved file path', value: '[live.adapters.gpt-live]\nconfigVersion=1\n[live.adapters.gpt-live.values]\nvoice="juni"\n[earcons.assets]\nready="/private/audio.wav"\n', live: true, sound: false, warning: 'saved sound settings' },
  { title: 'unknown sound choice', value: '[live.adapters.gpt-live]\nconfigVersion=1\n[live.adapters.gpt-live.values]\nvoice="juni"\n[earcons.assets]\nready="retired-tone"\n', live: true, sound: false, warning: 'saved sound settings' },
];
