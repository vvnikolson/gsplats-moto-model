import { fileURLToPath, URL } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig, type PluginOption } from 'vite-plus';
import vueDevTools from 'vite-plugin-vue-devtools';

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  // Vite+ and the plugins resolve their types from different Vite packages.
  plugins: [vue(), tailwindcss(), mode !== 'test' && vueDevTools()] as unknown as PluginOption[],
  lint: {
    plugins: ['typescript', 'unicorn', 'oxc', 'vue'],
    categories: {
      correctness: 'error',
    },
    env: {
      builtin: true,
    },
    options: {
      typeAware: true,
    },
    ignorePatterns: ['dist/**'],
    rules: {
      curly: ['error', 'all'],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?:\\.{1,2}(?:/|$)|/src(?:/|$))',
              message: 'Import local modules through @/.',
            },
          ],
        },
      ],
      'no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
    },
  },
  fmt: {
    singleQuote: true,
    jsxSingleQuote: true,
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: { host: true },
}));
