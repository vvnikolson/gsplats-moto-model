import type { UnsubscribeFn } from '../contracts.ts';

/** One change signal; a failed listener must not prevent the remaining redraw requests. */
export function createChangeSignal() {
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void): UnsubscribeFn => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(): void {
      for (const listener of listeners) {
        try {
          listener();
        } catch (error: unknown) {
          reportError(error);
        }
      }
    },
  };
}
