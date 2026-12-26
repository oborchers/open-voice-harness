import type { SetupError, SetupResult } from '@ovh/core/contracts';
import { terminalInput, secretInput } from '../platform/secret-input';
import { closeOnTermination } from '../platform/listener';
import { ServerRunning } from '../platform/server-lock';
import type { LaunchOptions } from './configuration';
import { launch } from './launch';
import { liveRegistry } from './live-registry';

async function chooseProvider(): Promise<string> {
  // The registry lists setup providers in recommendation order.
  const providers = liveRegistry().setupProviders;
  const choices = providers.map(({ descriptor }, i) => `${i + 1}. ${descriptor.label}`).join('\n');
  const prompt = 'Choose the service for voice, text, titles and summaries [1]: ';
  const answer = (await terminalInput(`${choices}\n${prompt}`, true)).trim();
  const provider = providers[Number(answer || '1') - 1];
  if (!provider) throw new Error('Invalid choice. Run ovh setup and choose a listed provider.');
  return provider.descriptor.id;
}

export async function setupTerminal(options: LaunchOptions): Promise<void> {
  const { runtime, setupUrl } = await launch(
    { ...options, host: '127.0.0.1', port: 0 },
    false,
  ).catch((error: unknown) => {
    if (!(error instanceof ServerRunning)) throw error;
    throw new Error(`${error.message}. Stop it, then rerun ovh setup.`);
  });
  const removeShutdownHandlers = closeOnTermination(runtime.close);
  try {
    if (!(await runtime.setupIssue())) {
      console.log('Setup is already complete. Run ovh to start the server.');
      return;
    }
    if (!setupUrl)
      throw new Error('Disable the public URL and separate API listener before running ovh setup.');
    const provider = await chooseProvider();
    const key = await secretInput();
    const result = await submitSetup(setupUrl, { provider, key });
    console.log(
      `Setup complete. API key stored in ${result.store === 'bun' ? 'the keychain' : 'a private file'}.`,
    );
    if (result.warning) console.log(result.warning);
    console.log('Run ovh to start the server.');
  } finally {
    removeShutdownHandlers();
    runtime.close();
  }
}

async function submitSetup(
  url: string,
  input: { provider: string; key: string },
): Promise<SetupResult> {
  const response = await fetch(new URL('/v1/setup', url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    proxy: false,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  }).catch(() => {
    throw new Error('Could not complete local setup. Run ovh doctor, then retry ovh setup.');
  });
  if (response.ok) return (await response.json()) as SetupResult;
  const failure = (await response.json()) as Partial<SetupError>;
  throw new Error(failure.error ?? 'Setup failed. Run ovh doctor, then retry ovh setup.');
}
