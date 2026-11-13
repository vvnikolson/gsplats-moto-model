export function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}
export const frame = () => new Promise(requestAnimationFrame);
export async function waitFor(condition, message) {
  const deadline = performance.now() + 30000;
  while (!condition()) {
    check(performance.now() < deadline, message);
    await frame();
  }
}
export function verifyLeaders(host, snapshot) {
  const origin = host.getBoundingClientRect();
  let checked = 0;
  for (const root of host.querySelectorAll('.spatial-pin')) {
    const button = root.querySelector('button:not(:disabled)');
    if (!button) {
      continue;
    }
    const observed = snapshot.parts
      .find((part) => part.partKey === root.dataset.part)
      ?.regions.find((region) => region.regionId === Number(root.dataset.region));
    check(observed, 'Rendered region is absent from the current raw snapshot.');
    const transform = new DOMMatrix(root.style.transform);
    check(
      Math.abs(transform.m41 - observed.u * host.clientWidth) < 0.01 &&
        Math.abs(transform.m42 - observed.v * host.clientHeight) < 0.01,
      'Anchor differs from the rendered camera.',
    );
    const line = root.querySelector('line');
    const lx = line.x2.baseVal.value,
      ly = line.y2.baseVal.value;
    const length = Math.hypot(lx, ly);
    check(length >= 7.99999 && length <= 120.00001, 'Line is outside its visible length limits.');
    const x = origin.left + transform.m41 + lx,
      y = origin.top + transform.m42 + ly;
    const rect = button.getBoundingClientRect();
    check(
      x >= rect.left - 1 && x <= rect.right + 1 && y >= rect.top - 1 && y <= rect.bottom + 1,
      'Leader misses its scaled capsule: ' +
        JSON.stringify({
          key: root.dataset.part,
          x,
          y,
          rect: rect.toJSON(),
          offset: root.querySelector('.pin-offset').style.transform,
        }),
    );
    check(
      Math.min(
        Math.abs(x - rect.left),
        Math.abs(x - rect.right),
        Math.abs(y - rect.top),
        Math.abs(y - rect.bottom),
      ) <= 7,
      'Leader ends inside the label: ' +
        JSON.stringify({ key: root.dataset.part, lx, ly, x, y, rect: rect.toJSON() }),
    );
    checked++;
  }
  return checked;
}
