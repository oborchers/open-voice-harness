/**
 * A checksum of exactly what a recorded live result depends on. A result holds only for the
 * checksum it was made with. The documentation is not part of it, and of the web app only what
 * holds the media connection, for the flows that check it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const checksumFiles = {
  tools: [
    'packages/tools/src/**/*.ts',
    'packages/server/src/bootstrap/*tool*.ts',
    'packages/server/src/bootstrap/instruction-reader.ts',
  ],
  instructions: [
    'packages/core/src/envelope.ts',
    'packages/core/src/settings/config.ts',
    'packages/server/src/bootstrap/live-instructions.ts',
    'packages/server/src/bootstrap/voice.ts',
  ],
  adapters: ['packages/live/src/**/*.{ts,js}', 'packages/server/src/platform/provider.ts'],
  /** What passes speech, typed text and results between a call and the model. */
  call: [
    'packages/server/src/bootstrap/call/*.ts',
    'packages/server/src/bootstrap/conversation-runtime.ts',
    'packages/server/src/bootstrap/replaceable-live.ts',
    'packages/server/src/ingress/attention-playback.ts',
    'packages/server/src/ingress/audio.ts',
    'packages/server/src/ingress/call/*.ts',
    'packages/server/src/ingress/hang-up.ts',
    'packages/server/src/ingress/local-time.ts',
    'packages/server/src/ingress/relay-output.ts',
    'packages/server/src/ingress/rtc-relay.ts',
    'packages/server/src/ingress/summary-context.ts',
    'packages/server/src/ingress/typed-*.ts',
    'packages/server/src/ingress/unheard-answer.ts',
    'packages/server/src/ingress/voice-*.ts',
  ],
  flows: [
    'tests/live/tool-choice/**/*.ts',
    'tests/live/tool-choice-probe.ts',
    'tests/live/browser-voice.ts',
    'tests/live/pcm-wave.ts',
  ],
  /**
   * How the page and the server set up, play and recover the media connection. Only the flows with
   * `connection` go stale with it.
   */
  connection: [
    'apps/web/platform/rtc*.ts',
    'apps/web/platform/device*.ts',
    'apps/web/platform/network.ts',
    'apps/web/platform/audio-output.ts',
    'apps/web/platform/voice-*.ts',
    'apps/web/platform/call.ts',
    'apps/web/platform/call-keys.ts',
    'apps/web/platform/call-resume.ts',
    'apps/web/platform/microphones.ts',
    'apps/web/platform/audio-recovery.ts',
    'apps/web/platform/ducking-devices.ts',
    // The call waits for the ready sound, and the worklet and the detector load from these paths.
    'apps/web/platform/assets.ts',
    'apps/web/platform/audio-clock.ts',
    'apps/web/platform/earcons.ts',
    // Voice detection and the microphone's way to it, which gate the microphone and the output.
    'apps/web/platform/model.ts',
    'apps/web/worklet.ts',
    'apps/web/audio/*.ts',
    'apps/web/client/*.ts',
    'packages/server/src/ingress/audio-channel.ts',
    'packages/server/src/ingress/away-deadline.ts',
    'packages/server/src/ingress/call-guard.ts',
    'packages/server/src/ingress/lease.ts',
    'packages/server/src/ingress/provider-recovery.ts',
  ],
};
export type ChecksumPart = keyof typeof checksumFiles;
export type Checksum = Record<ChecksumPart, string>;

/** Prints the probe's tables and decides nothing. */
const display = 'tests/live/tool-choice/report.ts';
/** The sections of the runtime schema that declare tools of the voice and text models. */
const toolSections = ['x-agent-tools', 'x-builtins', 'x-mcp', 'x-typed-tools'];

type Json = Record<string, unknown>;

/** The tool sections and every definition that they refer to, so HTTP routes do not count. */
function declaredTools(schema: Json): string {
  const defs = (schema['$defs'] ?? {}) as Json;
  const used = new Map<string, unknown>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      // A tool names its input, a schema refers to a definition.
      const name =
        (key === '$ref' || key === 'input' || key === 'output') && typeof child === 'string'
          ? child.replace('#/$defs/', '')
          : undefined;
      if (name && name in defs && !used.has(name)) {
        used.set(name, defs[name]);
        visit(defs[name]);
      } else visit(child);
    }
  };
  const sections = toolSections.map((section) => {
    if (!schema[section]) throw new Error(`schemas/runtime.json has no ${section}`);
    visit(schema[section]);
    return [section, schema[section]];
  });
  return JSON.stringify([sections, [...used].sort(([a], [b]) => a.localeCompare(b, 'en'))]);
}

function files(root: string, pattern: string): string[] {
  const found = [...new Bun.Glob(pattern).scanSync({ cwd: root })]
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => path !== display);
  // A moved file must not silently leave the checksum.
  if (!found.length) throw new Error(`No file matches ${pattern}`);
  return found;
}

export function checksum(root = '.'): Checksum {
  const read = (path: string) => readFileSync(join(root, path), 'utf8');
  const digest = (patterns: string[], extra = '') => {
    const hash = createHash('sha256').update(extra);
    const paths = new Set(patterns.flatMap((pattern) => files(root, pattern)));
    for (const path of [...paths].sort()) hash.update(`\0${path}\0${read(path)}`);
    return hash.digest('hex').slice(0, 16);
  };
  return {
    tools: digest(
      checksumFiles.tools,
      declaredTools(JSON.parse(read('schemas/runtime.json')) as Json),
    ),
    instructions: digest(checksumFiles.instructions),
    adapters: digest(checksumFiles.adapters),
    call: digest(checksumFiles.call),
    flows: digest(checksumFiles.flows),
    connection: digest(checksumFiles.connection),
  };
}

export function changedParts(recorded: Partial<Checksum>, current: Checksum): ChecksumPart[] {
  return (Object.keys(current) as ChecksumPart[]).filter(
    (part) => recorded[part] !== current[part],
  );
}
