/** The first page of a PDF as a picture. */
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, expect, test } from 'bun:test';
import { pdfPicture } from '../../apps/web/ui/canvas/pdf-picture';

afterAll(unregisterDom);
registerDom();

test('the first page is drawn once, and the document is freed', async () => {
  const done: string[] = [];
  const page = {
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render: () => ({ promise: Promise.resolve() }),
  };
  const open = () =>
    Promise.resolve({
      promise: Promise.resolve({ getPage: (n: number) => (done.push(`page ${n}`), page) }),
      destroy: () => (done.push('destroyed'), Promise.resolve()),
    });
  const held = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'toDataURL')!;
  let size = '';
  HTMLCanvasElement.prototype.toDataURL = function () {
    size = `${this.width}x${this.height}`;
    return 'data:image/png;base64,';
  };
  try {
    const picture = await pdfPicture(() => Promise.resolve(new Blob(['%PDF'])), open as never);
    expect(picture).toStartWith('data:image/png');
    expect(size).toBe('900x1200');
    expect(done).toEqual(['page 1', 'destroyed']);
  } finally {
    Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', held);
  }
});
