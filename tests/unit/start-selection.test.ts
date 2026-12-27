import { expect, test } from 'bun:test';
import { ApiError } from '../../apps/web/platform/api';
import { startSelections } from '../../apps/web/platform/start-selection';
import { virtualTime } from './time';

const settle = () => Bun.sleep(0);
const callRunning = new ApiError(409, 'A call is running', 'call_running');
function held() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function selections(allowed: boolean) {
  const log: string[] = [];
  const start = startSelections({ allowed: () => allowed, write() {} });
  /** A start whose selection the server refuses while `running`. */
  const begin = (name: string, running = false, current = () => true, resumed = false) => {
    const microphone = held();
    const done = start(
      (_current, early) => {
        log.push(`${name} ${early ? 'beside' : 'after'}`);
        return early && running ? Promise.reject(callRunning) : Promise.resolve();
      },
      current,
      resumed,
    )(microphone.promise);
    done.catch(() => {});
    return { microphone, done };
  };
  return { log, begin };
}

test('a browser that was allowed the microphone selects beside it, any other one after it', async () => {
  const allowed = selections(true);
  allowed.begin('first');
  await settle();
  expect(allowed.log).toEqual(['first beside']);

  const unknown = selections(false);
  const call = unknown.begin('first');
  await settle();
  expect(unknown.log).toEqual([]);
  call.microphone.resolve();
  await call.done;
  expect(unknown.log).toEqual(['first after']);
});

test('a first call whose microphone is refused selects and creates nothing', async () => {
  const f = selections(false);
  const call = f.begin('first');
  call.microphone.reject(new DOMException('Denied', 'NotAllowedError'));
  await settle();
  expect(f.log).toEqual([]);
});

test('a running call is taken over only once the microphone is open', async () => {
  const f = selections(true);
  const call = f.begin('start', true);
  await settle();
  // Refused, and nothing else reaches the server, so no hello either.
  expect(f.log).toEqual(['start beside']);
  call.microphone.resolve();
  await call.done;
  expect(f.log).toEqual(['start beside', 'start after']);
});

test('a running call stays when the microphone fails', async () => {
  const f = selections(true);
  const call = f.begin('start', true);
  await settle();
  call.microphone.reject(new DOMException('Denied', 'NotAllowedError'));
  await settle();
  expect(f.log).toEqual(['start beside']);
});

test('another refusal of the selection fails the start', async () => {
  const start = startSelections({ allowed: () => true, write() {} });
  const failure = new ApiError(503, undefined, 'setup_required');
  const done = start(
    () => Promise.reject(failure),
    () => true,
    false,
  )(Promise.resolve());
  expect(await done.catch((error: unknown) => error)).toBe(failure);
});

test('a resumed call speaks to the server after the microphone', async () => {
  const f = selections(true);
  const call = f.begin('resumed', false, () => true, true);
  await settle();
  expect(f.log).toEqual([]);
  call.microphone.resolve();
  await call.done;
  expect(f.log).toEqual(['resumed after']);
});

test('the late selection of an ended start never follows the one of a newer start', async () => {
  const start = startSelections({ allowed: () => true, write() {} });
  const log: string[] = [];
  const answer = held();
  let attempt = 1;
  const begin = (own: number, wait: Promise<void>) =>
    start(
      async () => {
        log.push(`sent ${own}`);
        await wait;
        log.push(`answered ${own}`);
      },
      () => own === attempt,
      false,
    )(Promise.resolve());
  const first = begin(1, answer.promise);
  await settle();
  // Start, end, start: the second selection leaves once the first one has been answered.
  attempt = 2;
  const second = begin(2, Promise.resolve());
  await settle();
  expect(log).toEqual(['sent 1']);
  answer.resolve();
  await Promise.all([first, second]);
  expect(log).toEqual(['sent 1', 'answered 1', 'sent 2', 'answered 2']);

  // A start that ended before its turn selects nothing.
  attempt = 4;
  await begin(3, Promise.resolve());
  expect(log).toHaveLength(4);
});

test('a selection that never ends holds a newer start back only briefly', async () => {
  const time = virtualTime();
  const start = startSelections({ allowed: () => true, write() {} }, time.scheduler);
  const log: string[] = [];
  const begin = (name: string, answer: Promise<void>) =>
    start(
      () => {
        log.push(name);
        return answer;
      },
      () => true,
      false,
    )(Promise.resolve());
  void begin('hung', new Promise(() => {}));
  await settle();
  const next = begin('next', Promise.resolve());
  await settle();
  expect(log).toEqual(['hung']);
  time.advance(2000);
  await next;
  expect(log).toEqual(['hung', 'next']);
  // Nothing hangs before this one, so it leaves no timer behind.
  await begin('third', Promise.resolve());
  expect(time.pending).toBe(0);
});
