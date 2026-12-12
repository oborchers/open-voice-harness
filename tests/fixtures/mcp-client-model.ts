/** Deterministic local model streams, used only by the optional real-CLI proof. */
export function clientModel(client: 'claude' | 'codex') {
  let step = 0;
  return () => {
    const name = step === 0 ? 'notify' : 'ask';
    const args = step === 0
      ? { text: `${client} proof`, priority: 'silent', idempotency_key: `${client}-notify` }
      : { question: `${client} question?`, idempotency_key: `${client}-ask`, wait_seconds: 0 };
    const events = client === 'codex' ? codexEvents(step, name, args) : claudeEvents(step, name, args);
    step++;
    return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
  };
}
function codexEvents(step: number, name: string, args: object) {
  const item = step < 2
    ? { type: 'function_call', id: `fc_${step}`, call_id: `call_${step}`, name, namespace: 'mcp__ovh', arguments: JSON.stringify(args) }
    : { type: 'message', id: 'msg_done', role: 'assistant', content: [{ type: 'output_text', text: 'Proof complete.' }] };
  return [
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: `resp_${step}`, object: 'response', status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
  ];
}
function claudeEvents(step: number, name: string, args: object) {
  const block = step < 2
    ? { type: 'tool_use', id: `tool_${step}`, name: `mcp__ovh__${name}`, input: {} }
    : { type: 'text', text: '' };
  return [
    { type: 'message_start', message: { id: `msg_${step}`, type: 'message', role: 'assistant', model: 'offline', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta: step < 2 ? { type: 'input_json_delta', partial_json: JSON.stringify(args) } : { type: 'text_delta', text: 'Proof complete.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: step < 2 ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
}
