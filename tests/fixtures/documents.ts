/** Small documents built in code, so no binary fixture has to be checked in. */

/** Objects are numbered from 1. The first one is the catalogue. */
function assemble(objects: string[], trailer = ''): Uint8Array {
  let body = '%PDF-1.7\n';
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const entries = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`);
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries.join('')}`;
  body += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R${trailer}>>\n`;
  body += `startxref\n${start}\n%%EOF`;
  return new TextEncoder().encode(body);
}

const stream = (content: string) => `<</Length ${content.length}>>\nstream\n${content}\nendstream`;
const helvetica = '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>';

/** One page for each content stream, all with the font F1. */
function pages(
  contents: string[],
  font: string,
  extra: string[] = [],
  trailer = '',
  box = '0 0 300 300',
) {
  const first = 4 + extra.length;
  const kids = contents.map((_, index) => `${first + index * 2} 0 R`).join(' ');
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Kids[${kids}]/Count ${contents.length}>>`,
    font,
    ...extra,
    ...contents.flatMap((content, index) => [
      `<</Type/Page/Parent 2 0 R/MediaBox[${box}]/Contents ${first + index * 2 + 1} 0 R` +
        '/Resources<</Font<</F1 3 0 R>>>>>>',
      stream(content),
    ]),
  ];
  return assemble(objects, trailer);
}

const line = (text: string) => `BT /F1 12 Tf 20 250 Td (${text}) Tj ET`;

export const textPdf = (...texts: string[]) => pages(texts.map(line), helvetica);

/** An invented report on A4 pages, each with a heading, lines of text and a bar chart. */
export function reportPdf(count: number): Uint8Array {
  const at = (x: number, y: number, size: number, text: string) =>
    `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET`;
  const page = (number: number) =>
    [
      at(56, 770, 22, `Community garden report, part ${number}`),
      ...Array.from({ length: 16 }, (_, row) =>
        at(56, 726 - row * 20, 12, `Bed ${row + 1}: beans, lettuce and two rows of carrots.`),
      ),
      ...[120, 180, 90, 220, 150].map((height, bar) => `q 0.2 0.5 0.4 rg ${90 + bar * 80} 90 44 ${height} re f Q`),
      at(270, 40, 10, `Page ${number} of ${count}`),
    ].join('\n');
  const contents = Array.from({ length: count }, (_, index) => page(index + 1));
  return pages(contents, helvetica, [], '', '0 0 595 842');
}

/** A page with a drawing and no text, as a scan has it. */
export const scannedPdf = () => pages(['q 100 0 0 100 50 50 cm 0 0 1 1 re f Q'], helvetica);

/** A password is required. The check of the empty one fails on the stored hashes. */
export function encryptedPdf(): Uint8Array {
  const hash = '41'.repeat(32);
  const lock = `<</Filter/Standard/V 1/R 2/P -4/O<${hash}>/U<${hash}>>>`;
  const id = '00'.repeat(16);
  return pages([line('secret')], helvetica, [lock], `/Encrypt 4 0 R/ID[<${id}><${id}>]`);
}

/** Japanese text in a font without its own Unicode table, readable only with a character map. */
export function japanesePdf(): Uint8Array {
  const system = '<</Registry(Adobe)/Ordering(Japan1)/Supplement 2>>';
  const font =
    '<</Type/Font/Subtype/Type0/BaseFont/HeiseiMin-W3/Encoding/UniJIS-UCS2-H' +
    '/DescendantFonts[4 0 R]>>';
  const descendant =
    `<</Type/Font/Subtype/CIDFontType0/BaseFont/HeiseiMin-W3/CIDSystemInfo${system}` +
    '/FontDescriptor 5 0 R>>';
  const descriptor =
    '<</Type/FontDescriptor/FontName/HeiseiMin-W3/Flags 6/FontBBox[0 -120 1000 880]' +
    '/ItalicAngle 0/Ascent 880/Descent -120/CapHeight 880/StemV 80>>';
  return pages(['BT /F1 12 Tf 20 250 Td <65e5672c> Tj ET'], font, [descendant, descriptor]);
}
