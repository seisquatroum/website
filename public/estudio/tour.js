import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const $ = (id) => document.getElementById(id);

const viewerBox = $('viewer-box');
const stage = $('tour-stage');
const canvas = $('tour-canvas');
const loadingOverlay = $('loading-overlay');
const loadingText = $('loading-text');
const loadingBar = $('loading-bar');

const presetButtons = Array.from(document.querySelectorAll('[data-preset]'));
const btnZoomIn = $('btn-zoom-in');
const btnZoomOut = $('btn-zoom-out');
const btnReset = $('btn-reset');
const btnFullscreen = $('btn-fullscreen');
const btnAutorotate = $('btn-autorotate');
const btnCutaway = $('btn-cutaway');

if (!document.fullscreenEnabled && !document.webkitFullscreenEnabled) {
  btnFullscreen.hidden = true;
}

let renderer;
const tr = (key) => window.StudioI18n?.t(key) ?? key;

try {
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance'
  });
} catch (err) {
  showLoadError(tr('webglError'));
  throw err;
}

renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 120);
camera.position.set(5.5, 4.2, 6.2);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.screenSpacePanning = true;
controls.minDistance = 0.35;
controls.maxDistance = 24;
controls.maxPolarAngle = Math.PI * 0.92;
controls.autoRotate = false;
controls.autoRotateSpeed = 0.8;

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

let modelRoot = null;
const modelMaterials = [];
let cutawayEnabled = true;
let activePreset = 'interior';
let modelMetrics = {
  radius: 5.5,
  height: 3.2
};

const PRESETS = {
  geral: () => ({
    position: new THREE.Vector3(
      0,
      modelMetrics.height * 0.62,
      modelMetrics.radius * 0.22
    ),
    target: new THREE.Vector3(
      0,
      modelMetrics.height * 0.25,
      -modelMetrics.radius * 0.18
    )
  }),
  interior: () => ({
    position: new THREE.Vector3(0, modelMetrics.height * 0.38, modelMetrics.radius * 0.18),
    target: new THREE.Vector3(0, modelMetrics.height * 0.36, -modelMetrics.radius * 0.18)
  }),
  topo: () => ({
    position: new THREE.Vector3(0, modelMetrics.radius * 1.75, 0.01),
    target: new THREE.Vector3(0, modelMetrics.height * 0.2, 0)
  })
};

let camAnim = null;

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function animateCamera(targetPos, targetLook, duration = 550) {
  camAnim = {
    startTime: performance.now(),
    duration,
    fromPos: camera.position.clone(),
    toPos: targetPos.clone(),
    fromTarget: controls.target.clone(),
    toTarget: targetLook.clone()
  };
}

function snapCamera(targetPos, targetLook) {
  camAnim = null;
  camera.position.copy(targetPos);
  controls.target.copy(targetLook);
  controls.update();
}

controls.addEventListener('start', () => {
  camAnim = null;
});

function setPreset(name, instant = false) {
  const builder = PRESETS[name] || PRESETS.geral;
  activePreset = name;
  for (const btn of presetButtons) {
    btn.setAttribute('aria-pressed', String(btn.dataset.preset === name));
  }
  const { position, target } = builder();
  if (instant) {
    snapCamera(position, target);
  } else {
    animateCamera(position, target);
  }
}

function zoomBy(factor) {
  const offset = camera.position.clone().sub(controls.target);
  const currentDist = Math.max(0.05, offset.length());
  const nextDist = THREE.MathUtils.clamp(
    currentDist * factor,
    controls.minDistance,
    controls.maxDistance
  );
  offset.setLength(nextDist);
  animateCamera(controls.target.clone().add(offset), controls.target.clone(), 260);
}

function applyMaterialSide() {
  const side = cutawayEnabled ? THREE.FrontSide : THREE.DoubleSide;
  for (const mat of modelMaterials) {
    mat.side = side;
    mat.needsUpdate = true;
  }
  btnCutaway.setAttribute('aria-pressed', String(cutawayEnabled));
}

function showLoadError(message) {
  loadingText.textContent = message;
  loadingText.classList.add('is-error');
  loadingBar.classList.remove('is-indeterminate');
  loadingBar.style.width = '100%';
  loadingOverlay.classList.remove('is-hidden');
}

function resizeRenderer() {
  const rect = stage.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
}

new ResizeObserver(resizeRenderer).observe(stage);
resizeRenderer();

