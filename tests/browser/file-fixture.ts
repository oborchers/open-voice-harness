import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from 'playwright';
import type { FileUploadTicket, JsonValue } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { provider } from '../integration/live-tool-helper';

/** A runtime with a scripted voice provider and another agent that sends files. */
export function fileFixture(home: string) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "File sheet fixture"
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
transport = "webrtc"
responsesModel = "gpt-6-luna"
[profile.summary]
adapter = "none"
`,
  );
  const gpt = provider();
  const runtime = startTestRuntime({ home, cwd: home, port: 0 }, { liveSockets: gpt.factory });
  const token = createToken({ home, cwd: home }, 'garden-agent');
  const tool = async (name: string, args: JsonValue) => {
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
    const response = await fetch(new URL('mcp', runtime.url), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(call),
    });
    const body = (await response.json()) as { result: { structuredContent: unknown } };
    return body.result.structuredContent;
  };
  /** Another agent puts a file into the conversation and shows it as an artifact. */
  const send = async (title: string, name: string, type: string, bytes: Uint8Array) => {
    const session = runtime.messages.ports.sessionId;
    const conversation = runtime.store.session(session).conversationId;
    const made = (await tool('file_upload', {
      conversation_id: conversation,
      name,
      media_type: type,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })) as Required<FileUploadTicket>;
    await fetch(made.upload_url, { method: 'POST', body: Buffer.from(bytes) });
    await tool('artifact_create', {
      conversation_id: conversation,
      title,
      file_id: made.file_id,
    });
  };
  return { runtime, gpt, send };
}

/** Whether a tap in the middle of the control reaches it. */
export async function reachable(control: Locator) {
  const box = await control.boundingBox();
  if (!box) return false;
  return control.evaluate(
    (node, [x, y]) => {
      const hit = document.elementFromPoint(x!, y!);
      return !!hit && node.contains(hit) && !node.closest('[inert]');
    },
    [box.x + box.width / 2, box.y + box.height / 2],
  );
}
