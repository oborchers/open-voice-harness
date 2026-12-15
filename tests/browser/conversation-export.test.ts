import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import {
  parseId,
  type ConversationAttachment,
  type SessionId,
  type TranscriptEntry,
} from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';

const title = 'Übung im Dezember';
const onlyB = 'Only conversation B contains this.';
const split = ['    Kornblumen', 'blau.\n'] as const;
const later = 'Zweiter Anruf in Gespräch A';
const first =
  'Grüße aus Köln. 日本語 και Καλημέρα. 🪻\n'.repeat(160) +
  '\n```ts\n  const grüße = "ÖÄÜ ß";\n  console.log(grüße);\n```\n~~~\n';
const ending = 'Letzter Beitrag mit Dateiverweisen. ÖÄÜ ß';
const toolDetail = 'Ergebnis vollständig.\n  Hier steht auch das gespeicherte Detail.';
const toolId = parseId('call', 'call_' + '0'.repeat(26));
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

class ObservedLive extends FakeLive {
  readonly generations: number[] = [];
  override connect(input: Parameters<FakeLive['connect']>[0]): void {
    this.generations.push(input.providerGen);
    super.connect(input);
  }
  get active() {
    return this.accepts(this.generations.at(-1)!);
  }
}

function startFixture() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-browser-export-')));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile.attachments]
mediaTypes=["text/plain"]
`,
  );
  const lives = new Map<SessionId, ObservedLive>();
  const runtime = startTestRuntime(
    { cwd, home, port: 0 },
    {
      live(id) {
        const live = new ObservedLive();
        lives.set(id, live);
        return live;
      },
    },
  );
  const { store } = runtime;
  const a = store.conversations.selected(cwd)!;
  const b = store.create(cwd).id;
  const say = (id: SessionId, text: string) =>
    store.transcript(id, { role: 'user', text, origin: 'typed', hearing: 'received' });
  say(a, title);
  say(b, title);
  say(a, first);
  store.transcript(a, {
    role: 'agent',
    text: 'Recherche begonnen',
    origin: 'agent',
    hearing: 'received',
    toolEvent: { kind: 'tool_call', state: 'running', tool: 'fixture_read', callId: toolId },
  });
  for (let n = 1; n <= 96; n++) {
    say(a, `Gespeicherte Übung ${n}`);
    say(b, `Private Testzeile B ${n}`);
  }
  say(b, onlyB);
  return { runtime, cwd, home, a, b, lives };
}

type Fixture = ReturnType<typeof startFixture>;
const historyPath = (id: SessionId) => `/v1/conversations/${conversationId(id)}`;

async function attach(f: Fixture, name: string) {
  const response = await fetch(new URL(`${historyPath(f.a)}/attachments`, f.runtime.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': name },
    body: JSON.stringify({ name, mediaType: 'text/plain', data: btoa('fixture bytes') }),
  });
  expect(response.status).toBe(200);
  const { kind, id, reference } = (await response.json()) as ConversationAttachment;
  return { kind, id, name, reference };
}

async function pressButton(page: Page, name: string) {
  await button(page, name).focus();
  await page.keyboard.press('Enter');
}

const endCall = (page: Page) =>
  page
    .getByRole('region', { name: 'Current call' })
    .getByRole('button', { name: 'End call', exact: true });

async function openSidebar(page: Page, phone: boolean) {
  if (phone) await pressButton(page, 'Show conversations');
  return page.getByRole('navigation', { name: 'Conversations' });
}

async function seedCalls(page: Page, f: Fixture, phone: boolean) {
  const { store } = f.runtime;
  // A is selected in the fixture, but the client starts on the new-conversation screen.
  const navigation = await openSidebar(page, phone);
  const index = store.conversations
    .list(f.cwd, 100)
    .conversations.findIndex(({ sessionId }) => sessionId === f.a);
  await navigation.getByRole('button', { name: title, exact: true }).nth(index).click();
  await pressButton(page, 'Resume conversation');
  await page.getByText('Listening', { exact: true }).waitFor();
  const live = f.lives.get(f.a)!;
  const firstGen = live.generations.at(-1)!;
  const voice = { role: 'assistant', origin: 'voice', responseId: 'same-turn' } as const;
  for (const text of split) {
    store.transcript(f.a, { ...voice, providerGen: firstGen, text, hearing: 'played' });
  }
  await endCall(page).press('Enter');
  await pressButton(page, 'Resume conversation');
  await page.getByText('Listening', { exact: true }).waitFor();
  const secondGen = f.lives.get(f.a)!.generations.at(-1)!;
  expect(secondGen).toBeGreaterThan(firstGen);
  store.transcript(f.a, {
    ...voice,
    providerGen: secondGen,
    text: later,
    hearing: 'interrupted',
  });
  store.transcript(f.a, {
    role: 'agent',
    text: 'Recherche abgeschlossen',
    origin: 'agent',
    hearing: 'received',
    toolEvent: {
      kind: 'tool_result',
      state: 'completed',
      tool: 'fixture_read',
      callId: toolId,
      detail: toolDetail,
    },
  });
  const available = await attach(f, 'Grüße.txt');
  const missing = await attach(f, 'Fehlende Übersicht.txt');
  rmSync(join(f.home, 'state/attachments', f.a, missing.id));
  store.transcript(f.a, {
    role: 'user',
    text: ending,
    origin: 'typed',
    hearing: 'received',
    attachments: [available, missing].map(({ kind, name, reference }) => ({
      kind,
      name,
      reference,
    })),
  });
  await endCall(page).press('Enter');
  await openSidebar(page, phone);
  await page
    .getByRole('navigation', { name: 'Conversations' })
    .locator('button:not([aria-current])')
    .and(button(page, title))
    .click();
  await pressButton(page, 'Resume conversation');
  await page.getByText('Listening', { exact: true }).waitFor();
  return { available, missing };
}

function checkContents(markdown: string, entries: TranscriptEntry[]) {
  // Compare each stored contribution with the downloaded text in its original position.
  // Two fragments form one literal, and their first fragment sits at the end of page one.
  let position = 0;
  const fragments = entries.slice(99, 101);
  expect(fragments.map(({ text }) => text)).toEqual([...split]);
  for (const [index, entry] of entries.entries()) {
    if (index === 100) continue;
    const speaker = { user: 'User', assistant: 'Assistant', agent: 'Agent' }[entry.role];
    const end = fragments[1]!.time;
    const time = index === 99 && entry.time !== end ? `${entry.time} to ${end}` : entry.time;
    const text = index === 99 ? split.join('') : entry.text;
    const fence = text === first ? '~~~~' : '~~~';
    const literal = `${fence}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}`;
    const content = `## ${speaker} · ${time}\n\n${literal}`;
    const next = markdown.indexOf(content, position);
    expect(next, `stored transcript position ${index + 1}`).toBeGreaterThanOrEqual(position);
    position = next + content.length;
  }
  expect(markdown.match(/^## /gm)).toHaveLength(entries.length - 1);
  expect(markdown).toContain('Tool call: fixture\\_read');
  expect(markdown).toContain('Tool result: fixture\\_read');
  expect(markdown.split('Call: ` ' + toolId + ' `')).toHaveLength(3);
  expect(markdown).toContain(toolDetail);
  expect(markdown).toContain('Playback interrupted');
  expect(markdown).not.toContain(onlyB);
  expect(markdown).not.toContain('Private Testzeile B');
}

async function screenshot(page: Page, device: string, state: string) {
  const directory = process.env.OVH_EXPORT_BROWSER_ARTIFACTS;
  if (directory) await page.screenshot({ path: join(directory, `export-${device}-${state}.png`) });
}

async function exportMenu(page: Page, phone: boolean) {
  const navigation = await openSidebar(page, phone);
  const rows = navigation.getByRole('listitem').filter({ has: button(page, title) });
  expect(await rows.count()).toBe(2);
  const current = page.locator('[aria-current="page"]');
  expect(await rows.filter({ has: current }).count()).toBe(1);
  const row = rows.filter({ hasNot: current });
  const trigger = row.getByRole('button', { name: `Options for ${title}`, exact: true });
  const open = async () => {
    await row.getByRole('button', { name: title, exact: true }).focus();
    await page.keyboard.press('Tab');
    expect(await trigger.and(page.locator(':focus')).count()).toBe(1);
    await page.keyboard.press('Enter');
    const item = page.getByRole('menuitem', { name: 'Download Markdown', exact: true });
    await item.waitFor();
    expect(await item.and(page.locator(':focus')).count()).toBe(1);
  };
  return { row, trigger, open };
}

async function observeExport(page: Page, path: string, cursor: number) {
  const release = Promise.withResolvers<void>();
  const requests: string[] = [];
  const downloads: string[] = [];
  page.on('download', (file) => downloads.push(file.suggestedFilename()));
  page.on('request', (request) => {
    const url = new URL(request.url());
    // The phone sidebar reloads the folder list when it opens again.
    if (url.pathname === '/v1/conversations/folders' && request.method() === 'GET') return;
    if (url.pathname.startsWith('/v1/conversations/'))
      requests.push(request.method() + ' ' + url.pathname + url.search);
  });
  let fail = true;
  await page.route(`**${path}?*`, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (fail && params.get('cursor') === String(cursor)) {
      await release.promise;
      await route.fulfill({ status: 503, json: { error: 'Second page unavailable' } });
    } else await route.continue();
  });
  return {
    downloads,
    requests,
    release,
    succeed: () => {
      fail = false;
    },
  };
}