// Load the optimized studio scan
const loader = new GLTFLoader();
loader.load(
  './studio-scan.glb',
  (gltf) => {
    modelRoot = gltf.scene;
    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

    modelRoot.traverse((obj) => {
      if (!obj.isMesh) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat) continue;
        if (mat.map) {
          mat.map.anisotropy = maxAniso;
          mat.map.colorSpace = THREE.SRGBColorSpace;
        }
        if (!modelMaterials.includes(mat)) {
          modelMaterials.push(mat);
        }
      }
    });

    scene.add(modelRoot);
    applyMaterialSide();

    const box = new THREE.Box3().setFromObject(modelRoot);
    const size = box.getSize(new THREE.Vector3());
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    modelMetrics = {
      radius: Math.max(3.5, Math.min(8.5, sphere.radius * 0.72)),
      height: Math.max(2.0, Math.min(5.0, size.y * 0.55))
    };

    setPreset('interior', true);
    loadingOverlay.classList.add('is-hidden');
  },
  (xhr) => {
    if (xhr.lengthComputable && xhr.total > 0) {
      const pct = Math.min(100, Math.round((xhr.loaded / xhr.total) * 100));
      loadingBar.classList.remove('is-indeterminate');
      loadingBar.style.width = `${pct}%`;
      loadingText.textContent = tr('loadingProgress').replace('{pct}', String(pct));
    } else {
      loadingBar.classList.add('is-indeterminate');
      loadingText.textContent = tr('loadingGeneric');
    }
  },
  (err) => {
    console.error('Erro ao carregar studio-scan.glb:', err);
    showLoadError(tr('loadError'));
  }
);

// UI bindings
for (const btn of presetButtons) {
  btn.addEventListener('click', () => setPreset(btn.dataset.preset));
}

btnZoomIn.addEventListener('click', () => zoomBy(0.78));
btnZoomOut.addEventListener('click', () => zoomBy(1.28));
btnReset.addEventListener('click', () => setPreset(activePreset));

btnAutorotate.addEventListener('click', () => {
  controls.autoRotate = !controls.autoRotate;
  btnAutorotate.setAttribute('aria-pressed', String(controls.autoRotate));
});

btnCutaway.addEventListener('click', () => {
  cutawayEnabled = !cutawayEnabled;
  applyMaterialSide();
});

btnFullscreen.addEventListener('click', () => {
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  if (!fsEl) {
    if (viewerBox.requestFullscreen) viewerBox.requestFullscreen();
    else if (viewerBox.webkitRequestFullscreen) viewerBox.webkitRequestFullscreen();
  } else {
    if (document.exitFullscreen) document.exitFullscreen();
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
  }
});

function syncFullscreenLabel() {
  const active = Boolean(document.fullscreenElement);
  btnFullscreen.setAttribute('aria-pressed', String(active));
  btnFullscreen.textContent = active ? tr('fullscreenExit') : tr('fullscreenEnter');
}

document.addEventListener('fullscreenchange', syncFullscreenLabel);
window.addEventListener('studio:localechange', syncFullscreenLabel);
syncFullscreenLabel();

canvas.addEventListener('dblclick', (event) => {
  if (!modelRoot) return;
  const rect = canvas.getBoundingClientRect();
  pointerNDC.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(pointerNDC, camera);
  const hits = raycaster.intersectObject(modelRoot, true);
  if (!hits.length) return;

  const hitPoint = hits[0].point;
  const dir = camera.position.clone().sub(controls.target);
  const maxFocusDist = modelMetrics.radius * 0.65;
  if (dir.length() > maxFocusDist) {
    dir.setLength(maxFocusDist);
  }
  animateCamera(hitPoint.clone().add(dir), hitPoint);
});

canvas.addEventListener('keydown', (event) => {
  if (event.key === '+' || event.key === '=') {
    event.preventDefault();
    zoomBy(0.78);
  } else if (event.key === '-') {
    event.preventDefault();
    zoomBy(1.28);
  } else if (event.key === 'r' || event.key === 'R') {
    event.preventDefault();
    setPreset(activePreset);
  } else if (event.key === '1') {
    setPreset('geral');
  } else if (event.key === '2') {
    setPreset('interior');
  } else if (event.key === '3') {
    setPreset('topo');
  }
});

function animate(now) {
  requestAnimationFrame(animate);
  if (camAnim) {
    const rawT = Math.min(1, (now - camAnim.startTime) / camAnim.duration);
    const t = easeOutCubic(rawT);
    camera.position.lerpVectors(camAnim.fromPos, camAnim.toPos, t);
    controls.target.lerpVectors(camAnim.fromTarget, camAnim.toTarget, t);
    if (rawT >= 1) camAnim = null;
  }
  controls.update();
  renderer.render(scene, camera);
}

requestAnimationFrame(animate);
