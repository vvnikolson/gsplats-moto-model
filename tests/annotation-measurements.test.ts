import assert from 'node:assert/strict';
import { mock, test, type TestContext } from 'node:test';
import { computed, shallowRef, watch } from 'vue';

let mount: () => void;
let unmount: () => void;
mock.module('vue', {
  namedExports: {
    shallowRef,
    onMounted: (callback: () => void) => {
      mount = callback;
    },
    onBeforeUnmount: (callback: () => void) => {
      unmount = callback;
    },
  },
});
const { useAnnotationMeasurements } =
  await import('../src/ui/annotations/useAnnotationMeasurements.ts');

/** Runs the composable's real reactive contract with a controllable DOM observer. */
function setup(t: TestContext, count: number) {
  class LabelElement {}
  class Observer implements ResizeObserver {
    readonly nodes = new Set<Element>();
    readonly callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      observers.push(this);
    }
    observe(element: Element): void {
      this.nodes.add(element);
    }
    unobserve(element: Element): void {
      this.nodes.delete(element);
    }
    disconnect(): void {
      this.nodes.clear();
    }
    deliver(entries: ResizeObserverEntry[]): void {
      this.callback(entries, this);
    }
  }
  const observers: Observer[] = [];
  const globals = ['HTMLElement', 'ResizeObserver'] as const;
  const saved = globals.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: LabelElement });
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: Observer });
  const measurement = useAnnotationMeasurements<string>();
  const teardown = unmount;
  t.after(() => {
    teardown();
    for (let index = 0; index < globals.length; index++) {
      const descriptor = saved[index];
      if (descriptor) {
        Object.defineProperty(globalThis, globals[index]!, descriptor);
      } else {
        Reflect.deleteProperty(globalThis, globals[index]!);
      }
    }
  });
  const keys = Array.from({ length: count }, (_, index) => String(index));
  const refs = keys.map((key) => measurement.bind(key));
  const nodes = refs.map((bind) => {
    const node = Object.create(LabelElement.prototype) as HTMLElement;
    bind(node);
    return node;
  });
  mount();
  const entry = (target: Element, width = 100): ResizeObserverEntry => ({
    target,
    borderBoxSize: [{ inlineSize: width, blockSize: 32 }],
    contentBoxSize: [],
    devicePixelContentBoxSize: [],
    contentRect: {
      x: 0,
      y: 0,
      width,
      height: 32,
      top: 0,
      left: 0,
      right: width,
      bottom: 32,
      toJSON: () => ({ width, height: 32 }),
    },
  });
  return {
    measurement,
    observer: observers[0]!,
    keys,
    refs,
    nodes,
    entry,
    teardown,
    node: () => Object.create(LabelElement.prototype) as HTMLElement,
  };
}

void test('partial removal and measurements publish once without a new resize delivery for each removal', async (t) => {
  const { measurement, observer, keys, refs, nodes, entry } = setup(t, 50);
  observer.deliver(nodes.map((node) => entry(node)));
  await Promise.resolve();
  const previous = measurement.widths.value;
  const parts = shallowRef(keys.slice(40));
  const sizes = computed(() => parts.value.map((key) => measurement.widths.value.get(key)));
  let updates = 0;
  const stop = watch(
    sizes,
    () => {
      updates++;
    },
    { flush: 'sync' },
  );
  t.after(stop);
  for (const bind of refs.slice(0, 40)) {
    bind(null);
  }
  observer.deliver([entry(nodes[40]!, 120)]);
  assert.equal(updates, 0, 'ref cleanup must not synchronously publish each deletion');
  await Promise.resolve();
  assert.equal(updates, 1);
  assert.equal(measurement.widths.value.size, 10);
  assert.equal(measurement.widths.value.get('40'), 120);
  assert.equal(previous.size, 50, 'the published snapshot must not be mutated');
  assert.equal(observer.nodes.size, 10);
});

void test('removing all labels clears widths even when the observer never delivers again', async (t) => {
  const { measurement, observer, refs, nodes, entry } = setup(t, 3);
  observer.deliver(nodes.map((node) => entry(node)));
  await Promise.resolve();
  for (const bind of refs) {
    bind(null);
  }
  await Promise.resolve();
  assert.equal(measurement.widths.value.size, 0);
  assert.equal(observer.nodes.size, 0);
});

void test('reinserted keys reject old callbacks and wait for their own measurement', async (t) => {
  const { measurement, observer, refs, nodes, entry, node } = setup(t, 1);
  observer.deliver([entry(nodes[0]!, 100)]);
  await Promise.resolve();
  refs[0]!(null);
  const replacement = node();
  measurement.bind('0')(replacement);
  refs[0]!(null);
  observer.deliver([entry(nodes[0]!, 999)]);
  await Promise.resolve();
  assert.equal(measurement.widths.value.has('0'), false);
  assert.equal(observer.nodes.has(replacement), true);
  observer.deliver([entry(replacement, 80)]);
  await Promise.resolve();
  assert.equal(measurement.widths.value.get('0'), 80);
});

void test('unmount cancels pending width publication and ignores late observer callbacks', async (t) => {
  const { measurement, observer, nodes, entry, teardown } = setup(t, 1);
  const previous = measurement.widths.value;
  observer.deliver([entry(nodes[0]!, 100)]);
  teardown();
  observer.deliver([entry(nodes[0]!, 999)]);
  await Promise.resolve();
  assert.equal(measurement.widths.value, previous);
  assert.equal(observer.nodes.size, 0);
});
