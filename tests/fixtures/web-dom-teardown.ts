import { registerDom, unregisterDom } from '../unit/web-dom';

// Reproduce a non-React suite's lifecycle before the composer module loads.
// A preload enforces this order independently of Bun's test-file discovery.
registerDom();
await unregisterDom();
