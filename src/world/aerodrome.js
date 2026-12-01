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
//
// Visual follow-up: surfaces get a small procedural asphalt/concrete
// texture (see makeTarmacTexture() below) instead of a single flat color,
// using the same canvas-noise technique as the grass ground texture in
// main.js's makeGroundTexture(). One shared texture/material per surface
// type (runway / taxiway / apron) is reused across every mesh of that
// type, so this stays cheap even with hundreds of taxiway segments.
// ---------------------------------------------------------------------------

// Base tones per surface type. Runway asphalt is darker/cooler; taxiways
// and aprons are conventionally a bit lighter/warmer (more worn concrete).
const RUNWAY_BASE = { r: 0x3a, g: 0x3a, b: 0x3a };
const TAXIWAY_BASE = { r: 0x5d, g: 0x5a, b: 0x50 };
const APRON_BASE = { r: 0x57, g: 0x54, b: 0x4b };

const RUNWAY_Y = 0.04; // sits a hair above the grass plane to avoid z-fighting
const TAXIWAY_Y = 0.03;
const APRON_Y = 0.02;

// The procedural texture represents a square patch of real-world pavement
// this many meters across. UVs below are derived directly from world-space
// meters (not 0..1 per mesh), so the same texture tiles consistently
// whether a shape is a 25m-wide taxiway ribbon or a 300m-wide apron
// polygon — no stretching, no "zoomed in" look on small pieces.
const TARMAC_TILE_METERS = 18;

/**
 * Draw a small tileable canvas texture suggesting weathered asphalt/concrete:
 * a flat base tone plus speckled noise and a few subtle streaks, in the same
 * spirit as makeGroundTexture() in main.js.
 */
