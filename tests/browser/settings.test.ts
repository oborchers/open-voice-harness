import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page, type Request } from 'playwright';
import { applyTransition, previewTransition } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { localMediaPeer } from './rtc-peer';

const narrow = { width: 390, height: 844 };
const wide = { width: 1200, height: 900 };

async function withSettings(
  path: string,
  work: (page: Page, home: string) => Promise<void>,
  viewport = wide,
  setup?: (home: string) => void,
) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-browser-settings-'));
  const home = join(root, 'ovh');
  mkdirSync(home);
  const cleanup: (() => void | Promise<void>)[] = [
    () => rmSync(root, { force: true, recursive: true }),
  ];
  try {
    setup?.(home);
    const runtime = startTestRuntime(
      { home, cwd: home, port: 0 },
      {
        liveModelGet: () => Promise.reject(new Error('Offline browser fixture')),
        liveSockets: {
          open: () => {
            throw new Error('No calls in settings tests');
          },
        },
      },
    );
    cleanup.unshift(runtime.close);
    const browser = await chromium.launch({ timeout: 5000 });
    cleanup.unshift(() => browser.close());
    const page = await browser.newPage({ viewport });
    await localMediaPeer(page);
    page.setDefaultTimeout(5000);
    await page.goto(new URL(path, runtime.url).href);
    await work(page, home);
  } finally {
    for (const close of cleanup) await close();
  }
}

function writeSkill(folder: string, name: string, description: string) {
  const directory = join(folder, name);
  const path = join(directory, 'SKILL.md');
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    path,
    `---\nname: ${name}\ndescription: ${description}\n---\nFixture skill text.\n`,
  );
  return path;
}

test('choose a documented language, save a custom tag, and restore the default', async () => {
  await withSettings(
    '/settings/voice',
    async (page) => {
      const language = page.getByRole('combobox', { name: 'Language', exact: true });
      await language.click();
      await page.getByRole('option', { name: 'German', exact: true }).click();
      await page.waitForSelector('[aria-label="Language"][data-value="tag:de"]:enabled');
      await language.click();
      await page.getByRole('option', { name: 'Custom language' }).click();
      await page.getByRole('textbox', { name: 'Language tag' }).fill('de-AT');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForSelector('[aria-label="Language"][data-value="custom"]:enabled');
      await page.reload();
      const tag = page.getByRole('textbox', { name: 'Language tag' });
      await tag.waitFor();
      expect(await tag.inputValue()).toBe('de-AT');
      await language.click();
      await page.getByRole('option', { name: 'Use inherited language' }).click();
      await page.waitForSelector('[aria-label="Language"][data-value="default"]:enabled');
      expect(await tag.count()).toBe(0);
    },
    narrow,
    (home) => {
      writeFileSync(
        join(home, 'config.toml'),
        'config_version=1\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nresponsesModel="gpt-6-luna"\n',
      );
    },
  );
}, 15000);

