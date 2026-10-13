import * as THREE from 'three/webgpu';

import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SPZLoader } from 'three/addons/loaders/SPZLoader.js';
import { GaussianSplat } from 'three/addons/objects/GaussianSplat.js';

/** Viewer options. Canvas size comes from `container`; the viewer does not invent it. */
export interface SplatViewerOptions {
  /** Host element. Its `clientWidth` / `clientHeight` must come from layout, not from the canvas. */
  container: HTMLElement;
  /** Camera position before the model loads. After `loadModel` the camera frames the bounding sphere. */
  initialCameraPosition?: THREE.Vector3;
}

/** Gaussian splat viewer on WebGPU. */
export class SplatViewer {
  #container: HTMLElement;
  #scene: THREE.Scene;
  #camera: THREE.PerspectiveCamera;
  #renderer: THREE.Renderer;
  #controls: OrbitControls;

  #splats: GaussianSplat | null = null;
  #cachedSphere: THREE.Sphere = new THREE.Sphere();

  #resizeObserver: ResizeObserver;
  #isDisposed: boolean = false;
  #abortController: AbortController | null = null;

  constructor(options: SplatViewerOptions) {
    this.#container = options.container;

    this.#scene = new THREE.Scene();
    this.#camera = new THREE.PerspectiveCamera(50, 1, 0.01, 100);
    this.#camera.position.set(0, 0.35, 3.2);

    if (options.initialCameraPosition) {
      this.#camera.position.copy(options.initialCameraPosition);
    }

    this.#renderer = new THREE.WebGPURenderer({ antialias: false });
    this.#renderer.setPixelRatio(window.devicePixelRatio);
    this.#container.appendChild(this.#renderer.domElement);
    this.#applySize();

    this.#controls = new OrbitControls(this.#camera, this.#renderer.domElement);
    // With damping the camera eases inside update(), so call it every frame.
    this.#controls.enableDamping = true;

    this.#resizeObserver = new ResizeObserver(() => this.#onResize());
    this.#resizeObserver.observe(this.#container);
  }

  /** Starts WebGPU and the frame loop. */
  async init(): Promise<void> {
    await this.#renderer.init();

    // init() may resolve after the viewer was already disposed.
    if (this.#isDisposed) return;

    void this.#renderer.setAnimationLoop(this.#render);
  }

  /**
   * Loads an `.spz`. A new call drops the previous download.
   * `rotation` is applied before framing. Pass it when the file is not Y-up.
   */
  async loadModel(url: string, rotation?: THREE.Euler): Promise<void> {
    this.#abortController?.abort();
    this.#abortController = new AbortController();

    const loader = new SPZLoader();
    const signal = this.#abortController.signal;

    try {
      const splatData = await loader.loadAsync(url);

      // The loader ignores the signal, so cancellation is checked here.
      if (this.#isDisposed || signal.aborted) return;

      this.#cleanupSplats();

      this.#splats = new GaussianSplat(splatData);

      if (rotation) this.#splats.rotation.copy(rotation);

      this.#scene.add(this.#splats);

      this.#fitCameraToSplats(this.#splats);
    } catch (error: unknown) {
      if (!signal.aborted) {
        throw error;
      }
    }
  }

  #fitCameraToSplats(splats: GaussianSplat): void {
    splats.updateWorldMatrix(true, false);

    const geomSphere = splats.splatGeometry.boundingSphere;

    if (!geomSphere) return;

    this.#cachedSphere.copy(geomSphere).applyMatrix4(splats.matrixWorld);

    const radius = Math.max(this.#cachedSphere.radius, 0.01);
    const halfFovRad = THREE.MathUtils.degToRad(this.#camera.fov / 2);
    // sin, not tan: place the camera so the sphere touches the view cone, not a plane in front of it.
    const distance = radius / Math.sin(halfFovRad);

    this.#controls.minDistance = radius * 1.1;
    this.#controls.maxDistance = radius * 8;
    this.#controls.target.copy(this.#cachedSphere.center);

    this.#camera.position
      .set(0, 0.2, 1)
      .normalize()
      .multiplyScalar(distance * 1.15)
      .add(this.#cachedSphere.center);

    this.#camera.near = Math.max(distance / 1000, 0.001);
    this.#camera.far = Math.max(distance * 10, 10);
    this.#camera.updateProjectionMatrix();
    this.#controls.update();
  }

  #applySize(): void {
    const width = this.#container.clientWidth;
    const height = this.#container.clientHeight;

    // Never write a zero size into the canvas. A 1px fallback becomes the host height and sticks.
    if (width === 0 || height === 0) return;

    this.#camera.aspect = width / height;
    this.#camera.updateProjectionMatrix();
    this.#renderer.setSize(width, height);
  }

  #onResize = (): void => {
    if (this.#isDisposed) return;

    this.#applySize();
  };

  #render = (): void => {
    if (this.#isDisposed) return;

    this.#controls.update();
    // splat sorts in onBeforeRender
    // so do not need to call sort again manually
    this.#renderer.render(this.#scene, this.#camera);
  };

  /** Stops the frame loop and releases GPU resources */
  dispose(): void {
    this.#isDisposed = true;
    this.#abortController?.abort();

    this.#resizeObserver.disconnect();
    void this.#renderer.setAnimationLoop(null);

    this.#cleanupSplats();
    this.#controls.dispose();
    void this.#renderer.dispose();

    if (this.#renderer.domElement.parentElement) {
      this.#renderer.domElement.remove();
    }
  }

  #cleanupSplats(): void {
    if (this.#splats) {
      this.#scene.remove(this.#splats);
      this.#splats.dispose();
      this.#splats = null;
    }
  }
}
