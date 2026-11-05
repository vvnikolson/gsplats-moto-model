/** Engine-only composition entry. Projection and source implementations remain private. */
export { compileAnnotationSource } from './CompiledAnnotationSource.ts';
export { createAnnotationProjector } from './AnnotationSensor.ts';
export { AnnotationController } from './AnnotationController.ts';
export type {
  AnnotationObservation,
  AnnotationProjector,
  OwnedAnnotationProjector,
  AnnotationSourceData,
  AnnotationSourcePart,
} from './contracts.ts';
