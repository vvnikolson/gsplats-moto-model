import { createVaporApp } from 'vue';
import { ColorManagement, SRGBColorSpace } from 'three/webgpu';
import './style.css';
import App from './App.vue';

// GaussianSplat evaluates and blends its source colors in sRGB space.
ColorManagement.workingColorSpace = SRGBColorSpace;

createVaporApp(App).mount('#app');
