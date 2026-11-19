/** One change signal; a failed listener must not prevent the remaining redraw requests. */
export function createChangeSignal(onError: (error: unknown) => void) {
  const listeners = new Set<() => void>();
  return {
    clear: (): void => listeners.clear(),
    subscribe: (listener: () => void): (() => void) => {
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
          onError(error);
        }
      }
    },
  };
}
