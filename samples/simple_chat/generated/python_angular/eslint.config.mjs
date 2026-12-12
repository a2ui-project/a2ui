import preset from '../../../../eslint.preset.mjs';

export default [
  ...preset,
  {
    ignores: ['dist/**', '.angular/**'],
  },
  {
    languageOptions: {
      parserOptions: {
        project: false,
      },
    },
  },
];
