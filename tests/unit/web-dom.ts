/** Register before UI imports in every suite: React and Radix cache DOM feature detection. */
import { GlobalRegistrator } from '@happy-dom/global-registrator';

const { fetch, WebSocket } = globalThis;
export function registerDom(): void {
  if (GlobalRegistrator.isRegistered) return;
  GlobalRegistrator.register({ url: 'http://localhost/' });
  // The unit network guard stays in force inside the DOM.
  Object.assign(globalThis, { fetch, WebSocket, IS_REACT_ACT_ENVIRONMENT: true });
}
export async function unregisterDom(): Promise<void> {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
}
registerDom();