for (const phone of [false, true]) {
  const device = phone ? 'phone' : 'desktop';
  test(`exports only the requested conversation across calls and pages on ${device}`, async () => {
    const browser = await chromium.launch();
    const f = startFixture();
    try {
      const page = await browser.newPage({
        viewport: phone ? { width: 390, height: 844 } : { width: 1100, height: 720 },
        hasTouch: phone,
        isMobile: phone,
      });
      page.setDefaultTimeout(5000);
      await page.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = () =>
          Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
      });
      await page.goto(f.runtime.url);
      const { available, missing } = await seedCalls(page, f, phone);
      const { store } = f.runtime;
      const entries = store.conversations.history(f.a);
      expect(entries).toHaveLength(104);
      const cursor = entries[99]!.sequence;
      expect(cursor).toBeGreaterThan(100);
      const path = historyPath(f.a);
      const pending = await observeExport(page, path, cursor);
      const live = f.lives.get(f.b)!;
      const generations = [...live.generations];
      const menu = await exportMenu(page, phone);
      await menu.open();
      await screenshot(page, device, 'menu');
      try {
        await page.keyboard.press('Enter');
        await menu.row.getByRole('status').getByText('Preparing download…').waitFor();
        await screenshot(page, device, 'loading');
      } finally {
        pending.release.resolve();
      }
      await menu.row
        .getByRole('status')
        .getByText('Could not download. Try Download Markdown again.')
        .waitFor();
      await screenshot(page, device, 'failure');
      expect(await menu.trigger.and(page.locator(':focus')).count()).toBe(1);
      expect(pending.downloads).toEqual([]);

      if (phone) {
        await pressButton(page, 'Close conversations');
        await openSidebar(page, phone);
        await menu.row
          .getByRole('status')
          .getByText('Could not download. Try Download Markdown again.')
          .waitFor();
      }
      pending.succeed();
      await menu.open();
      const completed = page.waitForEvent('download');
      await page.keyboard.press('Enter');
      const file = await completed;
      const name = `${title}-${conversationId(f.a)}.md`;
      expect(pending.downloads).toEqual([name]);
      const bytes = await Bun.file(await file.path()).bytes();
      const directory = process.env.OVH_EXPORT_BROWSER_ARTIFACTS;
      if (directory) await Bun.write(join(directory, `export-${device}-download.md`), bytes);
      const markdown = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      expect(markdown).toStartWith(`# ${title}\n\nConversation: \` ${conversationId(f.a)} \`\n`);
      checkContents(markdown, entries);
      expect(markdown).toContain(
        `Attachment: ${available.name} (file) \` ${available.reference} \`\n`,
      );
      expect(markdown).toEndWith(
        `Attachment: ${missing.name} (file) \` ${missing.reference} \` (file unavailable)\n`,
      );
      const reads = [0, cursor, 0, cursor].map(
        (at) => `GET ${path}?limit=100&cursor=${at}&includeAttachmentStatus=true`,
      );
      expect(pending.requests).toEqual(reads);
      expect(store.conversations.selected(f.cwd)).toBe(f.b);
      expect(live.active).toBe(true);
      expect(live.generations).toEqual(generations);
      if (phone) await pressButton(page, 'Close conversations');
      expect(await endCall(page).isVisible()).toBe(true);

      await page.getByRole('log').getByText(onlyB, { exact: true }).waitFor();
      if (phone) {
        await pressButton(page, 'Open call view');
        const view = page.getByRole('dialog', { name: 'Call view' });
        await view.getByText('Listening', { exact: true }).waitFor();
        await screenshot(page, device, 'active-call-view');
        await view.getByRole('button', { name: 'History', exact: true }).click();
        await page.getByRole('log').getByText(onlyB, { exact: true }).waitFor();
        expect(live.active).toBe(true);
        expect(live.generations).toEqual(generations);
      }
    } finally {
      await browser.close();
      f.runtime.close();
      rmSync(f.cwd, { force: true, recursive: true });
    }
  }, 30_000);
}