for (const { adapter, profileVoice, override, viewport } of [
  { adapter: 'gpt-live', profileVoice: '', override: 'nuri', viewport: narrow },
  {
    adapter: 'gemini-live',
    profileVoice: 'Kore',
    override: 'Puck',
    viewport: { ...wide, width: 1280 },
  },
]) {
  test(`save and clear only the optional ${adapter} voice with the keyboard`, async () => {
    await withSettings(
      '/settings/voice',
      async (page) => {
        const voice = page
          .locator('label')
          .filter({ hasText: /^VoiceChoose a voice/ })
          .locator('input');
        const writes: unknown[] = [];
        const isSave = (request: Request) =>
          request.method() === 'PUT' && new URL(request.url()).pathname === '/v1/settings/live';
        page.on('request', (request) => {
          if (isSave(request)) writes.push(request.postDataJSON());
        });
        expect(await voice.inputValue()).toBe(profileVoice);
        const timing = page.getByText('Changes apply to the next call in this working folder.', {
          exact: true,
        });
        expect(await timing.count()).toBe(1);
        expect(await page.locator('[aria-label="Applies to"]').count()).toBe(0);
        await voice.press('Tab');
        if (profileVoice) {
          await voice.fill('');
          await voice.press('Tab');
          expect(await voice.inputValue()).toBe(profileVoice);
        }
        const saveVoice = async (value: string, key: string) => {
          await voice.fill(value);
          const response = page.waitForResponse((response) => isSave(response.request()));
          await voice.press(key);
          expect((await response).status()).toBe(200);
        };
        const otherKey = adapter === 'gpt-live' ? 'startSensitivity' : 'interruptionSource';
        const otherValue = adapter === 'gpt-live' ? 'low' : 'local';
        const interruption = page.getByRole('combobox', {
          name: adapter === 'gpt-live' ? 'Local speech sensitivity' : 'Interruption source',
        });
        await interruption.click();
        const interruptionSaved = page.waitForResponse((response) => isSave(response.request()));
        await page
          .getByRole('option', {
            name: adapter === 'gpt-live' ? 'Low' : 'Local detector',
            exact: true,
          })
          .click();
        expect((await interruptionSaved).status()).toBe(200);
        await saveVoice(override, 'Enter');
        await page.reload();
        expect(await voice.inputValue()).toBe(override);
        await saveVoice('   ', 'Tab');
        await page.reload();
        expect(await voice.inputValue()).toBe(profileVoice);
        expect(await timing.count()).toBe(1);
        expect(await page.locator('[aria-label="Applies to"]').count()).toBe(0);
        const other = { [otherKey]: otherValue };
        const block = (values: Record<string, string | number>) => ({
          adapters: { [adapter]: { configVersion: 1, values } },
        });
        expect(writes).toEqual([block(other), block({ ...other, voice: override }), block(other)]);
        await page.route('**/v1/settings/live*', async (route) => {
          if (!isSave(route.request())) return route.continue();
          await route.continue({ postData: JSON.stringify(block({ ...other, voice: 1 })) });
        });
        await voice.fill(override);
        const rejected = page.waitForResponse((response) => isSave(response.request()));
        await voice.press('Enter');
        expect((await rejected).status()).toBe(400);
        await page
          .getByRole('region', { name: 'Voice and turn detection' })
          .getByRole('alert')
          .filter({ hasText: `Invalid browser setting for ${adapter}: voice` })
          .waitFor();
        await page.reload();
        expect(await voice.inputValue()).toBe(profileVoice);
      },
      viewport,
      (home) =>
        writeFileSync(
          join(home, 'config.toml'),
          `config_version=1\n[profile]\nprompt="Synthetic browser fixture"\n[profile.live]\nadapter="${adapter}"\n[profile.live.adapters.${adapter}]\n${profileVoice ? `voice="${profileVoice}"\n` : 'responsesModel="gpt-6-luna"\n'}`,
        ),
    );
  }, 15000);
}

test('Personalization reloads a higher priority rule and shows why the old file was skipped', async () => {
  await withSettings(
    '/settings/personalization',
    async (page, home) => {
      await page.getByText(/\/CLAUDE\.md$/).waitFor();
      const rule = join(home, 'AGENTS.md');
      writeFileSync(rule, 'Fixture rule content');
      expect(await page.getByText(/\/AGENTS\.md$/).count()).toBe(0);
      await page.getByRole('button', { name: 'Reload rules' }).press('Enter');
      await page.getByText('Rules reloaded', { exact: true }).waitFor();
      expect(await page.getByText(/\/AGENTS\.md$/).count()).toBe(1);
      expect(await page.getByText(/\/CLAUDE\.md$/).count()).toBe(1);
      expect(await page.getByText('Skipped because the selected file takes priority').count()).toBe(
        1,
      );
      expect(await page.getByText('Loaded', { exact: true }).count()).toBe(1);
      expect(await page.getByText('Fixture rule content', { exact: true }).count()).toBe(0);
      expect(readFileSync(rule, 'utf8')).toBe('Fixture rule content');
      expect(
        await page
          .locator('section')
          .filter({ has: page.getByRole('heading', { name: 'Next call', exact: true }) })
          .getByRole('textbox')
          .count(),
      ).toBe(0);
    },
    narrow,
    (home) => writeFileSync(join(home, 'CLAUDE.md'), 'Original fixture rule'),
  );
});

