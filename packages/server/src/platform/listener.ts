export function listen(
  hostname: string,
  port: number,
  fetch: (request: Request) => Promise<Response>,
) {
  return Bun.serve({ hostname, port, fetch, idleTimeout: 0 });
}
