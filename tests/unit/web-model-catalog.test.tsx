import { registerDom, unregisterDom } from './web-dom';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { LiveSettings } from '@ovh/core/contracts';
import { fakes } from './web-fakes';
import { useModelCatalog } from '../../apps/web/ui/model-catalog';

const { act, StrictMode, useEffect } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
async function change(work: () => void) {
  await act(async () => {
    work();
    await Promise.resolve();
  });
}
beforeAll(registerDom);
afterAll(unregisterDom);
let unmount = () => {};
afterEach(async () => {
  await change(() => unmount());
  document.body.innerHTML = '';
});

async function fixture(strict = false) {
  const { ports } = fakes();
  const baseline = await ports.api.liveSettings(false);
  const responses: ((settings: LiveSettings) => void)[] = [];
  const argumentsRead: (boolean | undefined)[][] = [];
  ports.api.liveSettings = (catalog, refresh) => {
    argumentsRead.push([catalog, refresh]);
    return new Promise((resolve) => responses.push(resolve));
  };
  const received: LiveSettings[] = [];
  const replace = (value: LiveSettings) => received.push(value);
  let latest: ReturnType<typeof useModelCatalog> | undefined;
  function Probe({ context, revision }: { context: string; revision: number }) {
    latest = useModelCatalog(ports.api, replace, context);
    useEffect(() => {
      void latest!.loadCatalog();
    }, [context]);
    return (
      <span>
        {revision}:{latest.catalog}
      </span>
    );
  }
  document.body.innerHTML = '<div id="root"></div>';
  let root: ReturnType<typeof mountApp> | undefined;
  unmount = () => root?.unmount();
  const render = (context: string, revision = 0) =>
    change(() => {
      const probe = <Probe context={context} revision={revision} />;
      root ??= mountApp(document, ports);
      root.render(strict ? <StrictMode>{probe}</StrictMode> : probe);
    });
  await render('first');
  return { baseline, responses, received, argumentsRead, render, current: () => latest! };
}

test('opening requests one catalog, deduplicates reads and explicitly refreshes after failure', async () => {
  const f = await fixture();
  await change(() => {
    void f.current().loadCatalog();
  });
  await f.render('first', 1);
  expect(f.responses).toHaveLength(1);
  await change(() =>
    f.responses[0]!({
      ...f.baseline,
      adapters: f.baseline.adapters.map((adapter) => ({ ...adapter, catalog: 'unavailable' })),
    }),
  );
  expect(f.current().catalog).toBe('partial');
  await change(() => {
    void f.current().refreshCatalog();
  });
  expect(f.argumentsRead).toEqual([
    [true, false],
    [true, true],
  ]);
  await change(() => f.responses[1]!(f.baseline));
  expect(f.current().catalog).toBeUndefined();
});

test('a late catalog cannot replace another user context or a saved setting', async () => {
  const f = await fixture();
  await f.render('second');
  await change(() => f.responses[0]!(f.baseline));
  expect(f.received).toHaveLength(0);
  await change(() => f.responses[1]!(f.baseline));
  expect(f.received).toHaveLength(1);
  await change(() => {
    void f.current().loadCatalog();
  });
  await change(() => f.current().invalidateCatalog());
  await change(() => f.responses[2]!(f.baseline));
  expect(f.received).toHaveLength(1);
});

test('StrictMode replay starts a fresh request and ignores the disposed request', async () => {
  const f = await fixture(true);
  expect(f.responses).toHaveLength(2);
  await change(() => f.responses[0]!(f.baseline));
  expect(f.received).toHaveLength(0);
  await change(() => f.responses[1]!(f.baseline));
  expect(f.received).toEqual([f.baseline]);
});
