import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'docs/**/*', 'node_modules/**/*', 'assets/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
