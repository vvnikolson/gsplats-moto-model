import { DataUtils, RGFormat, RedFormat } from 'three/webgpu';

/** Expands tightly packed R/RG/RGBA16F readback into RGBA floats. */
export async function readRgba16(renderer, target, attachment = 0) {
  const { width, height } = target;
  const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, attachment);
  const format = target.textures[attachment].format;
  const channels = format === RGFormat ? 2 : format === RedFormat ? 1 : 4;
  if (data.length !== width * height * channels) {
    throw new Error(
      `Expected tightly packed ${width}×${height} readback with ${channels} channels.`,
    );
  }
  return Float32Array.from({ length: width * height * 4 }, (_, i) => {
    const channel = i % 4;
    if (channel >= channels) {
      return channel === 3 ? 1 : 0;
    }
    return DataUtils.fromHalfFloat(data[Math.floor(i / 4) * channels + channel]);
  });
}

// D3D float render-target conversion truncates; a direct 0.6 write reads back as 0.599609375.
// Keep that write boundary in the reference rather than accumulating ideal double precision.
const half = (value) => DataUtils.fromHalfFloat(DataUtils.toHalfFloat(value));
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function grid(width, height) {
  return { width, height, data: new Float64Array(width * height * 2) };
}

function at(field, x, y, channel) {
  return field.data[
    (clamp(y, 0, field.height - 1) * field.width + clamp(x, 0, field.width - 1)) * 2 + channel
  ];
}

function sample(field, u, v, channel) {
  const x = u * field.width - 0.5;
  const y = v * field.height - 0.5;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const tx = x - ix;
  const ty = y - iy;
  return (
    (at(field, ix, iy, channel) * (1 - tx) + at(field, ix + 1, iy, channel) * tx) * (1 - ty) +
    (at(field, ix, iy + 1, channel) * (1 - tx) + at(field, ix + 1, iy + 1, channel) * tx) * ty
  );
}

function fill(field, read) {
  for (let y = 0; y < field.height; y++) {
    for (let x = 0; x < field.width; x++) {
      for (let c = 0; c < 2; c++) {
        field.data[(y * field.width + x) * 2 + c] = half(read(x, y, c));
      }
    }
  }
  return field;
}

/** Independent five-overlapping-box construction of the downsample kernel. */
function downsample(source, width, height, read) {
  return fill(grid(width, height), (x, y, c) => {
    const u = (x + 0.5) / width;
    const v = (y + 0.5) / height;
    let sum = 0;
    for (const dx of [-1, 1]) {
      for (const dy of [-1, 1]) {
        sum += read(u + dx / source.width, v + dy / source.height, c) / 8;
        for (const bx of [-1, 1]) {
          for (const by of [-1, 1]) {
            sum += read(u + (bx + dx) / source.width, v + (by + dy) / source.height, c) / 32;
          }
        }
      }
    }
    return sum;
  });
}

/** Direct discrete convolution; does not use the production four-fetch optimization. */
function tentGrid(source) {
  return fill(grid(source.width, source.height), (x, y, c) => {
    let sum = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        sum += (at(source, x + dx, y + dy, c) * (2 - Math.abs(dx)) * (2 - Math.abs(dy))) / 16;
      }
    }
    return sum;
  });
}

/** CPU fields retain each FP16 write; full and visible follow identical positive kernels. */
export function pyramidReference(mask, width, height, parameters, visibleMask = mask) {
  const { full: source, visible } = conditionedFields(mask, visibleMask, width, height, parameters);
  const fullLevels = levels(source);
  const visibleLevels = levels(visible);
  return {
    ...combine(source, visible, parameters, fullLevels, visibleLevels),
    near: fullLevels.near,
    far: fullLevels.far,
  };
}

function levels(source) {
  const m1 = downsample(
    source,
    Math.max(1, Math.floor(source.width / 2)),
    Math.max(1, Math.floor(source.height / 2)),
    (u, v, c) => sample(source, u, v, c),
  );
  const m2 = downsample(
    m1,
    Math.max(1, Math.floor(source.width / 4)),
    Math.max(1, Math.floor(source.height / 4)),
    (u, v, c) => sample(m1, u, v, c),
  );
  const near = tentGrid(m1);
  // Do not round the quarter-size tent before reconstructing it onto the half-size grid.
  const tent = grid(m2.width, m2.height);
  for (let y = 0; y < m2.height; y++) {
    for (let x = 0; x < m2.width; x++) {
      for (let c = 0; c < 2; c++) {
        let value = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            value += (at(m2, x + dx, y + dy, c) * (2 - Math.abs(dx)) * (2 - Math.abs(dy))) / 16;
          }
        }
        tent.data[(y * m2.width + x) * 2 + c] = value;
      }
    }
  }
  const far = fill(grid(m1.width, m1.height), (x, y, c) =>
    sample(tent, (x + 0.5) / m1.width, (y + 0.5) / m1.height, c),
  );
  return { m1, near, far };
}

