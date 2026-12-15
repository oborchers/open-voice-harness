import { expect, test } from 'bun:test';
import { ClientFormation } from '@ovh/live';
import type { ClientFragment } from '@ovh/live';
const f = (
  text: string,
  start = 0,
  received = 0,
  role: ClientFragment['role'] = 'user',
): ClientFragment => ({ text, start, end: start + 100, received, role });
function formation(...fragments: ClientFragment[]) {
  const value = new ClientFormation();
  fragments.forEach((fragment) => value.add(fragment));
  return value;
}
test('forms the seven fixed spike cases before consulting a model', () => {
  const single = formation(f('Lies Alpha.'));
  expect(single.inspect(1000, 1000)).toEqual({
    kind: 'order',
    order: { anchor: 0, text: 'Lies Alpha.' },
  });
  const correction = formation(f('Lies nicht Alpha'));
  expect(correction.inspect(1000, 1000).kind).toBe('wait');
  correction.add(f(', sondern Beta.', 150, 2000));
  expect(correction.inspect(1000, 2700)).toEqual({
    kind: 'order',
    order: { anchor: 0, text: 'Lies nicht Alpha, sondern Beta.' },
  });
  const pending = formation(
    f('Lies Alpha nach meiner Bestätigung.', 0),
    f('Soll ich Alpha lesen?', 500, 0, 'assistant'),
    f('Ja, mach.', 700),
  );
  expect(pending.inspect(1000, 1000)).toMatchObject({ kind: 'order', order: { anchor: 0 } });
  const yes = formation(f('Soll ich Alpha lesen?', 0, 0, 'assistant'), f('Ja, mach.', 150));
  expect(yes.inspect(1000, 1000).kind).toBe('clarify');
  const two = formation(f('Lies Alpha.'), f(' Lies Beta.', 150));
  const first = two.inspect(1000, 1000).order!;
  expect(first.anchor).toBe(0);
  two.reserve(first);
  expect(two.inspect(1000, 1000).order?.anchor).toBe(150);
  const delayed = formation();
  expect(delayed.inspect(1000, 1000).kind).toBe('wait');
  delayed.add(f('Lies Alpha.', 0, 1200));
  expect(delayed.inspect(1000, 1500).kind).toBe('wait');
  expect(delayed.inspect(1000, 1900).kind).toBe('order');
  single.reserve(single.inspect(1000, 1000).order!);
  expect(single.inspect(1000, 3000).kind).toBe('duplicate');
});
test('only a user request opens confirmation, a new explicit order can repeat a read', () => {
  const value = formation(f('Read Alpha after my confirmation.'));
  expect(value.inspect(1000, 1000).kind).toBe('clarify');
  value.add(f('Yes, please.', 150));
  const order = value.inspect(1000, 1000).order!;
  expect(order.anchor).toBe(0);
  value.reserve(order);
  value.add(f('Read Alpha.', 300));
  expect(value.inspect(1000, 1000).order?.anchor).toBe(300);
  expect(value.inspect(50, 1000).kind).toBe('duplicate');
});

test('pending user confirmation expires after the configured lifetime', () => {
  for (const timeout of [1000, 60000]) {
    const value = new ClientFormation(timeout);
    value.add(f('Read Alpha after my confirmation.'));
    expect(value.inspect(1000, 1000).kind).toBe('clarify');
    value.add(f('Yes.', 150, 1000 + timeout));
    expect(value.inspect(1000, 1600 + timeout).kind).toBe('clarify');
  }
});
test('another user order clears pending confirmation even before a later yes', () => {
  const value = formation(f('Read Alpha after my confirmation.'));
  expect(value.inspect(1000, 1000).kind).toBe('clarify');
  value.add(f('Read Beta.', 150));
  value.add(f('Okay.', 300));
  const next = value.inspect(1000, 1000).order!;
  expect(next.text).toBe('Read Beta.');
  value.reserve(next);
  expect(value.inspect(1000, 1000).kind).toBe('clarify');
  const simultaneous = formation(
    f('Read Alpha after my confirmation.'),
    f('Read Beta.', 150),
    f('Yes.', 300),
  );
  expect(simultaneous.inspect(1000, 1000).kind).toBe('clarify');
  const beta = simultaneous.inspect(1000, 1000).order!;
  expect(beta.text).toBe('Read Beta.');
  simultaneous.reserve(beta);
  expect(simultaneous.inspect(1000, 1000).kind).toBe('clarify');
});

test('a folder clarification separates the next voice answer from an unpunctuated fragment', () => {
  const value = formation(f('Website'));
  const question = value.inspect(300, 1000).order!;
  value.reserve(question, 300);
  value.add(f(' in the original phrase', 200));
  expect(value.inspect(300, 1000).kind).toBe('duplicate');
  value.add(f('Website in the second project', 500));
  expect(value.inspect(1000, 1000).order).toEqual({
    anchor: 500,
    text: 'Website in the second project',
  });
});
