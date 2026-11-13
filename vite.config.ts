import { fileURLToPath, URL } from 'node:url';

import vue from '@vitejs/plugin-vue';
import { defineConfig, type Plugin } from 'vite-plus';
import vueDevTools from 'vite-plugin-vue-devtools';

/** Checks emitted modules, including static dependencies that live outside the entry file. */
function settingsInspectorIsolation(): Pick<Plugin, 'name' | 'generateBundle'> {
  return {
    name: 'settings-inspector-isolation',
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter((item) => item.type === 'chunk');
      const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
      function staticGraph(roots: readonly string[]): Set<string> {
        const seen = new Set(roots);
        for (const name of seen) {
          for (const dependency of byName.get(name)?.imports ?? []) {
            seen.add(dependency);
          }
        }
        return seen;
      }
      const startup = staticGraph(
        chunks.filter((chunk) => chunk.isEntry).map((chunk) => chunk.fileName),
      );
      const isTweakpane = (id: string) =>
        /\/node_modules\/(?:tweakpane|@tweakpane\/core)\//.test(id);
      const isInspector = (id: string) =>
        id.includes('/src/ui/workspace/settingsInspector/') ||
        id.includes('/three/examples/jsm/inspector/') ||
        isTweakpane(id);
      for (const file of startup) {
        const leaked = Object.keys(byName.get(file)?.modules ?? {}).find(isInspector);
        if (leaked) {
          this.error(`Inspector module in initial chunk ${file}: ${leaked}`);
        }
      }

      const dynamicRoots = [...startup].flatMap((file) => byName.get(file)?.dynamicImports ?? []);
      const inspector = chunks.find(
        (chunk) =>
          chunk.isDynamicEntry &&
          chunk.facadeModuleId?.endsWith('/src/ui/workspace/settingsInspector/index.ts'),
      );
      if (
        !inspector ||
        !dynamicRoots.includes(inspector.fileName) ||
        ![...staticGraph([inspector.fileName])].some((file) =>
          Object.keys(byName.get(file)?.modules ?? {}).some(isTweakpane),
        )
      ) {
        this.error('Expected a dynamic settings inspector with Tweakpane.');
      }
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: mode === 'test' ? [vue()] : [vue(), vueDevTools()],
  build: { manifest: true, rolldownOptions: { plugins: [settingsInspectorIsolation()] } },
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
