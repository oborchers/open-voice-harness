import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { httpApi } from '../platform/api';
import { browserEnv } from '../platform/browser';
import { createCall } from '../platform/call';
import { connectEvents } from '../platform/events';
import { App } from './app';
import type { Ports } from './hooks';

export function browserPorts(): Ports {
  return { api: httpApi(), env: browserEnv(), createCall, subscribe: connectEvents };
}
export function mountApp(page: Document, ports: Ports = browserPorts()): Root {
  const root = createRoot(page.querySelector('#root')!);
  root.render(<App ports={ports} />);
  return root;
}
