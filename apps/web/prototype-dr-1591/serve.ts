/** Serves the clickable DR-1591 variants. Usage: bun apps/web/prototype-dr-1591/serve.ts [port] (HOST=0.0.0.0 for a phone in the same network) */
import page from './index.html';

const server = Bun.serve({
  hostname: process.env['HOST'] ?? '127.0.0.1',
  port: Number(process.argv[2] ?? 7990),
  routes: { '/*': page },
  development: false,
});
console.log(`DR-1591 prototypes: ${server.url}`);