function makeTarmacTexture(base) {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  const toCss = (r, g, b) => `rgb(${r}, ${g}, ${b})`;

  // Base pavement tone.
  ctx.fillStyle = toCss(base.r, base.g, base.b);
  ctx.fillRect(0, 0, size, size);

  // Fine speckled noise — small dots of slightly lighter/darker grey to
  // suggest aggregate/weathering without reading as a pattern.
  for (let i = 0; i < 900; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 0.5 + Math.random() * 1.4;
    const delta = (Math.random() - 0.5) * 36;
    const shade = clampByte(base.r + delta);
    const shadeG = clampByte(base.g + delta);
    const shadeB = clampByte(base.b + delta);
    ctx.fillStyle = `rgba(${shade}, ${shadeG}, ${shadeB}, 0.55)`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // A few larger soft patches — uneven weathering/staining.
  for (let i = 0; i < 10; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 8 + Math.random() * 18;
    const delta = (Math.random() - 0.5) * 18;
    ctx.fillStyle = `rgba(${clampByte(base.r + delta)}, ${clampByte(base.g + delta)}, ${clampByte(base.b + delta)}, 0.18)`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

// One shared texture + material per surface type, built lazily on first use
// and reused for every mesh of that type (hundreds of taxiway segments all
// share the single TAXIWAY material/texture instance).
let runwayMaterial = null;
let taxiwayMaterial = null;
let apronMaterial = null;

function getMaterial(kind) {
  if (kind === 'runway') {
    if (!runwayMaterial) {
      runwayMaterial = new THREE.MeshStandardMaterial({
        map: makeTarmacTexture(RUNWAY_BASE),
        roughness: 1,
        metalness: 0,
        side: THREE.DoubleSide,
      });
    }
    return runwayMaterial;
  }
  if (kind === 'taxiway') {
    if (!taxiwayMaterial) {
      taxiwayMaterial = new THREE.MeshStandardMaterial({
        map: makeTarmacTexture(TAXIWAY_BASE),
        roughness: 1,
        metalness: 0,
        side: THREE.DoubleSide,
      });
    }
    return taxiwayMaterial;
  }
  if (!apronMaterial) {
    apronMaterial = new THREE.MeshStandardMaterial({
      map: makeTarmacTexture(APRON_BASE),
      roughness: 1,
      metalness: 0,
      side: THREE.DoubleSide,
    });
  }
  return apronMaterial;
}

/**
 * Append one way's ribbon quads (constant width along a multi-point
 * centerline, already projected to scene {x,z} meters) directly into shared
 * positions/uvs/indices arrays, AND patch every interior vertex of this
 * way's own polyline.
 *
 * Why the patching lives here: buildRibbonGeometry used to emit one
 * independent flat quad per consecutive point pair, each using that
 * segment's own perpendicular direction. At any bend, the quad ending at a
 * vertex and the quad starting there use different perpendiculars (the
 * heading changed), so their corners at the shared point don't line up —
 * leaving a wedge-shaped gap or overlap (a grass-colored notch cutting into
 * the pavement at every bend). Rather than proper miter/bevel geometry
 * (overkill for this low-poly art style and easy to get wrong), we just
 * drop a small filled triangle patch over whatever wedge is left open,
 * spanning from the end corners of the segment before the vertex to the
 * start corners of the segment after it. A little overlap on the outside
 * of a bend is invisible; the point is there's never a gap on the inside.
 *
 * UVs for the ribbon quads are laid out in real-world meters /
 * TARMAC_TILE_METERS: U runs along the accumulated centerline length, V
 * runs across the strip's width, so the tarmac texture tiles at a
 * consistent physical scale regardless of the ribbon's total length or
 * width. Joint-patch triangles are tiny and only need to avoid looking like
 * a seam, so they just use world-space (x, z) / TARMAC_TILE_METERS instead
 * of tracking accumulated length across the patch.
 */
function appendRibbonWithJoints(scenePoints, widthMeters, positions, uvs, indices) {
  const halfWidth = widthMeters / 2;
  const vSpan = widthMeters / TARMAC_TILE_METERS;
  let uAccum = 0;

  // One entry per segment (scenePoints[i] -> scenePoints[i+1]), recording
  // the four corners of that segment's quad so interior joints can be
  // patched once every segment in this way has been emitted.
  const segCorners = [];

  for (let i = 0; i < scenePoints.length - 1; i++) {
    const p0 = scenePoints[i];
    const p1 = scenePoints[i + 1];
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = (-dz / len) * halfWidth;
    const nz = (dx / len) * halfWidth;

    const u0 = uAccum / TARMAC_TILE_METERS;
    const u1 = (uAccum + len) / TARMAC_TILE_METERS;
    uAccum += len;

    const base = positions.length / 3;

    const startLeft = { x: p0.x + nx, z: p0.z + nz };
    const startRight = { x: p0.x - nx, z: p0.z - nz };
    const endRight = { x: p1.x - nx, z: p1.z - nz };
    const endLeft = { x: p1.x + nx, z: p1.z + nz };

    // Quad corners: left/right of p0, then left/right of p1.
    positions.push(startLeft.x, 0, startLeft.z);
    positions.push(startRight.x, 0, startRight.z);
    positions.push(endRight.x, 0, endRight.z);
    positions.push(endLeft.x, 0, endLeft.z);

    uvs.push(u0, 0);
    uvs.push(u0, vSpan);
    uvs.push(u1, vSpan);
    uvs.push(u1, 0);

    indices.push(base, base + 1, base + 2);
    indices.push(base, base + 2, base + 3);

    segCorners.push({ startLeft, startRight, endLeft, endRight });
  }

  // Interior vertices only (not the way's own two endpoints — those are
  // handled separately, across ways, by appendNodePatch).
  for (let i = 1; i < segCorners.length; i++) {
    const prevSeg = segCorners[i - 1];
    const nextSeg = segCorners[i];
    appendJointPatch(
      scenePoints[i],
      prevSeg.endLeft,
      nextSeg.startLeft,
      prevSeg.endRight,
      nextSeg.startRight,
      positions,
      uvs,
      indices
    );
  }
}

/**
 * Fill the wedge at one interior vertex: two triangles (one per side of the
 * centerline), each fanning out from the shared center point to that side's
 * "before" corner and "after" corner. Winding is chosen to match the ribbon
 * quads above (same left/right corner convention) so the whole merged
 * geometry has one consistent face orientation for ensureUpwardNormals to
 * flip (or not) as a single unit.
 */
function appendJointPatch(center, prevEndLeft, nextStartLeft, prevEndRight, nextStartRight, positions, uvs, indices) {
  const pushVertex = (x, z) => {
    positions.push(x, 0, z);
    uvs.push(x / TARMAC_TILE_METERS, z / TARMAC_TILE_METERS);
    return positions.length / 3 - 1;
  };

  const c = pushVertex(center.x, center.z);
  const lA = pushVertex(prevEndLeft.x, prevEndLeft.z);
  const lB = pushVertex(nextStartLeft.x, nextStartLeft.z);
  const rA = pushVertex(prevEndRight.x, prevEndRight.z);
  const rB = pushVertex(nextStartRight.x, nextStartRight.z);

  indices.push(c, lA, lB);
  indices.push(c, rA, rB);
}

/**
 * Fill a junction where two or more ways meet at the same real-world node
 * (OSM splits ways at intersections, so almost every taxiway/taxiway and
 * taxiway/runway meeting point is an endpoint of every way involved — see
 * buildJointIndex below). Rather than matching each way's exact corner
 * positions, this drops a filled octagon centered on the shared point,
 * sized to comfortably cover the widest way meeting there: any ribbon of
 * width w ending at this point has its corners exactly w/2 from the
 * center, so an octagon with a circumradius of at least that covers it
 * regardless of which direction the way approaches from.
 */
function appendNodePatch(center, radius, positions, uvs, indices) {
  const sides = 8;
  const pushVertex = (x, z) => {
    positions.push(x, 0, z);
    uvs.push(x / TARMAC_TILE_METERS, z / TARMAC_TILE_METERS);
    return positions.length / 3 - 1;
  };

  const c = pushVertex(center.x, center.z);
  const ring = [];
  for (let k = 0; k < sides; k++) {
    const theta = (k / sides) * Math.PI * 2;
    ring.push(pushVertex(center.x + radius * Math.cos(theta), center.z + radius * Math.sin(theta)));
  }
  for (let k = 0; k < sides; k++) {
    indices.push(c, ring[k], ring[(k + 1) % sides]);
  }
}

/**
 * Index every way's two endpoints by scene position (rounded to sub-mm) so
 * that endpoints shared by more than one way — i.e. real junctions — can be
 * found. OSM's "out geom" repeats the exact same lat/lon for a shared node
 * in every way that references it, and the projector is a pure function of
 * lat/lon, so the projected positions match exactly; rounding is just a
 * safety margin.
 */
function buildJointIndex(ways) {
  const map = new Map();
  const keyOf = (p) => `${p.x.toFixed(3)}|${p.z.toFixed(3)}`;

  for (const way of ways) {
    const pts = way.scenePoints;
    if (pts.length < 2) continue;
    const endpoints = [pts[0], pts[pts.length - 1]];
    for (const point of endpoints) {
      const key = keyOf(point);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push({ point, width: way.widthMeters });
    }
  }
  return map;
}

/**
 * Build ONE merged BufferGeometry covering every centerline (ribbon) way in
 * `features` — all of a surface type's ribbon segments plus every joint
 * patch (interior-vertex and shared-node) appended into the same
 * positions/indices arrays. This is what lets hundreds of taxiway segments
 * (EDDF has roughly 600) end up as a single mesh / single material / single
 * draw call instead of one THREE.Mesh per segment plus one per joint patch.
 */
function buildMergedRibbonGeometry(features, project) {
  const ways = features.map((feature) => ({
    scenePoints: projectNodes(project, feature.nodes),
    widthMeters: feature.widthMeters,
  }));

  const positions = [];
  const uvs = [];
  const indices = [];

  for (const way of ways) {
    if (way.scenePoints.length < 2) continue;
    appendRibbonWithJoints(way.scenePoints, way.widthMeters, positions, uvs, indices);
  }

  const jointIndex = buildJointIndex(ways);
  for (const entries of jointIndex.values()) {
    if (entries.length < 2) continue; // not a junction — just one way's free end
    const widestMeters = Math.max(...entries.map((e) => e.width));
    const radius = (widestMeters / 2) * 1.1; // +10% so the patch fully covers the seam
    appendNodePatch(entries[0].point, radius, positions, uvs, indices);
  }

  if (positions.length === 0) return null;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  ensureUpwardNormals(geometry);
  return geometry;
}

/**
 * Build a filled flat polygon from a closed ring of scene points (last point
 * expected to duplicate the first, OSM-style — harmless either way).
 *
 * UVs are the world-space (x, z) coordinates divided by TARMAC_TILE_METERS,
 * so the tarmac texture tiles at the same physical scale as on the ribbons
 * above, regardless of the polygon's size.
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
  const uvs = [];
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i); // this is our sceneZ
    positions.push(x, 0, y);
    uvs.push(x / TARMAC_TILE_METERS, y / TARMAC_TILE_METERS);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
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

function makeMesh(geometry, kind) {
  const mesh = new THREE.Mesh(geometry, getMaterial(kind));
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

  // Centerline (ribbon) ways of a surface type are merged into one
  // BufferGeometry each, with interior-vertex and shared-node joint patches
  // included, so a whole taxiway network renders as one continuous-looking
  // mesh instead of hundreds of independently-edged segments. Closed-loop
  // ("polygon") ways are already filled shapes with no ribbon joints to
  // patch, so they keep one mesh each, same as before.
  const runwayCenterlines = [];
  const runwayPolygons = [];
  for (const runway of aerowayData.runways || []) {
    (runway.kind === 'polygon' ? runwayPolygons : runwayCenterlines).push(runway);
  }

  const runwayGeometry = buildMergedRibbonGeometry(runwayCenterlines, project);
  if (runwayGeometry) {
    const mesh = makeMesh(runwayGeometry, 'runway');
    mesh.position.y = RUNWAY_Y;
    mesh.name = 'runways';
    group.add(mesh);
    stats.runways += runwayCenterlines.length;
  }

  for (const runway of runwayPolygons) {
    const scenePoints = projectNodes(project, runway.nodes);
    const geometry = buildPolygonGeometry(scenePoints);
    if (!geometry) continue;
    const mesh = makeMesh(geometry, 'runway');
    mesh.position.y = RUNWAY_Y;
    mesh.name = `runway-${runway.ref}`;
    group.add(mesh);
    stats.runways++;
  }

  const taxiwayCenterlines = [];
  const taxiwayPolygons = [];
  for (const taxiway of aerowayData.taxiways || []) {
    (taxiway.kind === 'polygon' ? taxiwayPolygons : taxiwayCenterlines).push(taxiway);
  }

  const taxiwayGeometry = buildMergedRibbonGeometry(taxiwayCenterlines, project);
  if (taxiwayGeometry) {
    const mesh = makeMesh(taxiwayGeometry, 'taxiway');
    mesh.position.y = TAXIWAY_Y;
    mesh.name = 'taxiways';
    group.add(mesh);
    stats.taxiways += taxiwayCenterlines.length;
  }

  for (const taxiway of taxiwayPolygons) {
    const scenePoints = projectNodes(project, taxiway.nodes);
    const geometry = buildPolygonGeometry(scenePoints);
    if (!geometry) continue;
    const mesh = makeMesh(geometry, 'taxiway');
    mesh.position.y = TAXIWAY_Y;
    mesh.name = `taxiway-${taxiway.ref}`;
    group.add(mesh);
    stats.taxiways++;
  }

  for (const apron of aerowayData.aprons || []) {
    const scenePoints = projectNodes(project, apron.nodes);
    const geometry = buildPolygonGeometry(scenePoints);
    if (!geometry) continue;
    const mesh = makeMesh(geometry, 'apron');
    mesh.position.y = APRON_Y;
    mesh.name = `apron-${apron.ref}`;
    group.add(mesh);
    stats.aprons++;
  }

  return { group, stats };
}
