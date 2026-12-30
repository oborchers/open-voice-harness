import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { readFileSync } from 'node:fs';

const strings = effectiveConfig([], false).values.profile.strings;
const schema = JSON.parse(readFileSync('schemas/runtime.json', 'utf8')) as {
  'x-agent-tools': { [tool: string]: { description: string } };
};
const tools = schema['x-agent-tools'];

test('session failure text stops, asks and forbids a silent replacement', () => {
  const text = strings['session_failure_instructions']!;
  expect(text).toContain(
    'If a tool that forwards a question to another session fails, state the failure and wait.',
  );
  expect(text).toContain('For unavailable or failed, offer to ask again.');
  expect(text).toContain(
    'For an unknown outcome, say that the request may have arrived, do not send the original request again, and ask whether to wait or check the status.',
  );
  expect(text).toContain(
    'do not use agent_submit, another session or your own search as a substitute',
  );
  expect(text).toContain('local agents (kind local_agent), not sessions');
  expect(text).toContain('say explicitly that you are switching to a local agent');
});

test('the success rule no longer applies after a failed ask', () => {
  expect(strings['session_reply_instructions']).toContain(
    'Once everything asked for has succeeded, confirm once in a few words that it is passed on',
  );
});

test('tool descriptions separate local agents from sessions', () => {
  expect(tools['agent_list']!.description).toContain(
    'List configured local agents with kind local_agent',
  );
  expect(tools['agent_list']!.description).toContain('These are not sessions');
  expect(tools['agent_submit']!.description).toContain(
    'If a tool that forwards a question to another session failed, never use this tool as a substitute without the user’s agreement',
  );
});

test('session results stay brief and explicit forwarding requests need no repeated question', () => {
  const text = strings['session_reply_instructions']!;
  expect(text).toContain('at most two sentences');
  expect(text).toContain('an explicit forwarding request from the caller without asking again');
});

test('several decisions are asked, passed on and followed one at a time', () => {
  const text = strings['decision_instructions']!;
  expect(text).toContain('present one item, ask about it and wait');
  expect(text).toContain('only then present the next item');
  expect(text).toContain('one answer that decides several items');
  expect(text).toContain('An approval still covers only the action it was asked for.');
  expect(strings['session_reply_instructions']).toContain(
    'say so once in a few words as you call the tool',
  );
});

test('speech is brief, names things plainly and still reads a text in full on request', () => {
  const text = strings['speaking_style_instructions']!;
  expect(text).toContain('Lead with the result');
  expect(text).toContain('never shorten a question’s options');
  expect(text).toContain('by their plain name');
  expect(text).toContain('Keep exact IDs in tool calls and written text.');
  expect(text).toContain('read it in full');
});

test('a result of another topic is only mentioned and reported after the current topic', () => {
  const text = strings['result_timing_instructions']!;
  expect(text).toContain('If it belongs to that topic, report it.');
  expect(text).toContain('only say in one short sentence that it is there');
  expect(text).toContain('report every result you held back');
  expect(text).toContain('If the caller asks for it or for what is open, report it at once.');
});
