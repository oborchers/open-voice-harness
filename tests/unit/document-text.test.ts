import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { effectiveConfig } from '@ovh/core';
import { mediaTypeOf } from '../../apps/web/state/attachments';
import { parseId } from '@ovh/core/contracts';
import { AttachmentFiles } from '../../packages/server/src/platform/attachments';
import { parseDocument } from '../../packages/server/src/platform/document-parse';
import { extractDocumentText } from '../../packages/server/src/platform/document-text';
import { serveDocumentText } from '../../packages/server/src/platform/document-text-worker';
import { encryptedPdf, japanesePdf, scannedPdf, textPdf } from '../fixtures/documents';

const bytes = (text: string) => new TextEncoder().encode(text);
const pdf = (data: Uint8Array) => ({ bytes: data, mediaType: 'application/pdf' });
const html = (text: string) => ({ bytes: bytes(text), mediaType: 'text/html' });
const pdfjs = createRequire(resolve('packages/server/package.json'));
const cMaps = join(dirname(pdfjs.resolve('pdfjs-dist/package.json')), 'cmaps');
const parse = (job: { bytes: Uint8Array; mediaType: string }) => parseDocument({ ...job, cMaps });

test('PDF text carries page marks, also for a font that needs a character map', async () => {
  expect(await parse(pdf(textPdf('First page', 'Second page')))).toBe(
    '[Page 1]\nFirst page\n\n[Page 2]\nSecond page',
  );
  expect(await extractDocumentText(pdf(japanesePdf()))).toBe('[Page 1]\n日本');
});

test('a scan, an encrypted, a broken and another kind of file have no text', async () => {
  for (const job of [
    pdf(scannedPdf()),
    pdf(encryptedPdf()),
    pdf(bytes('%PDF-1.7 nothing more')),
    html('<script>draw()</script>'),
    { bytes: bytes('plain'), mediaType: 'text/plain' },
  ])
    expect(await parse(job)).toBe('');
  expect(await extractDocumentText(pdf(scannedPdf()))).toBeUndefined();
});

test('HTML becomes Markdown without scripts, styles and embedded data', async () => {
  const text = await parse(
    html(
      '<style>p { color: red }</style><h1>Report</h1><script>secret()</script>' +
        '<table><tr><th>Part</th></tr><tr><td>Motor</td></tr></table>' +
        '<img alt="Chart" src="data:image/png;base64,QUJD">' +
        '<a href="data:text/plain;base64,QUJD">Export</a>',
    ),
  );
  expect(text).toBe('# Report\n\n| Part  |\n| ----- |\n| Motor |\n\n![Chart]()[Export]()');
});

test('HTML is read in its declared character set', async () => {
  const page = Buffer.from('<meta charset="windows-1252"><p>Gr\xfc\xdfe</p>', 'latin1');
  expect(await parse({ bytes: page, mediaType: 'text/html' })).toBe('Grüße');
  expect(await parse(html('<meta charset="no-such-set"><p>Grüße</p>'))).toBe('Grüße');
});

test('a file that takes longer than the deadline has no text', async () => {
  const started = performance.now();
  expect(await extractDocumentText(pdf(textPdf('Too late')), 1)).toBeUndefined();
  expect(performance.now() - started).toBeLessThan(2000);
});

test('the worker answers each document with its text', async () => {
  const answers: string[] = [];
  const port = { onmessage: null, postMessage: (text: string) => answers.push(text) };
  serveDocumentText(port, false);
  const data = { ...html('<p>Hello</p>'), cMaps: '' };
  await (port.onmessage as unknown as (event: { data: typeof data }) => Promise<void>)({ data });
  expect(answers).toEqual(['Hello']);
});

test('the text is kept beside the upload, and a file without text is read only once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-document-'));
  const session = parseId('ses', `ses_${'1'.repeat(26)}`);
  const policy = effectiveConfig([], false).values.profile.attachments!;
  const files = new AttachmentFiles(root, policy);
  const upload = (name: string, mediaType: string, data: Uint8Array) =>
    files.upload(session, { name, mediaType, data: Buffer.from(data).toString('base64') }).id;
  try {
    expect(policy.mediaTypes).toContain('text/html');
    expect(mediaTypeOf('report.htm', '')).toBe('text/html');
    const report = upload('report.html', 'text/html', bytes('<h1>Total</h1>'));
    const scan = upload('scan.pdf', 'application/pdf', scannedPdf());
    const note = upload('note.txt', 'text/plain', bytes('note'));
    // A second request while the first still reads joins it.
    const first = files.extract(session, report);
    expect(files.extract(session, report)).toBe(first);
    await Promise.all([first, files.extract(session, scan), files.extract(session, note)]);
    expect(files.text(session, report)).toBe('# Total');
    // Agents still receive the original bytes.
    expect(Buffer.from(files.source(session, report).data, 'base64').toString()).toBe(
      '<h1>Total</h1>',
    );
    expect(files.text(session, scan)).toBeUndefined();
    const written = readdirSync(join(root, session));
    expect(written).toContain(`${scan}.txt`);
    expect(written).not.toContain(`${note}.txt`);
    writeFileSync(join(root, session, `${scan}.txt`), 'kept');
    await files.extract(session, scan);
    expect(files.text(session, scan)).toBe('kept');
    // The conversation may be deleted while its file is read.
    const late = upload('late.html', 'text/html', bytes('<p>late</p>'));
    const reading = files.extract(session, late);
    files.remove(session);
    await reading;
    expect(files.text(session, late)).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
