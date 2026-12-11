import { EventEmitter } from 'node:events';
export function spawn() {
  const child = new EventEmitter();
  const stream = () => Object.assign(new EventEmitter(), { destroy() {} });
  child.stdout = stream();
  child.stderr = stream();
  child.stdin = Object.assign(stream(), {
    end() { child.emit('exit', 1); child.emit('close', 1); },
  });
  return child;
}
