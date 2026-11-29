import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/.next/**', '**/node_modules/**', '**/next-env.d.ts'] },
  js.configs.recommended,
  { files: ['apps/widget/src/**/*.js'], languageOptions: { globals: {
    document: 'readonly', setTimeout: 'readonly', AbortSignal: 'readonly', AbortController: 'readonly',
    TextDecoder: 'readonly', Headers: 'readonly', fetch: 'readonly', URL: 'readonly',
  } } },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{js,mjs,ts,tsx}'],
    languageOptions: {
      globals: {
        performance: 'readonly', process: 'readonly', console: 'readonly', Buffer: 'readonly',
        URL: 'readonly', fetch: 'readonly', setTimeout: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
);
