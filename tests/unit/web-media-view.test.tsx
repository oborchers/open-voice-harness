import { registerDom, unregisterDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import type { BrowserEnv } from '../../apps/web/platform/browser';

registerDom();
const { act } = await import('react');
// The package of the web app holds the library; its types are installed at the root.
const library: string = '../../apps/web/node_modules/react-dom/client';
const { createRoot } = (await import(library)) as typeof import('react-dom/client');
const { MediaView } = await import('../../apps/web/ui/media-view');
afterAll(unregisterDom);

let unmount = () => {};
afterEach(async () => {
  await act(() => Promise.resolve(unmount()));
  document.body.innerHTML = '';
});

interface Given {
  mediaType?: string;
  inCall?: boolean;
  fail?: boolean;
}

async function render(given: Given = {}) {
  const made: Blob[] = [];
  const state = { released: 0, shown: 0, failures: given.fail ? 1 : 0, paused: 0 };
  const env = {
    preview: (file: Blob) => {
      made.push(file);
      return { url: `blob:media-${made.length}`, release: () => state.released++ };
    },
  } as unknown as BrowserEnv;
  const load = () =>
    state.failures-- > 0 ? Promise.reject(new Error('gone')) : Promise.resolve(new Blob(['tone']));
  const node = document.body.appendChild(document.createElement('div'));
  const root = createRoot(node);
  unmount = () => root.unmount();
  const show = async (inCall: boolean) => {
    await act(async () => {
      root.render(
        <MediaView
          env={env}
          load={load}
          name="memo.m4a"
          mediaType={given.mediaType ?? 'audio/mp4'}
          address="/memo"
          inCall={inCall}
          shown={() => state.shown++}
        />,
      );
      await Promise.resolve();
    });
  };
  await show(!!given.inCall);
  const player = () => node.querySelector<HTMLMediaElement>('audio, video');
  const watch = () => {
    player()!.pause = () => {
      state.paused++;
    };
  };
  const fire = (type: string) =>
    act(() => Promise.resolve(void player()!.dispatchEvent(new Event(type))));
  return { node, state, made, show, player, watch, fire };
}

test('audio gets the player of the browser, which never starts by itself', async () => {
  const view = await render();
  const player = view.player()!;
  expect(player.tagName).toBe('AUDIO');
  expect(player.getAttribute('src')).toBe('blob:media-1');
  expect(player.getAttribute('aria-label')).toBe('memo.m4a');
  expect(player.hasAttribute('controls')).toBe(true);
  expect(player.hasAttribute('autoplay')).toBe(false);
  expect(view.made[0]!.type).toBe('audio/mp4');
  expect(view.state.shown).toBe(0);
  await view.fire('loadedmetadata');
  expect(view.state.shown).toBe(1);
  await act(() => Promise.resolve(unmount()));
  expect(view.state.released).toBe(1);
});

test('video plays in the page', async () => {
  const view = await render({ mediaType: 'video/mp4' });
  expect(view.player()!.tagName).toBe('VIDEO');
  expect(view.player()!.hasAttribute('playsinline')).toBe(true);
});

test('a call locks the start, stops what plays and does not start it again', async () => {
  const view = await render();
  view.watch();
  await view.show(true);
  expect(view.state.paused).toBe(1);
  expect(view.player()!.closest('[inert]')).not.toBeNull();
  expect(view.node.textContent).toContain('You can play this after the call.');
  // A media key starts it past the locked controls.
  await view.fire('play');
  expect(view.state.paused).toBe(2);
  await view.show(false);
  expect(view.player()!.closest('[inert]')).toBeNull();
  expect(view.node.textContent).not.toContain('after the call');
  await view.fire('play');
  expect(view.state.paused).toBe(2);
});

test('a file that the browser cannot play says so and offers the download', async () => {
  const view = await render();
  await view.fire('error');
  expect(view.player()).toBeNull();
  expect(view.node.textContent).toContain('This browser can’t play the file.');
  expect(view.node.querySelector('a')!.getAttribute('download')).toBe('memo.m4a');
  expect(view.node.querySelector('a')!.getAttribute('href')).toBe('/memo');
});

test('a file that cannot be loaded is loaded again on request', async () => {
  const view = await render({ fail: true });
  expect(view.node.textContent).toContain('Couldn’t show the file.');
  await act(async () => {
    view.node.querySelector('button')!.click();
    await Promise.resolve();
  });
  expect(view.player()).not.toBeNull();
});