test('Personalization reloads the catalog from disk independently of rules', async () => {
  const directory = `explicit-${'long-segment-'.repeat(12)}skills`;
  await withSettings(
    '/settings/personalization',
    async (page, home) => {
      await page.getByText('Read the existing fixture', { exact: true }).waitFor();
      writeSkill(join(home, directory), 'added', 'Read the new fixture');
      writeFileSync(join(home, 'AGENTS.md'), 'New fixture rule');
      const newSkill = page.getByText('Read the new fixture', { exact: true });
      expect(await newSkill.count()).toBe(0);
      await page.getByRole('button', { name: 'Reload skills', exact: true }).press('Enter');
      await newSkill.waitFor();
      expect(await page.getByText(/\/CLAUDE\.md$/).count()).toBe(1);
      expect(await page.getByText(/\/AGENTS\.md$/).count()).toBe(0);
      expect(await page.getByText('Fixture skill text.', { exact: true }).count()).toBe(0);
      expect(
        await page
          .locator('main')
          .filter({ hasText: 'Rule and skill files' })
          .evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    },
    narrow,
    (home) => {
      writeFileSync(
        join(home, 'config.toml'),
        `config_version=1\n[profile.sources]\nskill_paths=["./${directory}"]\n`,
      );
      writeFileSync(join(home, 'CLAUDE.md'), 'Original fixture rule');
      writeSkill(join(home, directory), 'existing', 'Read the existing fixture');
    },
  );
}, 15000);

test('Personalization saves a Pi source and shows which same-name skill is selected', async () => {
  const browserPath = '/settings/personalization';
  await withSettings(
    browserPath,
    async (page, home) => {
      const standard = writeSkill(join(home, 'skills'), 'report', 'Standard report description');
      const piRoot = join(home, '../.pi/agent/skills');
      const native = writeSkill(piRoot, 'report', 'Pi report description');
      writeSkill(piRoot, 'pi-only', 'Pi-only skill description');
      const standardText = readFileSync(standard, 'utf8');
      const nativeText = readFileSync(native, 'utf8');
      const reload = page.getByRole('button', { name: 'Reload skills', exact: true });
      await reload.press('Enter');
      await page.getByText('Standard report description', { exact: true }).waitFor();
      const pi = page.getByRole('checkbox', { name: 'Pi', exact: true });
      const save = page.getByRole('button', { name: 'Save skill sources', exact: true });
      const piOnly = page.getByText('Pi-only skill description', { exact: true });
      expect(await pi.isChecked()).toBe(false);
      expect(await piOnly.count()).toBe(0);
      await pi.press('Space');
      await save.press('Enter');
      await piOnly.waitFor();
      const standardRow = page
        .getByText('Standard report description', { exact: true })
        .locator('..');
      const piRow = page.getByText('Pi report description', { exact: true }).locator('..');
      expect(await standardRow.getByText('Selected', { exact: true }).count()).toBe(1);
      expect(await standardRow.getByText(/\/ovh\/skills\/report\/SKILL\.md$/).count()).toBe(1);
      expect(await piRow.getByText('Lower priority', { exact: true }).count()).toBe(1);
      expect(await piRow.getByText(/\/\.pi\/agent\/skills\/report\/SKILL\.md$/).count()).toBe(1);
      await page.reload();
      await piOnly.waitFor();
      expect(await pi.isChecked()).toBe(true);
      await pi.press('Space');
      await save.press('Enter');
      await piOnly.waitFor({ state: 'hidden' });
      await page.reload();
      await page.getByText('Standard report description', { exact: true }).waitFor();
      expect(await pi.isChecked()).toBe(false);
      expect(await page.getByText('Lower priority', { exact: true }).count()).toBe(0);
      expect(readFileSync(standard, 'utf8')).toBe(standardText);
      expect(readFileSync(native, 'utf8')).toBe(nativeText);
    },
    narrow,
  );
}, 15000);

test('Personalization persists an added directory and can remove a path that is a file', async () => {
  await withSettings(
    '/settings/personalization',
    async (page, home) => {
      await page
        .getByText('No skills found in the selected directories.', { exact: true })
        .waitFor();
      const invalid = join(home, 'not-a-folder');
      writeFileSync(invalid, 'This fixture is a file.');
      const directory = page.getByRole('textbox', { name: 'Additional skill directory' });
      const remove = page.getByRole('button', { name: `Remove ${invalid}`, exact: true });
      const save = page.getByRole('button', { name: 'Save skill sources', exact: true });
      const saved = page.getByRole('status').filter({ hasText: 'Skill sources saved' });
      const warning = page.getByText(/Some files could not be read|This path is a file/).first();
      await directory.fill(invalid);
      await page.getByRole('button', { name: 'Add directory', exact: true }).press('Enter');
      await save.press('Enter');
      await saved.waitFor();
      await warning.waitFor();
      await page.reload();
      await remove.waitFor();
      await warning.waitFor();
      await remove.press('Enter');
      await save.press('Enter');
      await saved.waitFor();
      await warning.waitFor({ state: 'hidden' });
      await page.reload();
      await page.getByText('No additional directories selected.', { exact: true }).waitFor();
      expect(await remove.count()).toBe(0);
      expect(readFileSync(invalid, 'utf8')).toBe('This fixture is a file.');
    },
    narrow,
  );
}, 15000);

test('Personalization preserves the catalog after an interrupted reload and can retry', async () => {
  await withSettings(
    '/settings/personalization',
    async (page, home) => {
      const reload = page.getByRole('button', { name: 'Reload skills', exact: true });
      await page.getByText('Original skill description', { exact: true }).waitFor();
      writeSkill(join(home, 'skills'), 'new', 'New skill description');
      const interrupted = Promise.withResolvers<void>();
      let requests = 0;
      const endpoint = '**/v1/settings/skills';
      await page.route(endpoint, async (route) => {
        requests += 1;
        await interrupted.promise;
        await route.abort('internetdisconnected');
      });
      try {
        await reload.press('Enter');
        await page
          .getByRole('status')
          .filter({ hasText: /Reloading skills/ })
          .waitFor();
        await reload.press('Enter');
      } finally {
        interrupted.resolve();
      }
      await page
        .getByRole('alert')
        .filter({ hasText: /skills.*could not|could not.*skills/i })
        .waitFor();
      expect(requests).toBe(1);
      expect(await page.getByText('Original skill description', { exact: true }).count()).toBe(1);
      expect(await page.getByText('New skill description', { exact: true }).count()).toBe(0);
      await page.unroute(endpoint);
      await reload.press('Enter');
      await page.getByText('New skill description', { exact: true }).waitFor();
    },
    narrow,
    (home) => {
      writeSkill(join(home, 'skills'), 'original', 'Original skill description');
    },
  );
}, 15000);

test('Back to app leaves Settings after opening a direct Models link', async () => {
  await withSettings(
    '/settings/models',
    async (page) => {
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await page.getByRole('link', { name: 'Models', exact: true }).click();
      await page.setViewportSize(wide);
      await page.getByRole('button', { name: 'Back to app' }).click();
      await page.waitForURL((url) => url.pathname === '/', { timeout: 1500 });
    },
    narrow,
  );
});

test('the default Models view keeps its controls when resizing the Settings landing page', async () => {
  await withSettings('/settings', async (page) => {
    await page.getByText('Setting sources', { exact: true }).click();
    await page.setViewportSize(narrow);
    await page.getByRole('button', { name: 'Back', exact: true }).waitFor();
    await page.getByText('Setting sources', { exact: true }).waitFor({ state: 'hidden' });
    await page.setViewportSize(wide);
    await page.getByText('Setting sources', { exact: true }).waitFor();
    expect(
      await page.locator('details[open] > summary', { hasText: 'Setting sources' }).count(),
    ).toBe(1);
    expect(new URL(page.url()).pathname).toBe('/settings');
  });
});

test('resizing keeps focus on visible settings and moves it when navigation disappears', async () => {
  await withSettings('/settings/models', async (page) => {
    const provider = page.getByRole('combobox', { name: 'Voice provider' });
    await provider.focus();
    await page.setViewportSize(narrow);
    const back = page.getByRole('button', { name: 'Back', exact: true });
    await back.waitFor();
    expect(await provider.evaluate((node) => node === document.activeElement)).toBe(true);
    await back.focus();
    await page.setViewportSize(wide);
    await page.waitForFunction(() => document.activeElement?.textContent === 'Models', undefined, {
      timeout: 1500,
    });
  });
});

test('Personalization shows an imported native selection above a different shared choice', async () => {
  await withSettings(
    '/settings/personalization',
    async (page) => {
      const effective = page.getByText('Native sources in use from the imported configuration');
      await effective.waitFor();
      expect(await effective.innerText()).toContain('Pi');
      const pi = page.getByRole('checkbox', { name: 'Pi', exact: true });
      expect(await pi.isChecked()).toBe(false);
      await page.getByLabel('Skill source scope').selectOption('folder');
      expect(await pi.isChecked()).toBe(true);
      await pi.press('Space');
      await page.getByRole('button', { name: 'Save skill sources', exact: true }).press('Enter');
      await page.getByText('Native sources in use from working folder settings').waitFor();
      expect(await page.getByText('Native Pi skill description', { exact: true }).count()).toBe(0);
    },
    narrow,
    (home) => {
      const profile = join(home, 'profiles/imported');
      mkdirSync(profile, { recursive: true });
      writeFileSync(join(home, 'config.toml'), 'config_version=1\ndefault_profile="imported"');
      writeFileSync(
        join(profile, 'profile.toml'),
        'config_version=1\n[profile.live]\nadapter="fake"\n[profile.sources]\nskill_sources=["pi"]',
      );
      writeSkill(join(home, '../.pi/agent/skills'), 'reference', 'Native Pi skill description');
      const options = { home, cwd: home };
      const token = /ovh migrate apply ([a-z0-9_-]+\.[0-9a-f]{64})/i.exec(
        previewTransition(options),
      );
      expect(token?.[1]).toBeDefined();
      applyTransition(options, token![1]!);
    },
  );
}, 15000);
