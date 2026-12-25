// A stand-in for pdf.js: the browser loads the real one as a shipped asset.
const control = () => globalThis.fakePdf;

export const GlobalWorkerOptions = {};

export function getDocument() {
  control().opened += 1;
  return {
    get promise() {
      if (control().fail) return Promise.reject(new Error('Broken file'));
      return Promise.resolve({
        numPages: control().pages,
        getPage: () =>
          Promise.resolve({
            getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
            render: () => ({ promise: Promise.resolve(), cancel() {} }),
            cleanup() {},
          }),
      });
    },
    destroy() {
      control().destroyed += 1;
      return Promise.resolve();
    },
  };
}
