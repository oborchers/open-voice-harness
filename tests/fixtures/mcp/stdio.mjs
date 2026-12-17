import { writeFileSync } from 'node:fs';
const [label, marker, mode] = process.argv.slice(2);
if (marker) writeFileSync(marker, 'started');
process.stderr.write('fixture stderr must never reach the harness log\n');
let buffer = '';
process.stdin.on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    if (!line) continue;
    const request = JSON.parse(line);
    if (mode === 'hang') continue;
    if (request.id === undefined) continue;
    let result;
    if (request.method === 'initialize') result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: mode === 'close' ? { listChanged: true } : {} }, serverInfo: { name: label, version: '1' } };
    else if (request.method === 'tools/list') result = { tools: [{ name: 'echo', description: 'Untrusted fixture description', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } }] };
    else if (request.method === 'tools/call' && request.params.arguments.text === 'rpc-error') {
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,error:{code:-32602,message:'Fixture arguments rejected'}})+'\n'); continue;
    }
    else if (request.method === 'tools/call') result = { content: [{ type: 'text', text: JSON.stringify({ label, text: request.params.arguments.text, cwd: process.cwd(), unrelated: process.env.OVH_UNRELATED_SECRET ?? null, explicit: process.env.OVH_MCP_FIXTURE_SECRET ?? null }) }] };
    else { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Unknown method' } }) + '\n'); continue; }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
    if (mode === 'close' && request.method === 'tools/call') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }) + '\n');
      setTimeout(() => process.exit(0), 25);
    }
  }
});
