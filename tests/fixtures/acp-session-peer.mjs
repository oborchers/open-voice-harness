import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';

const [log, variant = 'full'] = process.argv.slice(2);
let sessionId = `session-${process.pid}`;
let pendingModeUpdate = false;
const send = (payload) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
const update = (payload) => send({ method: 'session/update', params: { sessionId, update: payload } });
const block = (content, sessionUpdate = 'agent_message_chunk') => update({ sessionUpdate, content });

const select = (id, category, currentValue, values) => ({
  id, name: id, category, type: 'select', currentValue,
  options: values.map((value) => ({ value, name: value })),
});
let configs = [
  select('engine', 'model', 'light', ['light', 'full']),
  select('interaction', 'mode', 'ask', ['ask', 'plan']),
  { id: 'effort', name: 'effort', type: 'select', currentValue: 'low', options: [
    { group: 'effort', name: 'effort', options: [{ value: 'low', name: 'Low' }] },
  ] },
  { id: 'extra', name: 'extra', type: 'boolean', currentValue: true },
];
const settings = () => variant === 'dedicated' ? {
  modes: { currentModeId: 'ask', availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'plan', name: 'Plan' }] },
  models: { currentModelId: 'light', availableModels: [{ modelId: 'light', name: 'Light' }, { modelId: 'full', name: 'Full' }] },
} : { configOptions: configs };

const onePixel =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** The image shapes of the Claude and Codex adapters, plus data that is no image. */
function images(reply) {
  const header = Buffer.from('89504e470d0a1a0a', 'hex');
  const image = (seed, bytes = 64) =>
    Buffer.concat([header, Buffer.alloc(bytes, seed)]).toString('base64');
  const content = (data) => ({ type: 'content', content: { type: 'image', data, mimeType: 'image/png' } });
  // Claude Code: a tool result image arrives as tool call content. Larger than 4 MiB.
  update({ sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read shot.png', kind: 'read', status: 'pending' });
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'read', status: 'completed', content: [content(image(1, 5_000_000))] });
  // Codex: an MCP tool result arrives only as raw output. The update repeats once.
  const raw = {
    sessionUpdate: 'tool_call_update', toolCallId: 'mcp', status: 'completed',
    rawOutput: { result: { content: [{ type: 'image', data: image(2), mimeType: 'image/png' }] }, error: null },
  };
  update(raw);
  update(raw);
  // Codex image generation: content and a bare copy in the raw output.
  update({
    sessionUpdate: 'tool_call_update', toolCallId: 'generated', status: 'completed',
    content: [content(image(3))], rawOutput: { status: 'completed', result: image(3) },
  });
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'generated', rawOutput: { result: image(3) } });
  block({ type: 'image', data: image(4), mimeType: 'image/png' });
  block({ type: 'image', data: Buffer.from('<svg/>').toString('base64'), mimeType: 'image/svg+xml' });
  block({ type: 'text', text: 'Screenshots done' });
  reply({ stopReason: 'end_turn' });
}

function turn(prompt, reply) {
  if (variant === 'images') return images(reply);
  block({ type: 'text', text: variant === 'files' ? 'Plain path: /agent/not-returned.pdf' : 'Neue Antwort 🔊' });
  if (prompt[0].text === 'lose') {
    process.stdout.write('', () => process.exit(1));
    return;
  }
  block({ type: 'image', data: onePixel, mimeType: 'image/png' });
  block({ type: 'audio', data: 'YXVkaW8=', mimeType: 'audio/wav' });
  block({ type: 'resource_link', uri: 'file:///agent/docs', name: 'Docs' });
  const document = (variant === 'files' ? prompt[0].text : '') + 'ö🔊'.repeat(6500);
  block({ type: 'resource', resource: { uri: 'file:///agent/text', mimeType: 'text/plain', text: document } });
  block({ type: 'resource', resource: { uri: 'file:///agent/blob', mimeType: 'application/octet-stream', blob: 'YmxvYg==' } });
  block({ type: 'text', text: 'Internal deliberation' }, 'agent_thought_chunk');
  if (variant === 'files') block({
    type: 'resource', resource: { uri: 'file:///agent/thought', text: 'Internal resource' },
  }, 'agent_thought_chunk');
  update({ sessionUpdate: 'plan', entries: Array.from({ length: 40 }, (_, i) => ({
    content: `Plan ${i} ${'ü'.repeat(250)}`, priority: 'medium', status: 'pending',
  })) });
  update({ sessionUpdate: 'tool_call', toolCallId: 'one', title: 'Read details', kind: 'read', status: 'pending' });
  update({
    sessionUpdate: 'tool_call_update', toolCallId: 'one', status: 'completed',
    content: [
      { type: 'content', content: { type: 'text', text: 'Tool result' } },
      { type: 'diff', path: '/agent/example', oldText: 'old', newText: 'new' },
      { type: 'terminal', terminalId: 'terminal-a' },
      { type: 'session', sessionId: 'child-a' },
    ],
    locations: [{ path: '/agent/example', line: 42 }],
    rawInput: { path: '/agent/example' }, rawOutput: ['all', 'details'],
  });
  reply({ stopReason: 'end_turn' });
}

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  const { id, method, params } = request;
  appendFileSync(log, JSON.stringify({ method, params }) + '\n');
  const reply = (result) => send({ id, result });
  if (method === 'initialize') {
    const agentCapabilities = variant === 'resume-only' ? { sessionCapabilities: { resume: {} } }
      : { loadSession: variant !== 'unsupported' };
    reply({ protocolVersion: 1, agentCapabilities });
  } else if (method === 'session/new') reply({ sessionId, ...settings() });
  else if (method === 'session/load' || method === 'session/resume') {
    if (variant === 'expired' || variant === 'load-error') {
      send({ id, error: { code: variant === 'expired' ? -32002 : -32602, message: 'Cannot load session' } });
      continue;
    }
    sessionId = params.sessionId;
    if (method === 'session/load') {
      block({ type: 'text', text: 'Prior user prompt' }, 'user_message_chunk');
      block({ type: 'text', text: 'Prior answer' });
      if (variant === 'files') block({
        type: 'resource', resource: { uri: 'file:///agent/replayed', text: 'Prior resource' },
      });
    }
    reply(settings());
    pendingModeUpdate = true;
  } else if (method === 'session/set_config_option') {
    if (variant === 'setter-error') {
      send({ id, error: { code: -32602, message: 'Cannot set option' } });
      continue;
    }
    configs = configs.map((option) => option.id === params.configId
      ? { ...option, currentValue: params.value }
      : option);
    if (params.configId === 'engine') configs[2].options[0].options.push({ value: 'high', name: 'High' });
    reply({ configOptions: configs });
    update({ sessionUpdate: 'config_option_update', configOptions: configs });
  } else if (method === 'session/set_model' || method === 'session/set_mode') reply({});
  else if (method === 'session/prompt') {
    // Deliver the notification queued at load or resume after the next prompt arrives.
    if (pendingModeUpdate) {
      pendingModeUpdate = false;
      update({ sessionUpdate: 'current_mode_update', currentModeId: 'ask' });
    }
    turn(params.prompt, reply);
  }
}
