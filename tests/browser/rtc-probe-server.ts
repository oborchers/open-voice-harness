/** Manual, unpaid native RTC browser probe. Open the printed loopback URL and press Run. */
const bundle = await Bun.build({
  entrypoints: [import.meta.dir + '/rtc-probe.ts'],
  target: 'browser',
});
if (!bundle.success) throw new Error('RTC browser probe build failed');
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    if (new URL(request.url).pathname === '/probe.js') return new Response(bundle.outputs[0]);
    return new Response(
      '<!doctype html><meta charset="utf-8"><title>RTC media probe</title>' +
        '<button>Run local RTC probe</button><pre>Ready</pre><script type="module" src="/probe.js"></script>',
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
