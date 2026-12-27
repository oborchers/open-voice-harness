import type {
  RegisteredLiveAdapter,
  SetupError,
  SetupInput,
  SetupResult,
} from '@ovh/core/contracts';
import { terminalInput, secretInput } from '../platform/secret-input';
import { closeOnTermination } from '../platform/listener';
import { environment } from '../platform/runtime';
import { ServerRunning } from '../platform/server-lock';
import type { LaunchOptions } from './configuration';
import { launch } from './launch';
import { liveRegistry } from './live-registry';
import { environmentVariable } from './setup';

async function chooseProvider(): Promise<RegisteredLiveAdapter> {
  // The registry lists setup providers in recommendation order.
  const providers = liveRegistry().setupProviders;
  const choices = providers.map(({ descriptor }, i) => `${i + 1}. ${descriptor.label}`).join('\n');
  const prompt = 'Choose the service for voice, text, titles and summaries [1]: ';
  const answer = (await terminalInput(`${choices}\n${prompt}`, true)).trim();
  const provider = providers[Number(answer || '1') - 1];
  if (!provider) throw new Error('Invalid choice. Run ovh setup and choose a listed provider.');
  return provider;
}

/** Offer a key from the environment, as the setup page does. Its value is never shown. */
async function chooseKey(provider: RegisteredLiveAdapter): Promise<SetupInput> {
  const { id } = provider.descriptor;
  const variable = environmentVariable(provider);
  if (variable && environment(variable)) {
    const prompt = `Use ${variable} from this environment? [Y/n]: `;
    const answer = (await terminalInput(prompt, true)).trim().toLowerCase();
    if (['', 'y', 'yes'].includes(answer)) return { provider: id, useEnvironment: true };
    if (!['n', 'no'].includes(answer))
      throw new Error('Invalid choice. Run ovh setup and answer y or n.');
  }
  return { provider: id, key: await secretInput() };
}

function savedKey(store: SetupResult['store'], provider: RegisteredLiveAdapter): string {
  if (store === 'env')
    return `OVH reads the API key from ${environmentVariable(provider)}. Set it wherever you start OVH.`;
  return `API key stored in ${store === 'bun' ? 'the keychain' : 'a private file'}.`;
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
    const result = await submitSetup(setupUrl, await chooseKey(provider));
    console.log(`Setup complete. ${savedKey(result.store, provider)}`);
    if (result.warning) console.log(result.warning);
    console.log('Run ovh to start the server.');
  } finally {
    removeShutdownHandlers();
    runtime.close();
  }
}

async function submitSetup(url: string, input: SetupInput): Promise<SetupResult> {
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