function ratio(visible, full) {
  return clamp(visible / (full > 0 ? full : 1), 0, 1);
}

/** Direct convolution without an intermediate FP16 write. */
function spatialField(source, smoothing) {
  const result = grid(source.width, source.height);
  const weights = [1, 1, 2, 1, 1];
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      for (let c = 0; c < 2; c++) {
        let blurred = 0;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            blurred += (at(source, x + dx, y + dy, c) * weights[dx + 2] * weights[dy + 2]) / 36;
          }
        }
        const raw = at(source, x, y, c);
        result.data[(y * source.width + x) * 2 + c] = raw + (blurred - raw) * smoothing;
      }
    }
  }
  return result;
}

function sourceField(mask, width, height) {
  const source = grid(width, height);
  source.data = Float64Array.from(
    { length: width * height * 2 },
    (_, i) => mask[Math.floor(i / 2) * 4 + (i % 2)],
  );
  return source;
}

/** One conditioning boundary for both CPU references; keep the visible field below full. */
function conditionedFields(mask, visibleMask, width, height, parameters) {
  const fs = spatialField(sourceField(mask, width, height), parameters.maskSmoothing);
  const vs = spatialField(sourceField(visibleMask, width, height), parameters.maskSmoothing);
  const full = fill(grid(width, height), (x, y, c) => {
    const t = clamp(
      (at(fs, x, y, c) - parameters.thresholdLow) /
        (parameters.thresholdHigh - parameters.thresholdLow),
      0,
      1,
    );
    return t * t * (3 - 2 * t);
  });
  const visible = fill(
    grid(width, height),
    (x, y, c) => at(full, x, y, c) * ratio(at(vs, x, y, c), at(fs, x, y, c)),
  );
  return { full, visible };
}

/** Check final math against captured fields, without amplifying upstream interpolation error. */
export function pyramidCompositeReference(
  mask,
  width,
  height,
  parameters,
  near,
  far,
  m1,
  visibleMask = mask,
) {
  const { full: source, visible } = conditionedFields(mask, visibleMask, width, height, parameters);
  const extract = (rgba, channel) => {
    const field = grid(Math.max(1, Math.floor(width / 2)), Math.max(1, Math.floor(height / 2)));
    field.data = Float64Array.from(
      field.data,
      (_, i) => rgba[Math.floor(i / 2) * 4 + (i % 2) + channel],
    );
    return field;
  };
  return combine(
    source,
    visible,
    parameters,
    { near: extract(near, 0), far: extract(far, 0), m1: extract(m1, 0) },
    { near: extract(near, 2), far: extract(far, 2), m1: extract(m1, 2) },
  );
}

function combine(source, visibleSource, parameters, full, visible) {
  const { width, height } = source;
  const { coreRadius: radius, coreGain, nearWeight, farWeight } = parameters;
  const coverage = new Float64Array(width * height * 2);
  const visibility = new Float64Array(coverage.length);
  const ringAt = (field, u, v, c) =>
    (sample(field, u - radius / width, v, c) +
      sample(field, u + radius / width, v, c) +
      sample(field, u, v - radius / height, c) +
      sample(field, u, v + radius / height, c)) /
    4;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 2; c++) {
        const u = (x + 0.5) / width,
          v = (y + 0.5) / height;
        const center = sample(source, u, v, c);
        const ring = ringAt(source, u, v, c);
        const near = sample(full.near, u, v, c),
          far = sample(full.far, u, v, c);
        const core = Math.max(0, ring - center) * coreGain;
        const n = Math.max(0, near - center) * nearWeight;
        const f = Math.max(0, far - sample(full.m1, u, v, c)) * farWeight;
        const total = core + n + f;
        const weighted =
          core * ratio(ringAt(visibleSource, u, v, c), ring) +
          n * ratio(sample(visible.near, u, v, c), near) +
          f * ratio(sample(visible.far, u, v, c), far);
        const i = (y * width + x) * 2 + c;
        coverage[i] = clamp(total * (1 - center), 0, 1);
        visibility[i] = ratio(weighted, total);
      }
    }
  }
  return { coverage, visibility };
}
