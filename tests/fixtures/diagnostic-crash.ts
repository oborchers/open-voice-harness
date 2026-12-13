import { runWithProcessDiagnostics } from '../../packages/server/src/platform/process-diagnostics';

const [home, mode] = process.argv.slice(2);
await runWithProcessDiagnostics({ home: home! }, (_log, onStop) => {
  onStop(() => console.log('stopped'));
  const failure = new Error('Failure with Bearer fake-crash-credential');
  setTimeout(() => {
    if (mode === 'uncaughtException') throw failure;
    void Promise.reject(failure);
  }, 0);
  return Promise.resolve();
});
