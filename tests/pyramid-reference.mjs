import { DataUtils } from 'three/webgpu';

/** Decodes RGBA16F captures, including the backend's padded rows. */
export async function readRgba16(renderer, target, attachment = 0) {
  const { width, height } = target;
  const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, attachment);
  const stride = Math.ceil((width * 8) / 256) * 128;
  return Float32Array.from({ length: width * height * 4 }, (_, i) =>
    DataUtils.fromHalfFloat(data[Math.floor(i / (width * 4)) * stride + (i % (width * 4))]),
  );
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

/** Reference for one production frame, with FP16 writes at each target boundary. */
export function pyramidReference(mask, width, height, parameters) {
  const source = condition(sourceField(mask, width, height), parameters);
  const m1 = downsample(
    source,
    Math.max(1, Math.floor(width / 2)),
    Math.max(1, Math.floor(height / 2)),
    (u, v, c) => sample(source, u, v, c),
  );
  const m2 = downsample(
    m1,
    Math.max(1, Math.floor(width / 4)),
    Math.max(1, Math.floor(height / 4)),
    (u, v, c) => sample(m1, u, v, c),
  );
  const near = tentGrid(m1);
  // Keep this convolution in double precision until the residual's FP16 write.
  const farSource = grid(m2.width, m2.height);
  for (let y = 0; y < m2.height; y++) {
    for (let x = 0; x < m2.width; x++) {
      for (let c = 0; c < 2; c++) {
        let value = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            value += (at(m2, x + dx, y + dy, c) * (2 - Math.abs(dx)) * (2 - Math.abs(dy))) / 16;
          }
        }
        farSource.data[(y * m2.width + x) * 2 + c] = value;
      }
    }
  }
  const residual = fill(
    grid(m1.width, m1.height),
    (x, y, c) =>
      sample(farSource, (x + 0.5) / m1.width, (y + 0.5) / m1.height, c) - at(m1, x, y, c),
  );
  return { coverage: combine(source, parameters, near, residual), near, residual };
}

function sourceField(mask, width, height) {
  const source = grid(width, height);
  source.data = Float64Array.from(
    { length: width * height * 2 },
    (_, i) => mask[Math.floor(i / 2) * 4 + (i % 2)],
  );
  return source;
}

/** Direct 25-texel convolution, independent of the shader's paired bilinear reads. */
function condition(source, { maskSmoothing, thresholdLow: low, thresholdHigh: high }) {
  const weights = [1, 1, 2, 1, 1];
  return fill(grid(source.width, source.height), (x, y, c) => {
    let blurred = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        blurred += (at(source, x + dx, y + dy, c) * weights[dx + 2] * weights[dy + 2]) / 36;
      }
    }
    const raw = at(source, x, y, c);
    const t = clamp((raw + (blurred - raw) * maskSmoothing - low) / (high - low), 0, 1);
    return t * t * (3 - 2 * t);
  });
}

/** Separately checks final reconstruction, without amplifying earlier sampler rounding errors. */
export function pyramidCompositeReference(mask, width, height, parameters, auxiliary) {
  const near = grid(Math.max(1, Math.floor(width / 2)), Math.max(1, Math.floor(height / 2)));
  const residual = grid(near.width, near.height);
  for (let i = 0; i < near.data.length; i++) {
    near.data[i] = auxiliary[Math.floor(i / 2) * 4 + (i % 2)];
    residual.data[i] = auxiliary[Math.floor(i / 2) * 4 + (i % 2) + 2];
  }
  return combine(
    condition(sourceField(mask, width, height), parameters),
    parameters,
    near,
    residual,
  );
}

function combine(source, parameters, near, residual) {
  const { width, height } = source;
  const { coreRadius: radius, coreGain, nearWeight, farWeight } = parameters;
  const conditioned = (u, v, c) => sample(source, u, v, c);
  const result = new Float64Array(width * height * 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const v = (y + 0.5) / height;
      for (let c = 0; c < 2; c++) {
        const center = conditioned(u, v, c);
        const ring =
          (conditioned(u - radius / width, v, c) +
            conditioned(u + radius / width, v, c) +
            conditioned(u, v - radius / height, c) +
            conditioned(u, v + radius / height, c)) /
          4;
        const core = Math.max(0, ring - center) * coreGain;
        const n = Math.max(0, sample(near, u, v, c) - center) * nearWeight;
        const f = Math.max(0, sample(residual, u, v, c)) * farWeight;
        result[(y * width + x) * 2 + c] = clamp((core + n + f) * (1 - center), 0, 1);
      }
    }
  }
  return result;
}
