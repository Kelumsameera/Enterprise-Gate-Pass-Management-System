import hooks from 'eslint-plugin-react-hooks';
import ts from 'typescript-eslint';

export default ts.config(
  { ignores: ['**/node_modules', '**/.next', '**/.next-e2e', '**/next-env.d.ts', 'storage', 'test-results', 'playwright-report'] },
  ts.configs.recommended,
  {
    rules: {
      // Database rows are untyped at the SQL boundary; input is validated with zod instead.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
    },
  },
  { files: ['frontend/**/*.{ts,tsx}'], ...hooks.configs.flat.recommended },
);
