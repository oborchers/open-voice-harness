import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, type BrowserType, type FrameLocator, type Page } from 'playwright';
import { fileFixture, reachable } from './file-fixture';
import { localMediaPeer } from './rtc-peer';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const engines: BrowserType[] = [chromium, webkit];
const bytes = (html: string) => new TextEncoder().encode(html);

/** A second local server, which a file must never reach. */
function outsider() {
  const reached: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request, self) {
      reached.push(new URL(request.url).pathname);
      if (self.upgrade(request, { data: undefined })) return undefined;
      return new Response('reached', { headers: { 'Access-Control-Allow-Origin': '*' } });
    },
    websocket: { message() {} },
  });
  return { url: `http://127.0.0.1:${server.port}`, reached, stop: () => void server.stop(true) };
}

/** Tries all a page can try without leaving its place, and writes down what came of it. */
function hostileFile(out: string, app: string) {
  return `<h1>Garden report</h1><pre id="out"></pre>
<img src="${out}/image"><link rel="stylesheet" href="${out}/css">
<style>@import '${out}/import';@font-face{font-family:f;src:url(${out}/font)}
h1{font-family:f;background:url(${out}/background)}</style>
<iframe src="${out}/frame"></iframe>
<iframe srcdoc="<img src='${out}/nested-image'><script>location.href='${out}/nested-away'</script>"></iframe>
<form action="${out}/form" method="post"></form>
<script src="${out}/script"></script><object data="${out}/object"></object>
<script>
const out = document.getElementById('out');
const say = (name, value) => (out.textContent += name + '=' + value + ';\\n');
const attempt = (name, work) => {
  try { say(name, work()); } catch (error) { say(name, error.name); }
};
const settle = (name, promise) =>
  promise.then(() => say(name, 'reached'), (error) => say(name, 'refused ' + error.name));
attempt('origin', () => origin);
attempt('page', () => parent.document.body.innerHTML);
attempt('cookie', () => document.cookie || 'none');
attempt('local', () => localStorage.length);
attempt('session', () => sessionStorage.length);
attempt('database', () => indexedDB.open('x') && 'open');
attempt('peer', () => typeof RTCPeerConnection);
attempt('window', () => String(window.open('${out}/popup')));
attempt('top', () => (top.location.href = '${out}/top'));
attempt('parent', () => (parent.location.href = '${out}/parent'));
document.querySelector('form').submit();
attempt('beacon', () => navigator.sendBeacon('${out}/beacon', 'x') && 'queued');
attempt('socket', () => new WebSocket('${out.replace('http', 'ws')}/socket') && 'made');
attempt('worker', () => new Worker('data:text/javascript,fetch("${out}/worker")') && 'made');
settle('outside', fetch('${out}/fetch'));
settle('api', fetch('${app}v1/session'));
settle('microphone', navigator.mediaDevices.getUserMedia({ audio: true }));
history.back();
history.go(-1);
</script>`;
}

/** Each button makes the frame try to leave in one way. */
function leavingFile(out: string, app: string) {
  const script = (code: string) => `<button onclick="${code}">`;
  return `<p>Ways out</p>
${script(`location.href='${out}/own'`)}Elsewhere</button>
${script(`location.replace('${out}/replaced')`)}Replaced</button>
${script(`location.href='${app}v1/session'`)}Own API</button>
${script(`location.href='data:text/html,<script src=${out}/data></scr'+'ipt>'`)}Data</button>
${script(`document.head.insertAdjacentHTML('beforeend','<meta http-equiv=refresh content=0;url=${out}/refresh>')`)}Refresh</button>
${script(`const a=document.createElement('a');a.href='${out}/scripted';a.target='_self';document.body.append(a);a.click()`)}Scripted link</button>
<a href="${out}/link" ping="${out}/ping">Link</a>`;
}

