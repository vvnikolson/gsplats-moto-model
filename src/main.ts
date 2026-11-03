import { createVaporApp } from 'vue';
import { createCanvasViewer, resolveViewerDiagnostics } from './workspace/index.ts';
import './style.css';
import App from './App.vue';

// Vapor treats root function props as getters; return the factory instead of invoking it.
createVaporApp(App, {
  createViewer: () => createCanvasViewer,
  diagnostics: resolveViewerDiagnostics(window.location.search),
}).mount('#app');
