import type { Theme } from '../setup';
import { SettingSelect } from '../setting-select';

const options = [
  { value: 'system', label: 'Same as device' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/** Light or dark. It sits in Settings because people rarely change it. */
export function ThemeSetting({ theme }: { theme: Theme }) {
  return (
    <section className="mb-8 space-y-2">
      <SettingSelect
        label="Theme"
        value={theme.choice}
        options={options}
        change={(next) => theme.choose(next as Theme['choice'])}
      />
    </section>
  );
}