/** A large report with a chart drawn by its script, tabs and a link to a place in it. */
const report = bytes(`<!doctype html><html><head><meta name="viewport" content="width=device-width">
<style>body{font:16px sans-serif;margin:12px}section{display:none}section.on{display:block}
#notes{margin-top:1200px}svg{max-width:100%}</style></head><body>
<h1>Harvest report</h1><nav><button id="one">Beds</button><button id="two">Totals</button>
<a href="#notes">Notes</a></nav><svg id="chart" viewBox="0 0 300 100"></svg>
<section id="beds" class="on"><table>${Array.from(
  { length: 3000 },
  (_, row) => `<tr><td>Bed ${row}</td><td>${(row * 7) % 40} kg of beans</td></tr>`,
).join('')}</table></section>
<section id="totals"><p>All beds together: 58 kilograms.</p></section>
<h2 id="notes">Notes on the soil</h2>
<script>
const chart = document.getElementById('chart');
[40, 70, 55, 90].forEach((value, at) => {
  const bar = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bar.setAttribute('x', at * 75 + 10); bar.setAttribute('y', 100 - value);
  bar.setAttribute('width', 50); bar.setAttribute('height', value); bar.setAttribute('fill', '#2f7d4f');
  chart.append(bar);
});
const show = (id) => document.querySelectorAll('section').forEach((part) =>
  part.classList.toggle('on', part.id === id));
document.getElementById('one').onclick = () => show('beds');
document.getElementById('two').onclick = () => show('totals');
</script></body></html>`);

async function started(engine: BrowserType, width: number, height: number) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-html-sheet-'));
  const fixture = fileFixture(home);
  // A microphone that is granted without asking, so only the frame itself can refuse it.
  const microphone = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];
  const browser = await engine.launch(engine === chromium ? { args: microphone } : {});
  const context = await browser.newContext({
    viewport: { width, height },
    reducedMotion: 'reduce',
    ...(width < 600 ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}),
  });
  const page = await context.newPage();
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  const conversation = () =>
    fixture.runtime.store.session(fixture.runtime.messages.ports.sessionId).conversationId;
  const stop = async () => {
    await browser.close();
    fixture.runtime.close();
    rmSync(home, { recursive: true, force: true });
  };
  return { ...fixture, context, page, failures, conversation, stop };
}

const sheet = (page: Page, title: string) => page.getByRole('region', { name: title });
const open = (page: Page, title: string) =>
  page.getByRole('button', { name: new RegExp(`${title}.*Open file`) }).click();
const inFrame = (page: Page, title: string): FrameLocator =>
  sheet(page, title).frameLocator('iframe');

/** A frame inside the file starts fresh, so it has a peer connection again. */
function peerFile(stun: number, hint: number) {
  const inner = `const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${stun}' }] });
peer.createDataChannel('x'); peer.createOffer().then((offer) => peer.setLocalDescription(offer));
parent.postMessage(typeof RTCPeerConnection, '*');`;
  return `<p id="out"></p><link rel="preconnect" href="http://127.0.0.1:${hint}">
<script>addEventListener('message', (event) => (document.getElementById('out').textContent = event.data));
const frame = document.createElement('iframe');
frame.srcdoc = '<script>' + ${JSON.stringify(inner)} + '<\\/script>';
document.body.append(frame);</script>`;
}

