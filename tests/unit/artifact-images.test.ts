import { expect, test } from 'bun:test';
import { imageFiles } from '../../packages/core/src/artifact/images';

test('every image that the display would show names its file, and nothing else does', () => {
  const text = [
    'A ![chart](upl_one) and ![with [brackets]](<upl_two> "Title") in a line.',
    '![by reference][shot]',
    '[shot]: upl_three',
    '[shot]: upl_no',
    '![far](https://example.com/upl_no.png) then ![near](upl_four)',
    '> ![quoted][inside]\n>\n> [inside]: upl_five',
    'A [link](upl_no) and [another][paper] are no images.',
    '[paper]: upl_no',
    '[unused]: upl_no',
    '`![inline](upl_no)`',
    '```md\n![fenced](upl_no)\n```',
    '    ![indented](upl_no)',
  ].join('\n\n');
  expect(imageFiles(text)).toEqual(['upl_one', 'upl_two', 'upl_three', 'upl_four', 'upl_five']);
});
