/** Public numerical kernels. Implementations import each other directly. */
export { BoxCoverageProjector } from './box-projection.ts';
export { createFlightSample, CameraFlight } from './camera-flight.ts';
export type {
  PolarLimits,
  OrbitCoordinates,
  FlightPose,
  FlightSample,
  CameraFlightOptions,
} from './camera-flight.ts';
export { pyramidLevelSize } from './geometry.ts';
export type { Point3, Bounds3, Ray3 } from './geometry.ts';
export { PIN_CORNER_RADIUS, SpatialPinLayout } from './pin-solver.ts';
export type { SpatialPinViewport, PinSolverParameters, SpatialPinGeometry } from './pin-solver.ts';
export { convexHull, clipPolygon } from './polygon.ts';
export type { Point2, Rectangle } from './polygon.ts';
export {
  GAUSSIAN_KERNEL_RADIUS,
  GAUSSIAN_COVARIANCE_FLOOR,
  rayBoxEntry,
  raySplatDistance,
} from './ray.ts';
export { partitionSplatIndices } from './spatial-partition.ts';
export { sampleSpatialRegions } from './spatial-sampling.ts';
export type { SpatialRegion } from './spatial-sampling.ts';
export { includeSplatBounds } from './splat-bounds.ts';
export { SplatBVH } from './splat-bvh.ts';