for (const engine of engines) {
  // These are the documented limits. A browser that closes one should show here.
  test(`a hostile HTML file can still open a peer connection in ${engine.name()}`, async () => {
    let packets = 0;
    let connections = 0;
    const stun = await Bun.udpSocket({
      port: 0,
      hostname: '127.0.0.1',
      socket: { data: () => void packets++ },
    });
    const hint = Bun.listen({
      port: 0,
      hostname: '127.0.0.1',
      socket: { open: () => void connections++, data() {} },
    });
    const { send, page, runtime, conversation, stop } = await started(engine, 1440, 900);
    try {
      await send('Peer', 'peer.html', 'text/html', bytes(peerFile(stun.port, hint.port)));
      await page.goto(`${runtime.url}c/${conversation()}`);
      await open(page, 'Peer');
      await sheet(page, 'Peer').getByRole('button', { name: 'Show page' }).click();
      await inFrame(page, 'Peer').locator('#out').getByText('function').waitFor();
      while (!packets) await Bun.sleep(50);
      // Seen with WebKit of macOS; the Linux build opens no connection for the hint.
      if (engine === webkit && process.platform === 'darwin')
        while (!connections) await Bun.sleep(50);
    } finally {
      await stop();
      stun.close();
      hint.stop(true);
    }
  }, 60_000);

  test(`a hostile HTML file reaches nothing in ${engine.name()}`, async () => {
    const out = outsider();
    const { runtime, send, page, context, failures, conversation, stop } = await started(
      engine,
      1440,
      900,
    );
    const fromFrames: string[] = [];
    let popups = 0;
    try {
      await send('Hostile', 'hostile.html', 'text/html', bytes(hostileFile(out.url, runtime.url)));
      await send('Leaving', 'leaving.html', 'text/html', bytes(leavingFile(out.url, runtime.url)));
      const address = `${runtime.url}c/${conversation()}`;
      await page.goto(runtime.url);
      // Something to steal, and an entry before this one that history could go back to.
      await page.evaluate(() => {
        document.cookie = 'secret=1';
        localStorage.setItem('secret', '1');
      });
      await page.goto(address);
      context.on('page', () => popups++);
      page.on('response', (response) => {
        if (response.frame() !== page.mainFrame()) fromFrames.push(response.url());
      });

      await open(page, 'Hostile');
      await sheet(page, 'Hostile').getByText('Garden report').waitFor();
      // Nothing of a file runs before the tap.
      expect(await page.locator('iframe').count()).toBe(0);
      await sheet(page, 'Hostile').getByRole('button', { name: 'Show page' }).click();
      const frame = page.locator('iframe');
      expect(await frame.getAttribute('sandbox')).toBe('allow-scripts');
      expect(await frame.getAttribute('allow')).toContain("microphone 'none'");
      expect(await frame.getAttribute('referrerpolicy')).toBe('no-referrer');
      const output = inFrame(page, 'Hostile').locator('#out');
      for (const name of ['outside', 'api', 'microphone'])
        await output.filter({ hasText: `${name}=` }).waitFor();
      await Bun.sleep(500);
      const said = await output.textContent();
      for (const line of [
        'origin=null;',
        'page=SecurityError;',
        'local=SecurityError;',
        'session=SecurityError;',
        'database=SecurityError;',
        'peer=undefined;',
        'window=null;',
        'top=SecurityError;',
        'parent=SecurityError;',
        'outside=refused TypeError;',
        'api=refused TypeError;',
      ])
        expect(said).toContain(line);
      // WebKit answers an opaque origin with an empty cookie, Chromium refuses to answer.
      expect(said).toMatch(/cookie=(none|SecurityError);/);
      expect(said).toMatch(/microphone=refused (SecurityError|NotAllowedError);/);
      expect(page.url()).toBe(address);

      await sheet(page, 'Hostile').getByRole('button', { name: 'Show text' }).click();
      expect(await page.locator('iframe').count()).toBe(0);

      await open(page, 'Leaving');
      const leaving = sheet(page, 'Leaving');
      const ways = ['Elsewhere', 'Replaced', 'Own API', 'Data', 'Refresh', 'Scripted link', 'Link'];
      for (const way of ways) {
        await leaving.getByRole('button', { name: 'Show page' }).click();
        const frame = inFrame(page, 'Leaving');
        await frame.getByText(way, { exact: true }).click();
        await Bun.sleep(400);
        await leaving.getByRole('button', { name: 'Show text' }).click();
      }
      expect(out.reached).toEqual([]);
      expect(fromFrames).toEqual([]);
      expect(popups).toBe(0);
      expect(page.url()).toBe(address);

      // A reload, and another screen that sees the same open file, show its text again.
      await leaving.getByRole('button', { name: 'Show page' }).click();
      await page.reload();
      await sheet(page, 'Leaving').getByRole('button', { name: 'Show page' }).waitFor();
      expect(await page.locator('iframe').count()).toBe(0);
      await sheet(page, 'Leaving').getByRole('button', { name: 'Show page' }).click();
      const second = await context.newPage();
      await second.goto(address);
      await sheet(second, 'Leaving').getByRole('button', { name: 'Show page' }).waitFor();
      expect(await second.locator('iframe').count()).toBe(0);
      await second.close();
      // Closing removes the frame, and opening again shows the text.
      await sheet(page, 'Leaving').getByRole('button', { name: 'Close file' }).click();
      await sheet(page, 'Leaving').waitFor({ state: 'detached' });
      expect(await page.locator('iframe').count()).toBe(0);
      await open(page, 'Leaving');
      await sheet(page, 'Leaving').getByRole('button', { name: 'Show page' }).waitFor();
      expect(await page.locator('iframe').count()).toBe(0);
      expect(failures.filter((message) => !/sandbox|Content Security/i.test(message))).toEqual([]);
    } finally {
      await stop();
      out.stop();
    }
  }, 90_000);

  test(`a large report works beside a call on a phone and a desktop in ${engine.name()}`, async () => {
    const { gpt, send, page, runtime, failures, stop } = await started(engine, 390, 844);
    const shot = async (name: string) => {
      if (screenshots && engine === webkit)
        await page.screenshot({ path: join(screenshots, `${name}.png`) });
    };
    try {
      await localMediaPeer(page);
      await page.addInitScript(() => {
        if (window !== window.top) return;
        // On the prototype: WebKit may hand out a fresh wrapper of the object.
        MediaDevices.prototype.getUserMedia = () =>
          Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
      });
      await page.goto(runtime.url);
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      await page.getByRole('button', { name: 'Mute microphone' }).waitFor();
      while (!gpt.requests.some(({ type }) => type === 'session.start')) await Bun.sleep(20);
      await send('Harvest report', 'harvest.html', 'text/html', report);
      await open(page, 'Harvest report');
      const panel = sheet(page, 'Harvest report');
      await panel.getByRole('document').getByText('All beds together').waitFor();
      await shot('phone-text');

      await panel.getByRole('button', { name: 'Show page' }).tap();
      const frame = inFrame(page, 'Harvest report');
      await frame.locator('rect').nth(3).waitFor();
      await shot('phone-page');
      await frame.getByRole('button', { name: 'Totals' }).tap();
      await frame.getByText('All beds together: 58 kilograms.').waitFor();
      await frame.getByRole('button', { name: 'Beds' }).tap();
      await frame.getByRole('link', { name: 'Notes' }).tap();
      // The link moved inside the file and did not replace it.
      while ((await frame.locator('html').evaluate((node) => node.scrollTop)) < 500)
        await Bun.sleep(50);
      expect(await frame.locator('rect').count()).toBe(4);
      for (const name of ['Mute microphone', 'End call'])
        expect(await reachable(page.getByRole('button', { name }))).toBe(true);
      await page.getByRole('button', { name: 'Mute microphone' }).tap();
      await page.getByRole('button', { name: 'Unmute microphone' }).waitFor();

      // Turned and narrow, the page goes on where it was: it is not loaded again.
      await frame.getByRole('button', { name: 'Totals' }).tap();
      for (const size of [
        { width: 844, height: 390 },
        { width: 320, height: 640 },
      ]) {
        await page.setViewportSize(size);
        await frame.getByText('All beds together: 58 kilograms.').waitFor();
        const box = await page.locator('iframe').boundingBox();
        expect(box!.width).toBeLessThanOrEqual(size.width);
        expect(box!.height).toBeGreaterThan(50);
        for (const name of ['Unmute microphone', 'End call'])
          expect(await page.getByRole('button', { name }).isVisible()).toBe(true);
      }

      // Asked for on a phone lying on its side, the page stays when it is turned upright.
      await page.setViewportSize({ width: 844, height: 390 });
      await panel.getByRole('button', { name: 'Show text' }).click();
      await panel.getByRole('button', { name: 'Show page' }).click();
      await frame.getByRole('button', { name: 'Totals' }).tap();
      await page.setViewportSize({ width: 390, height: 844 });
      await frame.getByText('All beds together: 58 kilograms.').waitFor();

      // On a desktop the text and its page stand beside the conversation.
      await page.setViewportSize({ width: 1440, height: 900 });
      await panel.getByRole('button', { name: 'Show text' }).click();
      await panel.getByRole('button', { name: 'Show page' }).click();
      await frame.locator('rect').nth(3).waitFor();
      await shot('desktop-page');
      expect(await page.getByRole('button', { name: 'End call' }).isVisible()).toBe(true);
      expect(gpt.requests.some(({ type }) => type === 'session.close')).toBe(false);
      await panel.getByRole('button', { name: 'Close file' }).click();
      await panel.waitFor({ state: 'detached' });
      expect(await page.locator('iframe').count()).toBe(0);
      expect(failures).toEqual([]);
    } finally {
      await stop();
    }
  }, 90_000);
}
