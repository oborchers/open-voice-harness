import { expect, test } from 'bun:test';
import { folderLabels, requestedFolder } from '../../packages/live/src/client-folder-choice';

test('folder choice prefers a complete longer name at the same spoken position', () => {
  const paths = ['/a/alpha/Website', '/a/alpha-two/Website'];
  expect(folderLabels(paths)).toEqual(['alpha', 'alpha-two']);
  expect(requestedFolder('alpha two', paths)).toBe(paths[1]);
  expect(requestedFolder('Website in alpha two', paths)).toBe(paths[1]);
  expect(requestedFolder('alpha', paths)).toBe(paths[0]);
  expect(requestedFolder('Website in alpha or alpha two', paths)).toBe('');
  expect(requestedFolder('Website in alpha two or alpha', paths)).toBe('');
  expect(requestedFolder('/a/alpha-two/Website or alpha', paths)).toBe('');
  expect(requestedFolder('Website', paths)).toBe('');
  expect(requestedFolder('What time is it?', paths)).toBeUndefined();
});

test('same parent names need an extra distinguishing component in the spoken label', () => {
  const paths = ['/a/alpha/shared/Website', '/a/beta/shared/Website'];
  expect(folderLabels(paths)).toEqual(['alpha/shared', 'beta/shared']);
  expect(requestedFolder('Website in beta shared', paths)).toBe(paths[1]);
  expect(requestedFolder('Website in shared', paths)).toBe('');
});
