import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ['dist/**', 'node_modules/**', 'scripts/**'],
  },
  {
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'fast-xml-parser',
              message: 'Import XML parsing through src/core/safeXmlLoader.ts so encodingDetector + xmlGuard + processEntities:false are always enforced.',
            },
            {
              name: 'xmldom',
              message: 'Direct XML parser imports are forbidden. Use src/core/safeXmlLoader.ts.',
            },
            {
              name: '@xmldom/xmldom',
              message: 'Direct XML parser imports are forbidden. Use src/core/safeXmlLoader.ts.',
            },
            {
              name: 'xml2js',
              message: 'Direct XML parser imports are forbidden. Use src/core/safeXmlLoader.ts.',
            },
            {
              name: 'sax',
              message: 'Direct XML parser imports are forbidden. Use src/core/safeXmlLoader.ts.',
            },
          ],
        },
      ],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['src/core/safeXmlLoader.ts'],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
);
