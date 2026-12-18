import { expect, test } from 'bun:test';
import { ESLint } from 'eslint';
import { parser } from 'typescript-eslint';
import { productionSource, sizeRatchetFailures, sourceLines } from '../../scripts/size-ratchet';

test('size limit retains the baseline allowance only at the same path', () => {
  const base = new Map([['large.ts', 450]]);
  expect(
    sizeRatchetFailures(
      new Map([
        ['large.ts', 450],
        ['new.ts', 400],
      ]),
      base,
    ),
  ).toEqual([]);
  expect(
    sizeRatchetFailures(
      new Map([
        ['large.ts', 451],
        ['renamed.ts', 450],
      ]),
      base,
    ),
  ).toHaveLength(2);
});

test('lightweight counting matches ESLint blank and comment handling', async () => {
  const lint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: {
      files: ['**/*.ts', '**/*.tsx'],
      languageOptions: { parser },
      rules: { 'max-lines': ['error', { max: 0, skipBlankLines: true, skipComments: true }] },
    },
  });
  for (const source of [
    '',
    '#!/usr/bin/env bun\nexport {};\n',
    '\uFEFF// comment\nexport {};\n',
    '// comment\n\n/* only\n * comment\n */\n',
    'import type { X } from "x";\ntype T = X;\n',
    'const a = 1; // trailing\n/* comment */ const b = 2;\n',
    'const a = 1; /* start\n body\n end */ const b = 2;\n',
    '/* first */ /* second */\nconst a = "// not a comment";\n',
    'const a = `first\n\n// text\nlast`;\n',
    '/* first\n*/ /* second\n*/ const a = 1;\n',
    'const a = /\\/\\//;\r\n\r\n// comment\r\n',
    'const a = 1;\u2028// comment\u2029const b = 2;',
    'const element = <div>text{/* JSX comment */}</div>;\n',
  ]) {
    const [result] = await lint.lintText(source, { filePath: 'count.tsx' });
    const message = result?.messages.find((message) => message.ruleId === 'max-lines');
    expect(result?.fatalErrorCount).toBe(0);
    const actual = message ? Number(/too many lines \((\d+)\)/.exec(message.message)?.[1]) : 0;
    expect(sourceLines(source, 'count.tsx')).toBe(actual);
  }
});

test('production scope includes browser code and excludes generated dependencies', () => {
  for (const path of ['apps/web/ui/view.tsx', 'packages/core/src/store.ts', 'apps/cli/main.ts'])
    expect(productionSource(path)).toBe(true);
  for (const path of [
    'scripts/check.ts',
    'packages/core/src/generated/wire.ts',
    'apps/web/node_modules/x/index.ts',
    'packages/core/src/contracts/generated.ts',
  ])
    expect(productionSource(path)).toBe(false);
});
