// ESLint flat config: one file for the whole monorepo.
// Each block applies to the files matched by its `files` glob.
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import prettier from 'eslint-config-prettier';

export default [
  // Never lint generated output.
  { ignores: ['**/dist/**', '**/build/**', '**/coverage/**', '**/node_modules/**'] },

  // Base rules for every JS file.
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'always'],
      'no-console': 'warn', // use the pino logger in the API instead
      'prefer-const': 'error',
    },
  },

  // Backend + shared code runs in Node.
  {
    files: ['apps/api/**/*.js', 'packages/shared/**/*.js', '*.js'],
    languageOptions: { globals: globals.node },
  },

  // Frontend runs in the browser and uses React.
  {
    files: ['apps/web/**/*.{js,jsx}'],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },

  // Tests may use console and test globals freely.
  {
    files: ['**/*.test.{js,jsx}'],
    rules: { 'no-console': 'off' },
  },

  // Must be last: turns off rules that fight with Prettier formatting.
  prettier,
];
