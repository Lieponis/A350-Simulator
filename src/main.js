import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import './style.css';
import { buildAerodrome } from './world/aerodrome.js';
import eddfAeroways from './data/eddf-aeroways.json';

// ---------------------------------------------------------------------------
// A350 Sim — Milestone 1: scene bootstrap
//
// Scope for this milestone (see project task spec):
//   - flat textured ground plane
//   - box-mesh placeholder standing in for the A350
//   - basic ambient + directional (sun) light
//   - orbit camera (drag to rotate, scroll to zoom)
//   - on-screen overlay (in index.html / style.css) marking this as an
//     early build
//
// Nothing flies yet. That's a later milestone.
// ---------------------------------------------------------------------------

// SCENE ORIGIN
// -----------------------------------------------------------------------
// This scene's (0, 0, 0) is anchored to Frankfurt Airport's (EDDF)
// real-world reference point:
//   latitude  50.0379° N
//   longitude  8.5622° E
//   elevation  ~111 m / 364 ft (above mean sea level)
//
// As of Milestone 2, real lat/lon -> scene-meters conversion exists (see
// src/world/geo.js) and is used to place the real runway/taxiway geometry
// below. Everything else in this scene (aircraft placeholder, future
// building footprints) anchors to this same origin and the same
// projection, so the coordinate system never needs re-planning.
const EDDF_ORIGIN = {
  lat: 50.0379,
  lon: 8.5622,
  elevationMeters: 111,
};

// -----------------------------------------------------------------------
// Renderer
// -----------------------------------------------------------------------
const app = document.getElementById('app');

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
app.appendChild(renderer.domElement);

// -----------------------------------------------------------------------
// Scene + fog (helps the low-poly / retro flight-sim look and hides the
// ground plane's edge until real terrain streaming exists)
// -----------------------------------------------------------------------
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8fc6e8); // flat sky-blue placeholder
scene.fog = new THREE.Fog(0x8fc6e8, 2000, 6000);

// -----------------------------------------------------------------------
// Camera — orbit camera around the aircraft placeholder
// -----------------------------------------------------------------------
const camera = new THREE.PerspectiveCamera(
  60,
  window.innerWidth / window.innerHeight,
  0.1,
  10000
);
camera.position.set(80, 40, 120);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 5, 0); // orbit around roughly the aircraft's center
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 20;
controls.maxDistance = 3000;
controls.maxPolarAngle = Math.PI / 2 - 0.02; // don't let camera go below ground
controls.update();

// -----------------------------------------------------------------------
// Lighting — ambient fill + directional "sun"
// -----------------------------------------------------------------------
const ambientLight = new THREE.AmbientLight(0xffffff, 0.55);
scene.add(ambientLight);

const sunLight = new THREE.DirectionalLight(0xfff4e0, 1.4);
sunLight.position.set(400, 600, 200);
sunLight.castShadow = true;
sunLight.shadow.camera.left = -500;
sunLight.shadow.camera.right = 500;
sunLight.shadow.camera.top = 500;
sunLight.shadow.camera.bottom = -500;
sunLight.shadow.camera.near = 10;
sunLight.shadow.camera.far = 2000;
sunLight.shadow.mapSize.set(2048, 2048);
scene.add(sunLight);

// TODO(milestone: day/night cycle): this static sun position/intensity is
// the placeholder for v1's day/night lighting cycle. Replace with a
// time-driven sun angle + sky color transition.

