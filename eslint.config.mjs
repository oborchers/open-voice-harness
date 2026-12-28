import eslint from '@eslint/js';
import { obsoleteTermsRule } from './eslint-obsolete-terms.mjs';
import { platformRule } from './eslint-platform.mjs';
import tseslint from 'typescript-eslint';

export const shapeRules = {
  'max-lines': ['error', { max: 400, skipBlankLines: true, skipComments: true }],
  'max-lines-per-function': ['error', { max: 80, skipBlankLines: true, skipComments: true }],
  complexity: ['error', 15],
  'max-depth': ['error', 4],
  'max-params': ['error', 5],
};
const speechRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      literal: 'Spoken strings must come from profile configuration.',
      brand: 'Envelope and profile brands are constructed only at the core boundary.',
    },
  },
  create(context) {
    return {
      VariableDeclarator(node) {
        if (
          /^(spokenText|spokenTemplate)$/.test(node.id.name ?? '') &&
          node.init?.type === 'Literal'
        )
          context.report({ node, messageId: 'literal' });
      },
      CallExpression(node) {
        const name = node.callee.property?.name ?? node.callee.name;
        if (['speak', 'say', 'inject'].includes(name) && node.arguments[0]?.type === 'Literal')
          context.report({ node, messageId: 'literal' });
      },
      'TSAsExpression, TSTypeAssertion'(node) {
        const type =
          node.typeAnnotation.typeName?.name ?? node.typeAnnotation.typeName?.right?.name;
        const filename = context.filename;
        if (
          (['ExternalEnvelope', 'ProfileText', 'TaskText'].includes(type) &&
            !filename.endsWith('/core/src/envelope.ts')) ||
          (type === 'EffectPermit' && !filename.endsWith('/core/src/tool-call/effect-gate.ts'))
        )
          context.report({ node, messageId: 'brand' });
      },
    };
  },
};
export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      'dist/**',
      'coverage/**',
      'experiments/**',
      'tests/fixtures/**',
      '**/generated/**',
      '**/contracts/generated.ts',
      '**/contracts/id-kinds.ts',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['packages/**/*.ts', 'apps/**/*.ts', 'apps/**/*.tsx'],
    plugins: { ovh: { rules: { speech: speechRule, 'obsolete-terms': obsoleteTermsRule } } },
    rules: { ...shapeRules, 'ovh/speech': 'error', 'ovh/obsolete-terms': 'error' },
  },
  {
    files: ['packages/{core,live,tools,agents}/**/*.ts', 'apps/web/**/*.ts', 'apps/web/**/*.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'node:*',
                'bun',
                'bun:*',
                'openai',
                '@modelcontextprotocol/*',
                '@agentclientprotocol/*',
              ],
              message: 'Runtime APIs belong in server/platform.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        'Bun',
        'process',
        'fetch',
        'WebSocket',
        'setTimeout',
        'setInterval',
      ],
    },
  },
  {
    files: ['packages/*/src/**/*.ts'],
    ignores: ['packages/server/src/platform/**/*.ts'],
    plugins: { platform: { rules: { boundary: platformRule } } },
    rules: { 'platform/boundary': 'error' },
  },
  ...[
    ['live', ['@modelcontextprotocol/*', '@agentclientprotocol/*']],
    ['tools', ['openai', '@agentclientprotocol/*']],
    ['agents', ['openai', '@modelcontextprotocol/*']],
  ].map(([domain, blocked]) => ({
    files: [`packages/${domain}/**/*.ts`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            'node:*',
            'bun',
            'bun:*',
            ...blocked,
            ...(domain === 'agents' ? ['!@ai-sdk/openai'] : []),
          ],
        },
      ],
    },
  })),
  {
    files: ['tests/**/*.ts', 'scripts/**/*.ts'],
    ignores: ['tests/browser/engines.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'playwright',
              importNames: ['chromium', 'webkit', 'firefox'],
              allowTypeImports: true,
              message: 'Launch browsers from tests/browser/engines, which keeps them silent.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/web/platform/**/*.ts'],
    rules: { 'no-restricted-globals': ['error', 'Bun', 'process'] },
  },
  {
    files: ['packages/server/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: ['openai', '@modelcontextprotocol/*', '@agentclientprotocol/*'] },
      ],
    },
  },
  {
    files: ['packages/server/src/platform/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: ['openai', '@agentclientprotocol/*'] }],
    },
  },
);
