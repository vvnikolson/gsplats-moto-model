import * as THREE from 'three/webgpu';
import {
  Fn,
  atan,
  exp,
  float,
  fwidth,
  max,
  min,
  mix,
  positionLocal,
  select,
  smoothstep,
  uniform,
  vec2,
  vec4,
} from 'three/tsl';

type StudioFloor = THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicNodeMaterial>;

/** Builds an opaque CAD floor mesh from world-space contacts and the scene clear color. */
export function createStudioFloor(
  [front, rear, stand]: readonly [
    frontWheel: THREE.Vector3,
    rearWheel: THREE.Vector3,
    sideStand: THREE.Vector3,
  ],
  background: THREE.Color,
): StudioFloor {
  const axis = new THREE.Vector2(front.x - rear.x, front.z - rear.z);
  const wheelSpan = axis.length();
  if (
    [front, rear, stand].some(
      ({ x, y, z }) => ![x, y, z].every(Number.isFinite) || Math.abs(y) > 0.01,
    ) ||
    !Number.isFinite(wheelSpan) ||
    wheelSpan < 1e-6
  ) {
    throw new RangeError('Studio contacts must be finite and level, with distinct wheels.');
  }
  axis.divideScalar(wheelSpan);
  const center = front.clone().lerp(rear, 0.5);
  const standX = stand.x - center.x;
  const standZ = stand.z - center.z;
  const standLocal = vec2(standX * axis.x + standZ * axis.y, standX * axis.y - standZ * axis.x);
  const halfSpan = wheelSpan / 2;

  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.FrontSide, depthWrite: false });
  material.name = 'Studio floor';
  const backgroundColor = uniform(background);
  const litFloor = uniform(new THREE.Color(0x16181e));
  const outerFloor = uniform(new THREE.Color(0x101114));
  const marks = uniform(new THREE.Color(0x464c57));
  const shadowColor = uniform(new THREE.Color(0x060708));

  material.colorNode = Fn(() => {
    const point = positionLocal.xy;
    const radius = point.length().toVar();
    const stroke = (distance: THREE.Node<'float'>, pixel: THREE.Node<'float'>, width: number) => {
      const halfPixel = max(pixel.mul(0.5), 0.00005);
      // Integrate the stroke over one pixel and cap its screen width in close-ups.
      const halfStroke = min(width / 2, halfPixel.mul(1.35));
      const start = max(distance.sub(halfPixel), halfStroke.negate());
      const end = min(distance.add(halfPixel), halfStroke);
      return end.sub(start).div(halfPixel.mul(2)).saturate();
    };
    const distanceFromMark = (value: THREE.Node<'float'>, step: number) =>
      value.div(step).add(0.5).fract().sub(0.5).abs().mul(step);

    const rings = stroke(distanceFromMark(radius, 0.5), fwidth(radius), 0.01).mul(
      smoothstep(0.2, 0.3, radius),
    );
    const axes = max(
      stroke(point.x.abs(), fwidth(point.x), 0.014),
      stroke(point.y.abs(), fwidth(point.y), 0.014),
    );

    // The angle wraps at ±π. Measure pixel size on the plane so that seam has no derivative jump.
    const angle = atan(point.y, select(radius.greaterThan(0.1), point.x, float(1)));
    const arcPixel = fwidth(point).length().toVar();
    const tick = (step: number, innerRadius: number, outerRadius: number, width: number) => {
      const arcStep = radius.mul(step);
      const legible = float(1).sub(smoothstep(arcStep.mul(0.5), max(arcStep, 0.0001), arcPixel));
      return stroke(distanceFromMark(angle, step).mul(radius), arcPixel, width)
        .mul(smoothstep(innerRadius, innerRadius + 0.04, radius))
        .mul(float(1).sub(smoothstep(outerRadius - 0.04, outerRadius, radius)))
        .mul(legible);
    };
    const ticks = max(
      tick(Math.PI / 12, 2.12, 2.4, 0.013).mul(0.34),
      tick(Math.PI / 4, 1.87, 2.45, 0.017).mul(0.55),
    );
    const grid = max(rings.mul(0.26), max(axes.mul(0.43), ticks));

    const shadow = (at: THREE.Node<'vec2'>, length: number, width: number, strength: number) => {
      const offset = point.sub(at).div(vec2(length, width));
      return exp(offset.dot(offset).mul(-2)).mul(strength);
    };
    const light = shadow(vec2(0), halfSpan + 0.32, 0.53, 0.48)
      .oneMinus()
      .mul(shadow(vec2(halfSpan, 0), 0.22, 0.16, 0.8).oneMinus())
      .mul(shadow(vec2(-halfSpan, 0), 0.22, 0.19, 0.9).oneMinus())
      .mul(shadow(standLocal, 0.11, 0.09, 0.78).oneMinus());
    const surface = mix(litFloor, outerFloor, smoothstep(0.35, 2.1, radius));
    const marked = mix(surface, marks, grid.mul(light));
    const fade = smoothstep(2.5, 3.5, radius).oneMinus();
    // The opaque draw runs before splats and keeps the cleared mask values.
    // Mixing here gives an exact match to the clear color at the rim.
    return vec4(mix(backgroundColor, mix(shadowColor, marked, light), fade), 1);
  })();

  const floor = new THREE.Mesh(new THREE.CircleGeometry(3.5, 96), material);
  floor.position.set(center.x, 0, center.z);
  floor.rotation.set(-Math.PI / 2, 0, Math.atan2(-axis.y, axis.x));
  return floor;
}
