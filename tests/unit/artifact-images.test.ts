import { expect, test } from 'bun:test';
import { imageFiles } from '../../packages/core/src/artifact/images';

test('every form of an image line names its file, and code names none', () => {
  const text = [
    'A ![chart](upl_one) and ![with [brackets]](<upl_two> "Title") in a line.',
    '![by reference][shot]',
    '[shot]: upl_three',
    '![far](https://example.com/upl_no.png) then ![near](upl_four)',
    'A [link](upl_no) is no image.',
    '`![inline](upl_no)`',
    '```md\n![fenced](upl_no)\n```',
  ].join('\n');
  expect(imageFiles(text)).toEqual(['upl_one', 'upl_two', 'upl_three', 'upl_four']);
});
