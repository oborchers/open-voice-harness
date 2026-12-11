/** Free loopback probe. Real browser media, with synthetic microphones and device events. */
const result = await Bun.build({
  entrypoints: [import.meta.dir + '/device-change-probe.ts'],
  target: 'browser',
});
if (!result.success) throw new Error('Device change probe build failed');
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/probe.js') return new Response(result.outputs[0]);
    if (path === '/worklet.js') return new Response(Bun.file('dist/web/worklet.js'));
    return new Response(
      '<!doctype html><meta charset="utf-8"><title>Device change probe</title>' +
        '<button>Run</button><pre>Ready</pre><script type="module" src="/probe.js"></script>',
      { headers: { 'Content-Type': 'text/html' } },
    );
  },
});
console.log(`http://127.0.0.1:${server.port}`);
const close = () => {
  void server.stop(true);
  process.exit(0);
};
process.once('SIGINT', close);
process.once('SIGTERM', close);
