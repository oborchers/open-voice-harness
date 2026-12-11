import { EventEmitter } from 'node:events';
export function spawn() {
  const child = new EventEmitter();
  const stream = () => Object.assign(new EventEmitter(), { destroy() {} });
  child.stdout = stream();
  child.stderr = stream();
  child.exitCode = null;
  child.signalCode = null;
  const mode = process.argv[3];
  const exit = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (mode === 'signal-before-return') child.signalCode = 'SIGTERM';
    else child.exitCode = 1;
    child.emit('exit', child.exitCode, child.signalCode);
    child.emit('close', child.exitCode, child.signalCode);
  };
  child.stdin = Object.assign(stream(), { end: exit });
  if (mode === 'exit-before-return' || mode === 'signal-before-return') exit();
  return child;
}
