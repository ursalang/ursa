/** @type {import('xo').FlatXoConfig} */
const xoConfig = [
  {
    ignores: [
      'lib/**',
      'bin/**',
      'rosettacode/**',
      'test/**',
      'src/grammar/*.ohm-bundle.*',
      'src/ark/compiler/prelude.js',
      'src/ark/prelude.json',
      // FIXME: review XO's package.json rules; until then, don't lint it.
      'package.json',
    ],
  },
  {
    space: 2,
    semicolon: false,
    rules: {
      // Choices carried over from the previous ESLint/airbnb configuration.
      'max-classes-per-file': 'off',
      'max-lines': 'off',
      'no-await-in-loop': 'off',
      'no-bitwise': 'off',
      'no-cond-assign': ['error', 'except-parens'],
      'no-else-return': 'off',
      'no-param-reassign': 'off',
      'no-restricted-syntax': 'off',
      'no-underscore-dangle': 'off',
      'no-warning-comments': 'off',
      'prefer-destructuring': 'off',
      '@typescript-eslint/no-shadow': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
      'unicorn/no-useless-else': 'off',

      // Needed for running on the web with webpack.
      'unicorn/prefer-node-protocol': 'off',

      // Match the existing code style.
      '@stylistic/arrow-parens': ['error', 'always'],
      '@stylistic/generator-star-spacing': ['error', {before: false, after: true}],
      '@stylistic/quotes': ['error', 'single', {avoidEscape: true}],
      '@stylistic/wrap-iife': ['error', 'outside'],
      '@stylistic/yield-star-spacing': ['error', 'after'],
      '@stylistic/padding-line-between-statements': 'off',
      'capitalized-comments': 'off',
      'import-x/order': 'off',
      'xo/import-specifier-newline': 'off',

      // Ark/Ursa naming conventions (e.g. factory functions named like types).
      '@typescript-eslint/naming-convention': 'off',
      'new-cap': 'off',
      'unicorn/name-replacements': 'off',

      // To review: rules that report problems in the existing code. The
      // number is how many problems each reported when XO was adopted.
      // Remove a line to adopt that rule, fixing what it reports.
      '@stylistic/max-len': 'off', // 4
      '@typescript-eslint/array-type': 'off', // 10
      '@typescript-eslint/ban-types': 'off', // 1
      '@typescript-eslint/consistent-generic-constructors': 'off', // 10
      '@typescript-eslint/consistent-indexed-object-style': 'off', // 7
      '@typescript-eslint/consistent-type-definitions': 'off', // 1
      '@typescript-eslint/no-base-to-string': 'off', // 1
      '@typescript-eslint/no-confusing-void-expression': 'off', // 12
      '@typescript-eslint/no-deprecated': 'off', // 1
      '@typescript-eslint/no-empty-function': 'off', // 2
      '@typescript-eslint/no-extraneous-class': 'off', // 2
      '@typescript-eslint/no-inferrable-types': 'off', // 6
      '@typescript-eslint/no-restricted-types': 'off', // 15
      '@typescript-eslint/no-unnecessary-type-arguments': 'off', // 2
      '@typescript-eslint/no-unnecessary-type-conversion': 'off', // 2
      '@typescript-eslint/no-unsafe-call': 'off', // 2
      '@typescript-eslint/no-unsafe-function-type': 'off', // 1
      '@typescript-eslint/non-nullable-type-assertion-style': 'off', // 4
      '@typescript-eslint/prefer-for-of': 'off', // 1
      '@typescript-eslint/prefer-nullish-coalescing': 'off', // 1
      '@typescript-eslint/prefer-optional-chain': 'off', // 3
      '@typescript-eslint/prefer-readonly': 'off', // 5
      '@typescript-eslint/prefer-regexp-exec': 'off', // 3
      '@typescript-eslint/prefer-return-this-type': 'off', // 1
      '@typescript-eslint/promise-function-async': 'off', // 4
      '@typescript-eslint/require-array-sort-compare': 'off', // 1
      '@typescript-eslint/strict-boolean-expressions': 'off', // 12
      '@typescript-eslint/strict-void-return': 'off', // 6
      'ava/assertion-arguments': 'off', // 1
      'ava/no-commented-tests': 'off', // 1
      'ava/no-ignored-test-files': 'off', // 2
      'ava/no-useless-t-pass': 'off', // 1
      complexity: 'off', // 9
      'func-names': 'off', // 8
      'import/extensions': 'off', // 2
      'max-depth': 'off', // 6
      'max-params': 'off', // 13
      'n/prefer-global/buffer': 'off', // 1
      'n/prefer-global/process': 'off', // 40
      'no-implicit-coercion': 'off', // 1
      'node-test/consistent-assert-style': 'off', // 13
      'node-test/no-compound-assertion': 'off', // 2
      'node-test/prefer-assert-throws': 'off', // 1
      'node-test/prefer-equality-assertion': 'off', // 4
      'object-shorthand': 'off', // 1
      'preserve-caught-error': 'off', // 1
      'regexp/no-super-linear-move': 'off', // 1
      'regexp/prefer-d': 'off', // 1
      'regexp/prefer-named-capture-group': 'off', // 1
      'regexp/prefer-regexp-test': 'off', // 2
      'require-unicode-regexp': 'off', // 2
      'unicorn/better-dom-traversing': 'off', // 10
      'unicorn/catch-error-name': 'off', // 4
      'unicorn/class-reference-in-static-methods': 'off', // 3
      'unicorn/consistent-assert': 'off', // 13
      'unicorn/consistent-boolean-name': 'off', // 7
      'unicorn/consistent-class-member-order': 'off', // 27
      'unicorn/explicit-length-check': 'off', // 2
      'unicorn/max-nested-calls': 'off', // 94
      'unicorn/no-array-callback-reference': 'off', // 10
      'unicorn/no-array-reverse': 'off', // 1
      'unicorn/no-duplicate-if-branches': 'off', // 2
      'unicorn/no-for-each': 'off', // 4
      'unicorn/no-for-loop': 'off', // 1
      'unicorn/no-immediate-mutation': 'off', // 2
      'unicorn/no-instanceof-builtins': 'off', // 7
      'unicorn/no-lonely-if': 'off', // 1
      'unicorn/no-negated-comparison': 'off', // 1
      'unicorn/no-negated-condition': 'off', // 12
      'unicorn/no-nonstandard-builtin-properties': 'off', // 1
      'unicorn/no-top-level-side-effects': 'off', // 10
      'unicorn/no-unused-builtin-method-return': 'off', // 2
      'unicorn/no-useless-coercion': 'off', // 1
      'unicorn/no-useless-recursion': 'off', // 2
      'unicorn/no-useless-spread': 'off', // 6
      'unicorn/numeric-separators-style': 'off', // 3
      'unicorn/prefer-array-flat-map': 'off', // 4
      'unicorn/prefer-array-from-map': 'off', // 5
      'unicorn/prefer-at': 'off', // 4
      'unicorn/prefer-combined-guards': 'off', // 1
      'unicorn/prefer-continue': 'off', // 1
      'unicorn/prefer-direct-iteration': 'off', // 9
      'unicorn/prefer-early-return': 'off', // 1
      'unicorn/prefer-iterator-to-array': 'off', // 2
      'unicorn/prefer-number-coercion': 'off', // 1
      'unicorn/prefer-number-properties': 'off', // 1
      'unicorn/prefer-object-define-properties': 'off', // 2
      'unicorn/prefer-private-class-fields': 'off', // 3
      'unicorn/prefer-simple-condition-first': 'off', // 1
      'unicorn/prefer-spread': 'off', // 1
      'unicorn/prefer-string-raw': 'off', // 3
      'unicorn/prefer-string-repeat': 'off', // 1
      'unicorn/prefer-string-slice': 'off', // 2
      'unicorn/prefer-ternary': 'off', // 13
      'unicorn/prefer-type-error': 'off', // 5
      'unicorn/single-line-block-comment-style': 'off', // 1
      'unicorn/switch-case-braces': 'off', // 18
      'unicorn/text-encoding-identifier-case': 'off', // 15
    },
  },
]

export default xoConfig
