<template>
  <div ref="containerRef"></div>
</template>

<script setup vapor lang="ts">
import * as THREE from 'three/webgpu';
import { onMounted, useTemplateRef, onUnmounted } from 'vue';

import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { SPZLoader } from 'three/addons/loaders/SPZLoader.js';
import { GaussianSplat } from 'three/addons/objects/GaussianSplat.js';

import LION_SPZ_MODEL_URL from '/models/lion.v3.spz?url';

const containerRef = useTemplateRef<HTMLDivElement | null>('containerRef');

let scene: THREE.Scene | null = null;
let camera: THREE.PerspectiveCamera | null = null;
let renderer: THREE.Renderer | null = null;
let controls: OrbitControls | null = null;

let splats: GaussianSplat | null = null;

const metaData = {
  name: 'Lion (SPZ)',
  rotation: new THREE.Euler(Math.PI, 0, 0),
  cameraPosition: new THREE.Vector3(0, 0.2, 1),
};

async function init() {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.01, 100);
  camera.position.set(0, 0.35, 3.2);

  renderer = new THREE.WebGPURenderer();
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  containerRef.value?.appendChild(renderer.domElement);

  await renderer.init();

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.minDistance = 1.2;
  controls.maxDistance = 8;
  controls.target.set(0, 0, 0);
  controls.update();

  renderer.setAnimationLoop(animate);

  loadModel();
}

async function loadModel() {
  const loader = new SPZLoader();
  const splatData = await loader.loadAsync(LION_SPZ_MODEL_URL);
  splats = new GaussianSplat(splatData);

  splats.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1);
  fitCameraToSplats(splats);

  scene?.add(splats);
}

function getWorldBoundingSphere(mesh: GaussianSplat) {
  mesh.updateWorldMatrix(true, false);

  return mesh.splatGeometry.boundingSphere.clone().applyMatrix4(mesh.matrixWorld);
}

function fitCameraToSplats(mesh: GaussianSplat) {
  const sphere = getWorldBoundingSphere(mesh);
  const radius = Math.max(sphere.radius, 0.01);
  const distance = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov) * 0.5);

  controls.minDistance = radius * 1.1;
  controls.maxDistance = radius * 8;
  controls.target.copy(sphere.center);
  camera.position
    .copy(metaData.cameraPosition)
    .normalize()
    .multiplyScalar(distance * 1.15)
    .add(sphere.center);
  camera.near = Math.max(distance / 1000, 0.001);
  camera.far = Math.max(distance * 10, 10);

  camera.updateProjectionMatrix();
  controls.update();
}

function animate() {
  controls.update();

  if (splats) {
    splats.updateSort(renderer, camera);
  }

  renderer.render(scene, camera);
}

onMounted(() => {
  init();
});

onUnmounted(() => {
  renderer?.setAnimationLoop(null);
  splats?.dispose();
  controls?.dispose();
  camera?.dispose();
  scene?.dispose();
  renderer?.dispose();
});
</script>

<style scoped></style>
