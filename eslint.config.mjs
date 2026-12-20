import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // generated or not ours: the generated finders and specs, the downloaded specs, the build output and the generator's Python
  { ignores: ['dist/**', 'coverage/**', '.specs/**', 'tests/generated_*/**', 'tests/.tpch-bih-data/**', 'tests/specs/**', 'generator/**', 'example/**',
    'query-ui/dist/**', 'query-ui/src/mappings/**', 'er-diagram/out/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  },
  {
    rules: {
      // the mixins of src/datafinder (StringFunctions, DateFunctions ...) are an interface that an attribute class merges with, as TypeScript has no multiple inheritance
      '@typescript-eslint/no-unsafe-declaration-merging': 'off',
      '@typescript-eslint/no-empty-object-type': ['error', { allowInterfaces: 'with-single-extends' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // a constructor that only passes its parameters to the base class is the base class's own
      '@typescript-eslint/no-useless-constructor': 'error',
    },
  },
  {
    // the tests read the rows of a database and the generated finders, which are typed any
    files: ['tests/**'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      // a stub of an async interface (a QueryRunner, a fetch) is async without awaiting, and the reason of an abort is the signal's
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/prefer-promise-reject-errors': 'off',
    },
  },
  {
    // the page of query-ui: the rules of hooks
    files: ['query-ui/src/**/*.{ts,tsx}'],
    ...reactHooks.configs.flat.recommended,
    languageOptions: { globals: globals.browser },
  },
  {
    // what is not in the tsconfig of a project is not linted with its types: the scripts, the server and the CLI (Node), and the tests of query-ui
    files: ['**/*.mjs', '**/*.js', 'query-ui/tests/**', 'query-ui/*.ts'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { ...tseslint.configs.disableTypeChecked.languageOptions, globals: globals.node },
  },
);
