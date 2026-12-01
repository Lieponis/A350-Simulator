import * as THREE from 'three';
import { createProjector } from './geo.js';

// ---------------------------------------------------------------------------
// aerodrome.js — Milestone 2
//
// Turns the baked EDDF aeroway data (src/data/eddf-aeroways.json, produced
// by scripts/fetch-eddf-data.mjs) into real Three.js geometry: flat meshes
// for each runway and taxiway, correctly positioned, sized and oriented
// relative to EDDF_ORIGIN. No markings, no buildings — that's cosmetic /
// future-milestone work layered on top of this.
// ---------------------------------------------------------------------------

const RUNWAY_COLOR = 0x3a3a3a; // dark grey asphalt/concrete
const TAXIWAY_COLOR = 0x55554f; // slightly lighter/warmer grey
const APRON_COLOR = 0x4a4a46;

const RUNWAY_Y = 0.04; // sits a hair above the grass plane to avoid z-fighting
const TAXIWAY_Y = 0.03;
const APRON_Y = 0.02;

/**
 * Build a flat ribbon strip of constant width following a multi-point
 * centerline (already projected to scene {x,z} meters). Returns a
 * THREE.BufferGeometry, flat on the XZ plane, normals facing +Y.
 */
function buildRibbonGeometry(scenePoints, widthMeters) {
  const halfWidth = widthMeters / 2;
  const positions = [];
  const indices = [];

  for (let i = 0; i < scenePoints.length - 1; i++) {
    const p0 = scenePoints[i];
    const p1 = scenePoints[i + 1];
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = (-dz / len) * halfWidth;
    const nz = (dx / len) * halfWidth;

    const base = positions.length / 3;

    // Quad corners: left/right of p0, then left/right of p1.
    positions.push(p0.x + nx, 0, p0.z + nz); // 0: p0 left
    positions.push(p0.x - nx, 0, p0.z - nz); // 1: p0 right
    positions.push(p1.x - nx, 0, p1.z - nz); // 2: p1 right
    positions.push(p1.x + nx, 0, p1.z + nz); // 3: p1 left

    indices.push(base, base + 1, base + 2);
    indices.push(base, base + 2, base + 3);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  ensureUpwardNormals(geometry);
  return geometry;
}

/**
 * Build a filled flat polygon from a closed ring of scene points (last point
 * expected to duplicate the first, OSM-style — harmless either way).
 */
function buildPolygonGeometry(scenePoints) {
  // Drop a duplicated closing point if present; THREE.Shape doesn't need it.
  const pts = scenePoints.slice();
  if (
    pts.length > 1 &&
    pts[0].x === pts[pts.length - 1].x &&
    pts[0].z === pts[pts.length - 1].z
  ) {
    pts.pop();
  }
  if (pts.length < 3) return null;

  const shape = new THREE.Shape(pts.map((p) => new THREE.Vector2(p.x, p.z)));
  const shapeGeometry = new THREE.ShapeGeometry(shape);

  // ShapeGeometry lays the polygon out in its local X/Y plane as (x, z, 0).
  // We built the Shape's 2D coordinates as (sceneX, sceneZ) on purpose, so
  // remapping position.y -> 0 and position.z -> the old Y puts it flat on
  // the ground without any rotation math (and without the sign flips that
  // rotation would otherwise require).
  const position = shapeGeometry.getAttribute('position');
  const positions = [];
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i); // this is our sceneZ
    positions.push(x, 0, y);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (shapeGeometry.index) geometry.setIndex(shapeGeometry.index.array.slice());
  geometry.computeVertexNormals();
  ensureUpwardNormals(geometry);
  return geometry;
}

/** Flip winding if computeVertexNormals ended up facing -Y instead of +Y. */
function ensureUpwardNormals(geometry) {
  const normal = geometry.getAttribute('normal');
  if (!normal || normal.count === 0) return;
  if (normal.getY(0) < 0) {
    const index = geometry.getIndex();
    if (index) {
      const arr = index.array;
      for (let i = 0; i < arr.length; i += 3) {
        const tmp = arr[i + 1];
        arr[i + 1] = arr[i + 2];
        arr[i + 2] = tmp;
      }
      index.needsUpdate = true;
      geometry.computeVertexNormals();
    }
  }
}

function projectNodes(project, nodes) {
  return nodes.map((n) => project(n.lat, n.lon));
}

function makeMesh(geometry, color) {
  const material = new THREE.MeshStandardMaterial({
    color,
    roughness: 1,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Build a THREE.Group containing every runway/taxiway/apron mesh from the
 * baked aeroway data, projected relative to `origin` ({ lat, lon }).
 *
 * @param {object} aerowayData - parsed contents of eddf-aeroways.json
 * @param {{lat:number, lon:number}} origin - scene origin (EDDF_ORIGIN)
 * @returns {{ group: THREE.Group, stats: object }}
 */
export function buildAerodrome(aerowayData, origin) {
  const project = createProjector(origin);
  const group = new THREE.Group();
  group.name = 'aerodrome';

  const stats = { runways: 0, taxiways: 0, aprons: 0 };

  for (const runway of aerowayData.runways || []) {
    const scenePoints = projectNodes(project, runway.nodes);
    const geometry =
      runway.kind === 'polygon'
        ? buildPolygonGeometry(scenePoints)
        : buildRibbonGeometry(scenePoints, runway.widthMeters);
    if (!geometry) continue;
    const mesh = makeMesh(geometry, RUNWAY_COLOR);
    mesh.position.y = RUNWAY_Y;
    mesh.name = `runway-${runway.ref}`;
    group.add(mesh);
    stats.runways++;
  }

  for (const taxiway of aerowayData.taxiways || []) {
    const scenePoints = projectNodes(project, taxiway.nodes);
    const geometry = buildRibbonGeometry(scenePoints, taxiway.widthMeters);
    const mesh = makeMesh(geometry, TAXIWAY_COLOR);
    mesh.position.y = TAXIWAY_Y;
    mesh.name = `taxiway-${taxiway.ref}`;
    group.add(mesh);
    stats.taxiways++;
  }

  for (const apron of aerowayData.aprons || []) {
    const scenePoints = projectNodes(project, apron.nodes);
    const geometry = buildPolygonGeometry(scenePoints);
    if (!geometry) continue;
    const mesh = makeMesh(geometry, APRON_COLOR);
    mesh.position.y = APRON_Y;
    mesh.name = `apron-${apron.ref}`;
    group.add(mesh);
    stats.aprons++;
  }

  return { group, stats };
}
