import { pyramidReference, readRgba16 } from './pyramid-reference.mjs';
function check(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

/** Checks fractional contour coverage against CPU quad derivatives of the actual mask. */
export async function checkComposite(renderer, target, composite, parameters = {}) {
  const { radius = 0, threshold = 0.55, color: outlineColor = [0, 1, 1, 1] } = parameters;
  const { width, height } = target;
  const color = await readRgba16(renderer, target);
  const mask = await readRgba16(renderer, target, 2);
  const visible = await readRgba16(renderer, target, 1);
  const screen = await readRgba16(renderer, composite);
  const hiddenOpacity = parameters.hiddenOpacity ?? 0.35;
  if ('coreRadius' in parameters) {
    const reference = pyramidReference(mask, width, height, parameters, visible);
    const expected = reference.coverage;
    let edges = 0;
    let partialEdges = 0;
    let error = 0;
    for (let pixel = 0; pixel < width * height; pixel++) {
      const coverage = Math.max(
        ...[0, 1].map((c) => {
          const i = pixel * 2 + c;
          return expected[i] * (hiddenOpacity + (1 - hiddenOpacity) * reference.visibility[i]);
        }),
      );
      edges += Number(coverage > 0.001);
      partialEdges += Number(coverage > 0.001 && coverage < 0.999);
      for (let c = 0; c < 4; c++) {
        const i = pixel * 4 + c;
        error = Math.max(
          error,
          Math.abs(screen[i] - (color[i] + (outlineColor[c] - color[i]) * coverage)),
        );
      }
    }
    // The spatial mask adds one FP16 write before the core samples its boundary.
    check(error < 0.003, `Splat DoG composite mismatch: ${error}.`);
    return { edges, partialEdges, pixels: width * height, error };
  }
  const fields = [0, 1].map(
    (channel) => (x, y) =>
      mask[
        (Math.max(0, Math.min(height - 1, y)) * width + Math.max(0, Math.min(width - 1, x))) * 4 +
          channel
      ],
  );
  // Include helper lanes for derivatives at odd image dimensions. In the vertical
  // pass, an out-of-range X reads the last stored horizontal texel.
  const supportVisibility = new Float32Array(width * height * 2);
  const offsets = Array.from({ length: radius * 2 + 1 }, (_, i) => i - radius).sort(
    (a, b) => Math.abs(a) - Math.abs(b) || a - b,
  );
  const expandedFields = fields.map((field, channel) => {
    const expandedValues = new Float32Array((width + 1) * (height + 1));
    for (let y = 0; y <= height; y++) {
      for (let x = 0; x <= width; x++) {
        let expanded = 0;
        let winnerVisible = 0;
        const consider = (sx, sy) => {
          const full = field(sx, sy);
          if (full > expanded) {
            expanded = full;
            const px = Math.max(0, Math.min(width - 1, sx));
            const py = Math.max(0, Math.min(height - 1, sy));
            winnerVisible = visible[(py * width + px) * 4 + channel];
          }
        };
        if (radius === 0) {
          for (const [dx, dy] of [
            [0, 0],
            [0, 1],
            [0, -1],
            [-1, 0],
            [1, 0],
          ]) {
            consider(x + dx, y + dy);
          }
        } else {
          const column = Math.min(width - 1, x);
          // Brute-force square oracle: ties prefer closest row, then closest column.
          // Negative offsets win equal distances; this is not Euclidean distance.
          for (const dy of offsets) {
            for (const dx of offsets) {
              consider(column + dx, y + dy);
            }
          }
        }
        if (x < width && y < height) {
          supportVisibility[(y * width + x) * 2 + channel] =
            expanded > 0 ? Math.max(0, Math.min(1, winnerVisible / expanded)) : 0;
        }
        expandedValues[y * (width + 1) + x] = expanded;
      }
    }
    return (x, y) => expandedValues[y * (width + 1) + x];
  });
  // WGSL permits fine or coarse derivatives. A reference must match one consistent
  // quad policy across the whole capture, rather than choose per-pixel tolerances.
  const references = [];
  for (const dx of ['fine', 0, 1]) {
    for (const dy of ['fine', 0, 1]) {
      references.push({ dx, dy, error: 0, edges: 0, partialEdges: 0, mismatch: '' });
    }
  }
  const derivative = (field, x, y, reference) => {
    const quadX = x - (x % 2);
    const quadY = y - (y % 2);
    const row = reference.dx === 'fine' ? y : quadY + reference.dx;
    const column = reference.dy === 'fine' ? x : quadX + reference.dy;
    const dx = Math.abs(field(quadX + 1, row) - field(quadX, row));
    const dy = Math.abs(field(column, quadY + 1) - field(column, quadY));
    return dx + dy;
  };
  const coverage = (field, x, y, reference) => {
    const halfWidth = Math.max(derivative(field, x, y, reference), 1e-6) * 0.5;
    const t = Math.max(0, Math.min(1, (field(x, y) - (threshold - halfWidth)) / (2 * halfWidth)));
    return t * t * (3 - 2 * t);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      for (const reference of references) {
        const edge = Math.max(
          0,
          ...fields
            .slice(0, 2)
            .map(
              (field, channel) =>
                Math.max(
                  0,
                  Math.min(
                    1,
                    coverage(expandedFields[channel], x, y, reference) -
                      coverage(field, x, y, reference),
                  ),
                ) *
                (hiddenOpacity +
                  (1 - hiddenOpacity) * supportVisibility[(y * width + x) * 2 + channel]),
            ),
        );
        if (edge > 0.001) {
          reference.edges++;
          if (edge < 0.999) {
            reference.partialEdges++;
          }
        }
        for (let channel = 0; channel < 4; channel++) {
          const base = color[offset + channel];
          const expected = base + (outlineColor[channel] - base) * edge;
          const error = Math.abs(screen[offset + channel] - expected);
          check(Number.isFinite(error), 'Flat masks and zero derivatives must remain finite.');
          if (error > reference.error) {
            reference.error = error;
            reference.mismatch = `(${x}, ${y}), channel ${channel}: expected ${expected}, got ${screen[offset + channel]}`;
          }
        }
      }
    }
  }
  const best = references.reduce((a, b) => (a.error <= b.error ? a : b));
  check(best.error < 0.002, `Composite mismatch at ${best.mismatch}; error ${best.error}.`);
  return {
    edges: best.edges,
    partialEdges: best.partialEdges,
    pixels: width * height,
    error: best.error,
  };
}
