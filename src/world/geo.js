// ---------------------------------------------------------------------------
// geo.js — real-world lat/lon  ->  scene meters
//
// This is a small, dependency-free equirectangular projection. It is NOT
// globally accurate (no ellipsoid, no map datum correction) — it is accurate
// to a few centimeters across an area the size of one airport, which is all
// this project ever needs, since everything is anchored to EDDF_ORIGIN and
// nothing in this game spans more than ~10km from it.
//
// Scene axis convention (shared by every module that builds world geometry):
//   +X = east of the origin
//   -Z = north of the origin   (so +Z = south)
//   +Y = up
// A heading of 0deg (true north) therefore points toward -Z, and 90deg
// (east) points toward +X — the same sense a compass rose would suggest if
// you're looking straight down at the scene from above.
// ---------------------------------------------------------------------------

const EARTH_RADIUS_METERS = 6371000;
const DEG2RAD = Math.PI / 180;

/**
 * Build a reusable projector function anchored at `origin` ({ lat, lon }).
 * Returns a function (lat, lon) -> { x, z } in scene meters.
 */
export function createProjector(origin) {
  const lat0Rad = origin.lat * DEG2RAD;
  const lon0Rad = origin.lon * DEG2RAD;
  const cosLat0 = Math.cos(lat0Rad);

  return function latLonToScene(lat, lon) {
    const latRad = lat * DEG2RAD;
    const lonRad = lon * DEG2RAD;

    const metersNorth = (latRad - lat0Rad) * EARTH_RADIUS_METERS;
    const metersEast = (lonRad - lon0Rad) * EARTH_RADIUS_METERS * cosLat0;

    return { x: metersEast, z: -metersNorth };
  };
}

/**
 * Great-circle-ish distance in meters between two lat/lon points, using the
 * same flat-earth approximation as the projector above (consistent with it,
 * which matters more here than absolute accuracy). Handy for sanity checks
 * (e.g. "does this fetched runway length roughly match the published one?").
 */
export function approximateDistanceMeters(origin, a, b) {
  const project = createProjector(origin);
  const pa = project(a.lat, a.lon);
  const pb = project(b.lat, b.lon);
  return Math.hypot(pb.x - pa.x, pb.z - pa.z);
}

/**
 * True-north heading in degrees (0-360) from point a to point b, consistent
 * with the +X-east / -Z-north scene convention above.
 */
export function approximateHeadingDeg(origin, a, b) {
  const project = createProjector(origin);
  const pa = project(a.lat, a.lon);
  const pb = project(b.lat, b.lon);
  const dx = pb.x - pa.x;
  const dzNorth = -(pb.z - pa.z); // flip back to "meters north" for the heading calc
  let heading = Math.atan2(dx, dzNorth) / DEG2RAD;
  if (heading < 0) heading += 360;
  return heading;
}