// -----------------------------------------------------------------------
// Ground plane — flat grass backdrop, several km across
// -----------------------------------------------------------------------
// This is still a flat procedural texture (no real terrain/imagery data) —
// that's unchanged from Milestone 1 and is fine as a distant backdrop. What
// WAS a placeholder grey "hint" stripe through the middle is now EDDF's
// real runway/taxiway layout, built below from real OpenStreetMap /
// OurAirports data. Real building footprints are a separate future
// milestone.
function makeGroundTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // base grass green
  ctx.fillStyle = '#5a8f4e';
  ctx.fillRect(0, 0, size, size);

  // scattered darker/lighter patches for a bit of texture variation
  for (let i = 0; i < 400; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 2 + Math.random() * 5;
    const shade = Math.random() > 0.5 ? '#4f7f45' : '#6a9f5a';
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(200, 200); // tile the small texture across the big plane
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const groundSizeMeters = 8000; // several km across
const groundGeometry = new THREE.PlaneGeometry(groundSizeMeters, groundSizeMeters);
const groundMaterial = new THREE.MeshStandardMaterial({
  map: makeGroundTexture(),
  roughness: 1,
  metalness: 0,
});
const ground = new THREE.Mesh(groundGeometry, groundMaterial);
ground.rotation.x = -Math.PI / 2; // lay flat
ground.position.set(0, 0, 0); // ground sits at EDDF_ORIGIN
ground.receiveShadow = true;
scene.add(ground);

// -----------------------------------------------------------------------
// EDDF runways & taxiways — real geometry, baked from OpenStreetMap /
// OurAirports data by scripts/fetch-eddf-data.mjs into
// src/data/eddf-aeroways.json (see that script for how/when it's fetched).
// -----------------------------------------------------------------------
const { group: aerodromeGroup, stats: aerodromeStats } = buildAerodrome(
  eddfAeroways,
  EDDF_ORIGIN
);
scene.add(aerodromeGroup);
console.log(
  `EDDF aerodrome: ${aerodromeStats.runways} runway(s), ` +
    `${aerodromeStats.taxiways} taxiway(s), ${aerodromeStats.aprons} apron(s) ` +
    `(data source: ${eddfAeroways.source}).`
);

// -----------------------------------------------------------------------
// Aircraft placeholder — box mesh standing in for the A350
// -----------------------------------------------------------------------
// TODO(milestone: flight physics): this static placeholder (parked at the
// scene origin, not moving) is what later milestones replace with a real
// flight model — position/rotation driven by physics instead of being
// fixed here.
//
// Rough real-world A350 proportions used for sizing (not exact):
//   length   ~67 m
//   height   ~9 m (tail height)
//   wingspan ~64 m
function buildAircraftPlaceholder() {
  const group = new THREE.Group();

  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: 0xe8e8e8,
    roughness: 0.6,
    metalness: 0.2,
  });
  const accentMaterial = new THREE.MeshStandardMaterial({
    color: 0x2a4d7a,
    roughness: 0.6,
    metalness: 0.2,
  });

  // Fuselage: elongated box, ~67m long, ~6m wide, ~6m tall
  const fuselage = new THREE.Mesh(new THREE.BoxGeometry(6, 6, 67), bodyMaterial);
  fuselage.position.y = 4.5; // belly clearance off the ground
  fuselage.castShadow = true;
  fuselage.receiveShadow = true;
  group.add(fuselage);

  // Wings: one wide flat box spanning ~64m, mounted mid-fuselage
  const wings = new THREE.Mesh(new THREE.BoxGeometry(64, 1, 10), accentMaterial);
  wings.position.set(0, 3.5, 2);
  wings.castShadow = true;
  wings.receiveShadow = true;
  group.add(wings);

  // Tailplane (horizontal stabilizer): smaller box near the rear
  const tailplane = new THREE.Mesh(new THREE.BoxGeometry(20, 0.8, 6), accentMaterial);
  tailplane.position.set(0, 6, -30);
  tailplane.castShadow = true;
  group.add(tailplane);

  // Vertical stabilizer (tail fin): gives the placeholder its ~9m height
  const tailFin = new THREE.Mesh(new THREE.BoxGeometry(0.8, 9, 8), accentMaterial);
  tailFin.position.set(0, 9, -30);
  tailFin.castShadow = true;
  group.add(tailFin);

  // Simple engine stand-ins under each wing
  const engineGeometry = new THREE.CylinderGeometry(1.6, 1.6, 6, 12);
  const engineMaterial = new THREE.MeshStandardMaterial({
    color: 0x3a3a3a,
    roughness: 0.5,
    metalness: 0.3,
  });
  [-18, 18].forEach((xOffset) => {
    const engine = new THREE.Mesh(engineGeometry, engineMaterial);
    engine.rotation.x = Math.PI / 2;
    engine.position.set(xOffset, 1.5, 6);
    engine.castShadow = true;
    group.add(engine);
  });

  return group;
}

const aircraft = buildAircraftPlaceholder();
// Parked at the scene/EDDF origin for this milestone.
aircraft.position.set(0, 0, 0);
scene.add(aircraft);

// -----------------------------------------------------------------------
// Resize handling
// -----------------------------------------------------------------------
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// -----------------------------------------------------------------------
// Render loop
// -----------------------------------------------------------------------
function animate() {
  requestAnimationFrame(animate);
  controls.update(); // needed because enableDamping is true
  renderer.render(scene, camera);
}
animate();

// Expose for quick debugging in the browser console during development.
window.__a350sim = {
  scene,
  camera,
  renderer,
  controls,
  aircraft,
  EDDF_ORIGIN,
  aerodromeGroup,
  aerodromeStats,
};
