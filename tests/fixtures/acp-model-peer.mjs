import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

/** An agent with the model lists of a real one, and the quirks that its trial run showed. */
const [log, agent = 'pi', quirk = ''] = process.argv.slice(2);
const lists = JSON.parse(readFileSync(new URL('./acp-model-options.json', import.meta.url), 'utf8'));
const list = lists[agent];
const send = (payload) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
const sessionId = `session-${process.pid}`;
const update = (payload) => send({ method: 'session/update', params: { sessionId, update: payload } });

const levels = ['off', 'low', 'medium', 'high'].map((value) => ({ value, name: `Thinking: ${value}` }));
const current = list?.models[0]?.value;
let models = list?.firstModels ?? list?.models;
const values = { model: list?.firstModels?.[0].value ?? current, effort: 'medium' };
const options = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: values.model, options: models },
  { id: 'thinking_effort', name: 'Effort', type: 'select', currentValue: values.effort, options: levels },
];
const settings = () => (quirk === 'none' ? {} : { configOptions: options() });

function set({ configId, value }) {
  const id = configId === 'model' ? 'model' : 'effort';
  // Pi turns a level its model lacks into "off" and reports no error.
  values[id] = quirk === 'off' && id === 'effort' ? 'off' : value;
  if (quirk === 'ignores') values[id] = current;
  // A later setting puts the model back, as a change of provider does.
  if (quirk === 'resets' && id === 'effort') values.model = current;
  if (list?.firstModels) models = list.models;
}

function turn(reply) {
  if (quirk === 'switches') {
    values.effort = 'high';
    update({ sessionUpdate: 'config_option_update', configOptions: options() });
  }
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } });
  reply({ stopReason: 'end_turn' });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  appendFileSync(log, JSON.stringify({ method, params }) + '\n');
  const reply = (result) => send({ id, result });
  if (method === 'initialize') {
    appendFileSync(log, JSON.stringify({ method: 'process', params: { pid: process.pid } }) + '\n');
    const agentCapabilities = { loadSession: true, sessionCapabilities: { delete: {} } };
    reply({ protocolVersion: 1, agentCapabilities });
  } else if (method === 'session/delete') reply({});
  else if (method === 'session/new' && quirk === 'unset') {
    // Goose 1.64.0 without a provider in its configuration or environment.
    const data = 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER';
    send({ id, error: { code: -32603, message: 'Internal error', data } });
  } else if (method === 'session/new') {
    // Some agents take their time, long enough for a user to leave again.
    if (quirk === 'slow') await new Promise((resume) => setTimeout(resume, 400));
    reply({ sessionId, ...settings() });
    // Some agents push their full list on their own.
    if (quirk === 'pushes')
      setTimeout(() => {
        models = list.models;
        update({ sessionUpdate: 'config_option_update', configOptions: options() });
      }, 50);
  } else if (method === 'session/load') reply(settings());
  else if (method === 'session/set_config_option') {
    // An agent that never answers, as one does that waits for a sign-in.
    if (quirk === 'stalls') continue;
    if (quirk === 'refuses') {
      send({ id, error: { code: -32000, message: 'Refused' } });
      continue;
    }
    set(params);
    reply({ configOptions: options() });
  } else if (method === 'session/prompt' && quirk !== 'hold') turn(reply);
}
