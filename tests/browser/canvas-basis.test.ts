/** What a question rests on, on its card: a PDF, a picture, a page, another file and a sheet. */
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import type { FileUploadTicket } from '@ovh/core/contracts';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];

/** A small invented offer as a PDF with a correct table of its objects. */
function offer(): Uint8Array {
  const lines = ['Offer 12: floor tiles', 'Grey, 24 square metres', 'Delivery within one week'];
  const text = lines.map((line, at) => `BT /F1 16 Tf 36 ${230 - at * 28} Td (${line}) Tj ET`);
  const stream = text.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 280] /Contents 4 0 R ' +
      '/Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, at) => {
    const offset = pdf.length;
    pdf += `${at + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${table}trailer\n<< /Size 6 /Root 1 0 R >>\n`;
  return Buffer.from(`${pdf}startxref\n${xref}\n%%EOF\n`);
}

const page = `<!doctype html><meta charset="utf-8"><style>
body{font:16px system-ui;margin:24px}td,th{padding:6px 16px;border-bottom:1px solid #ccc;text-align:left}
</style><h1>Two offers</h1><table><tr><th>Tile</th><th>Price</th><th>Delivery</th></tr>
<tr><td>Grey</td><td>620</td><td>1 week</td></tr><tr><td>White</td><td>710</td><td>3 weeks</td></tr></table>`;

const chart = `<body style="margin:0;font:20px system-ui;background:#f4f1ea;padding:24px">
<p style="margin:0 0 16px">Price per square metre</p>
<div style="width:520px;height:48px;background:#6b7280;color:#fff;padding:12px">Grey 26</div>
<div style="width:600px;height:48px;background:#d1d5db;margin-top:12px;padding:12px">White 30</div></body>`;

async function picture(browser: Browser): Promise<Uint8Array> {
  const drawn = await browser.newPage({ viewport: { width: 680, height: 240 } });
  await drawn.setContent(chart);
  const bytes = await drawn.screenshot();
  await drawn.close();
  return bytes;
}

async function call<T>(url: string, path: string, body: object, method = 'POST'): Promise<T> {
  const response = await fetch(new URL(path, url), {
    method,
    headers: { 'content-type': 'application/json', origin: new URL(url).origin },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

/** The sender uploads for the folder, without a conversation and without a browser. */
async function upload(url: string, name: string, type: string, bytes: Uint8Array) {
  const declared = {
    basis: true,
    name,
    media_type: type,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  const response = await fetch(new URL('/v1/files', url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(declared),
  });
  const ticket = (await response.json()) as Required<FileUploadTicket>;
  await fetch(ticket.upload_url, { method: 'POST', body: Buffer.from(bytes) });
  return ticket.file_id;
}

async function ask(url: string, browser: Browser) {
  const pdf = await upload(url, 'offer.pdf', 'application/pdf', offer());
  const png = await upload(url, 'prices.png', 'image/png', await picture(browser));
  const html = await upload(url, 'comparison.html', 'text/html', Buffer.from(page));
  const csv = await upload(url, 'rooms.csv', 'text/csv', Buffer.from('room,area\nhall,24\n'));
  const sheet = await call<{ document: { id: string } }>(url, '/v1/documents', {
    basis: true,
    title: 'What happens after a yes',
    text: 'The tiler gets the order and comes on the next free day.',
    refs: [csv],
  });
  const questions = [
    ['Do we take the offer for the tiles?', [pdf]],
    ['Which tile is the better buy?', [png]],
    ['Which of the two offers do we take?', [html]],
    ['Do we order for the hall as well?', [sheet.document.id]],
  ] as const;
  for (const [at, [question, refs]] of questions.entries()) {
    await call(url, '/v1/decisions', {
      key: `tiles-${at}`,
      question,
      refs,
      sender: 'kitchen-agent',
      topic: 'Kitchen renovation',
      options: [
        { id: 'A', label: 'Yes' },
        { id: 'B', label: 'No' },
      ],
    });
    await Bun.sleep(2);
  }
}

const region = (view: Page, name: string) => view.getByRole('region', { name, exact: true });

/** Each question with what has to be on its card before it counts as shown. */
const cards: [string, (view: Page) => Promise<unknown>][] = [
  ['pdf', (view) => region(view, 'offer.pdf').locator('canvas').first().waitFor()],
  [
    'picture',
    (view) =>
      view.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>('img[alt="prices.png"]');
        return !!image?.complete && image.naturalWidth > 0;
      }),
  ],
  [
    'html',
    (view) =>
      view.frameLocator('iframe[title="comparison.html"]').getByText('Two offers').waitFor(),
  ],
  ['sheet', (view) => region(view, 'rooms.csv').getByRole('link').waitFor()],
];

async function walk(browser: Browser, url: string, width: number, height: number) {
  const view = await browser.newPage({
    baseURL: url,
    viewport: { width, height },
    hasTouch: width < 700,
  });
  view.setDefaultTimeout(7500);
  await view.goto('/');
  await view.waitForURL('**/canvas');
  for (const [at, [name, shown]] of cards.entries()) {
    const started = performance.now();
    if (at) await view.getByRole('button', { name: 'Next' }).click();
    await shown(view);
    const milliseconds = Math.round(performance.now() - started);
    if (screenshots) {
      console.log(`card ${name} at ${width}: ${milliseconds} ms`);
      await view.screenshot({ path: join(screenshots, `${name}-${width}.png`) });
    }
  }
  expect(await region(view, 'What happens after a yes').count()).toBe(1);
  expect(await view.getByRole('button', { name: '4 left' }).count()).toBe(1);
  await view.close();
}

test('a card shows what its question rests on, on every size of screen', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-basis-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const runtime = startTestRuntime({ home, cwd, port: 0 });
  const browser = await chromium.launch();
  try {
    await call(runtime.url, '/v1/settings/canvas', { enabled: true }, 'PUT');
    await ask(runtime.url, browser);
    await walk(browser, runtime.url, 390, 844);
    await walk(browser, runtime.url, 1440, 900);
    await walk(browser, runtime.url, 2560, 1440);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);
