import type { ViewerDiagnostics } from './contracts.ts';

/** Resolves URL opt-in without importing graphics or constructing inspector UI. */
export function resolveViewerDiagnostics(search: string): ViewerDiagnostics | undefined {
  return new URLSearchParams(search).get('inspector') === '1'
    ? { renderMode: 'continuous' }
    : undefined;
}
