import type { ViewerDiagnosticsOptions } from '../engine/core/SplatViewer.ts';

/** Resolves the URL opt-in without loading the addon. Available in dev and production. */
export function resolveViewerDiagnostics(search: string): ViewerDiagnosticsOptions | undefined {
  if (new URLSearchParams(search).get('inspector') !== '1') {
    return undefined;
  }
  return {
    renderMode: 'continuous',
    async loadInspector() {
      const { Inspector } = await import('three/addons/inspector/Inspector.js');
      // Loading can overlap GPU init; constructing the UI must wait for it.
      return () => new Inspector();
    },
  };
}
