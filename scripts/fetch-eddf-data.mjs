#!/usr/bin/env node
// ---------------------------------------------------------------------------
// fetch-eddf-data.mjs — build-time data fetcher (Milestone 2)
//
// Pulls EDDF's real runway / taxiway / apron geometry from OpenStreetMap
// (via the public Overpass API) and bakes it into a committed static file:
//   src/data/eddf-aeroways.json
//
// This file is read at BUILD time (via this script, run by `npm run
// fetch:eddf`, or automatically before `npm run build` — see package.json)
// and by the CI workflow on every push, which runs on GitHub's own servers
// and has normal internet access. It is never fetched from the browser at
// runtime (Overpass has no CORS headers for this and would be rate-limited
// per-player, which is exactly the problem this script avoids).
//
// NETWORK FALLBACK: if Overpass can't be reached (offline dev machine,
// corporate firewall, Overpass having a bad day, or — as happened while
// building this milestone — a sandboxed agent environment with no general
// internet access), this script does NOT fail the build. It falls back to
// a small hard-coded table of EDDF's four runway thresholds, sourced from
// OurAirports' open runway database (https://ourairports.com/data/, mirrored
// at https://github.com/davidmegginson/ourairports-data). That fallback
// covers runways only — no taxiways/aprons — and is clearly marked in the
// output JSON's "source" field so nothing pretends to be OSM data when it
// isn't.
// ---------------------------------------------------------------------------

import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { approximateDistanceMeters, approximateHeadingDeg } from '../src/world/geo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_PATH = path.join(__dirname, '..', 'src', 'data', 'eddf-aeroways.json');

const EDDF_ORIGIN = { lat: 50.0379, lon: 8.5622, elevationMeters: 111 };

// EDDF's published runway bounding box, a little padded. Tight enough that
// Overpass doesn't return unrelated infrastructure from nearby towns.
const BBOX = { south: 50.01, west: 8.5, north: 50.06, east: 8.62 };

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
// Generous: the query itself asks Overpass for a 25s server-side budget
// ([timeout:25] below), but a busy public instance can queue the request
// for a while before it even starts running, so the client-side timeout
// needs real headroom beyond that.
const FETCH_TIMEOUT_MS = 50000;

// Published specs (OurAirports / public AIP data) used only to sanity-check
// whatever Overpass returns — never used to fabricate geometry.
const PUBLISHED_RUNWAYS = [
  { ref: '07C/25C', lengthMeters: 4000, widthMeters: 60, headingDeg: 69.6 },
  { ref: '07L/25R', lengthMeters: 2800, widthMeters: 45, headingDeg: 69.6 },
  { ref: '07R/25L', lengthMeters: 4000, widthMeters: 45, headingDeg: 69.6 },
  { ref: '18/36', lengthMeters: 4000, widthMeters: 45, headingDeg: 180 },
];

// Fallback-only: real runway threshold coordinates, sourced from
// OurAirports' open database (runways.csv, row airport_ident="EDDF"),
// retrieved 2026-12-01. Used only when Overpass is unreachable.
const OURAIRPORTS_FALLBACK_RUNWAYS = [
  {
    ref: '07C/25C',
    widthMeters: 60.0,
    surface: 'asphalt/concrete',
    le: { ident: '07C', lat: 50.03260040283203, lon: 8.534629821777344 },
    he: { ident: '25C', lat: 50.045101165771484, lon: 8.586979866027832 },
  },
  {
    ref: '07L/25R',
    widthMeters: 45.1,
    surface: 'concrete',
    le: { ident: '07L', lat: 50.03710174560547, lon: 8.497079849243164 },
    he: { ident: '25R', lat: 50.045799255371094, lon: 8.533720016479492 },
  },
  {
    ref: '07R/25L',
    widthMeters: 45.1,
    surface: 'concrete',
    le: { ident: '07R', lat: 50.02750015258789, lon: 8.534170150756836 },
    he: { ident: '25L', lat: 50.04010009765625, lon: 8.586529731750488 },
  },
  {
    ref: '18/36',
    widthMeters: 45.1,
    surface: 'concrete',
    le: { ident: '18', lat: 50.034154, lon: 8.525944 },
    he: { ident: '36', lat: 49.998493, lon: 8.526297 },
  },
];

function buildOverpassQuery() {
  const { south, west, north, east } = BBOX;
  return `[out:json][timeout:25];
(
  way["aeroway"="runway"](${south},${west},${north},${east});
  way["aeroway"="taxiway"](${south},${west},${north},${east});
  way["aeroway"="apron"](${south},${west},${north},${east});
);
out geom;`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Overpass's public instance is shared infrastructure and sometimes answers
// "at capacity, retry with backoff" (502/503/504, or 429 for rate limiting).
// Those are worth a few retries; anything else (a bad query, a bad response
// shape) is not — fail fast and let the fallback below take over.
const TRANSIENT_STATUS_CODES = new Set([429, 502, 503, 504]);
const RETRY_DELAYS_MS = [3000, 8000, 15000];

async function fetchFromOverpassOnce() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    // Overpass's documented POST form is a urlencoded "data" field (not a
    // raw-text body) — sending a raw body gets a 406 from the public
    // instance. A descriptive User-Agent is good API etiquette and avoids
    // being mistaken for an unidentified bot.
    const body = new URLSearchParams({ data: buildOverpassQuery() });
    const response = await fetch(OVERPASS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'A350-Simulator-fetch-eddf-data/1.0 (github.com/Lieponis/A350-Simulator)',
      },
      body: body.toString(),
      signal: controller.signal,
    });
    if (!response.ok) {
      const snippet = (await response.text().catch(() => '')).slice(0, 300);
      const error = new Error(
        `Overpass responded with HTTP ${response.status}${snippet ? `: ${snippet}` : ''}`
      );
      error.status = response.status;
      throw error;
    }
    const json = await response.json();
    if (!Array.isArray(json.elements)) {
      throw new Error('Overpass response had no "elements" array');
    }
    return json.elements;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchFromOverpass() {
  let lastError;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      return await fetchFromOverpassOnce();
    } catch (err) {
      lastError = err;
      // A client-side abort (our own timeout firing) has no HTTP status —
      // treat it the same as a transient server-busy response, since a
      // slow/queued response is exactly what that usually means here.
      const isTransient = TRANSIENT_STATUS_CODES.has(err.status) || err.name === 'AbortError';
      const hasRetriesLeft = attempt < RETRY_DELAYS_MS.length;
      if (!isTransient || !hasRetriesLeft) throw err;
      const delay = RETRY_DELAYS_MS[attempt];
      console.warn(
        `Overpass attempt ${attempt + 1} failed (${err.message.split('\n')[0]}) — retrying in ${delay / 1000}s...`
      );
      await sleep(delay);
    }
  }
  throw lastError;
}

function widthFromTags(tags, fallbackMeters) {
  if (tags && tags.width) {
    const w = parseFloat(tags.width);
    if (Number.isFinite(w) && w > 0) return w;
  }
  return fallbackMeters;
}

function isClosedWay(geometry) {
  if (!geometry || geometry.length < 3) return false;
  const first = geometry[0];
  const last = geometry[geometry.length - 1];
  return first.lat === last.lat && first.lon === last.lon;
}

function elementToFeature(el, defaultWidthMeters) {
  const nodes = (el.geometry || [])
    .filter((n) => n && typeof n.lat === 'number' && typeof n.lon === 'number')
    .map((n) => ({ lat: n.lat, lon: n.lon }));

  if (nodes.length < 2) return null;

  const tags = el.tags || {};
  const closed = isClosedWay(nodes);

  return {
    id: el.id,
    ref: tags.ref || tags.name || String(el.id),
    surface: tags.surface || null,
    kind: closed ? 'polygon' : 'centerline',
    widthMeters: widthFromTags(tags, defaultWidthMeters),
    nodes,
  };
}

/** Build the committed JSON from a successful Overpass fetch. */
function buildFromOverpassElements(elements) {
  const runways = [];
  const taxiways = [];
  const aprons = [];

  for (const el of elements) {
    if (el.type !== 'way' || !el.tags) continue;
    const aeroway = el.tags.aeroway;

    if (aeroway === 'runway') {
      const feature = elementToFeature(el, 45); // 45m default runway width
      if (feature) runways.push(feature);
    } else if (aeroway === 'taxiway') {
      const feature = elementToFeature(el, 25); // 25m default taxiway width
      if (feature) taxiways.push(feature);
    } else if (aeroway === 'apron') {
      const feature = elementToFeature(el, 0);
      if (feature) aprons.push(feature);
    }
  }

  return { runways, taxiways, aprons };
}

/** Build the committed JSON from the hard-coded OurAirports fallback. */
function buildFromFallback() {
  const runways = OURAIRPORTS_FALLBACK_RUNWAYS.map((rw, i) => ({
    id: `fallback-runway-${i}`,
    ref: rw.ref,
    surface: rw.surface,
    kind: 'centerline',
    widthMeters: rw.widthMeters,
    nodes: [
      { lat: rw.le.lat, lon: rw.le.lon },
      { lat: rw.he.lat, lon: rw.he.lon },
    ],
  }));
  return { runways, taxiways: [], aprons: [] };
}

/**
 * OSM doesn't always tag a runway's ref with both ends combined
 * ("18/36") — EDDF's north-south runway, for example, comes back tagged
 * just "18". Match on either end of the published slash-separated ref,
 * not just an exact string match.
 */
function refMatches(actualRef, publishedRef) {
  if (actualRef === publishedRef) return true;
  const ends = publishedRef.split('/');
  return ends.includes(actualRef);
}

/** Compare whatever we ended up with against the published specs and log it. */
function sanityCheck(runways) {
  console.log('\nSanity check against published EDDF runway specs:');
  for (const published of PUBLISHED_RUNWAYS) {
    const match = runways.find((r) => refMatches(r.ref, published.ref));
    if (!match) {
      const actualRefs = runways.map((r) => r.ref).join(', ') || '(none)';
      console.warn(
        `  [MISSING] ${published.ref} — not found by exact ref match. ` +
          `Refs actually present: ${actualRefs} (the geometry is very likely still there ` +
          `under a different ref/tagging convention — check manually if this matters)`
      );
      continue;
    }
    const first = match.nodes[0];
    const last = match.nodes[match.nodes.length - 1];
    const lengthMeters = approximateDistanceMeters(EDDF_ORIGIN, first, last);
    const headingDeg = approximateHeadingDeg(EDDF_ORIGIN, first, last);
    const lengthOk = Math.abs(lengthMeters - published.lengthMeters) < published.lengthMeters * 0.1;
    const headingOk =
      Math.abs(((headingDeg - published.headingDeg + 540) % 360) - 180) < 5 ||
      Math.abs(((headingDeg - published.headingDeg + 180 + 540) % 360) - 180) < 5; // allow reciprocal heading
    const flag = lengthOk && headingOk ? 'OK' : 'CHECK';
    console.log(
      `  [${flag}] ${published.ref}: length ${lengthMeters.toFixed(0)}m ` +
        `(published ${published.lengthMeters}m), heading ${headingDeg.toFixed(1)}deg ` +
        `(published ~${published.headingDeg}deg)`
    );
    if (!lengthOk || !headingOk) {
      console.warn(`    -> flagged for review, used anyway (not silently discarded)`);
    }
  }
}

async function main() {
  await mkdir(path.dirname(OUTPUT_PATH), { recursive: true });

  let payload;
  try {
    console.log(`Querying Overpass API for EDDF aeroways (bbox ${JSON.stringify(BBOX)})...`);
    const elements = await fetchFromOverpass();
    const { runways, taxiways, aprons } = buildFromOverpassElements(elements);
    if (runways.length === 0) {
      throw new Error('Overpass returned zero runway ways — treating as a bad fetch');
    }
    payload = {
      source: 'overpass',
      fetchedAt: new Date().toISOString(),
      origin: EDDF_ORIGIN,
      runways,
      taxiways,
      aprons,
    };
    console.log(
      `Fetched from Overpass: ${runways.length} runway way(s), ${taxiways.length} taxiway way(s), ` +
        `${aprons.length} apron way(s).`
    );
  } catch (err) {
    console.warn(`\nCould not fetch live data from Overpass: ${err.message}`);

    if (existsSync(OUTPUT_PATH)) {
      console.warn(
        `Keeping the existing committed file at ${path.relative(process.cwd(), OUTPUT_PATH)} unchanged.`
      );
      const existing = JSON.parse(await readFile(OUTPUT_PATH, 'utf-8'));
      sanityCheck(existing.runways);
      return;
    }

    console.warn(
      'No existing data file to fall back to — using the hard-coded OurAirports runway ' +
        'thresholds instead (runways only; no taxiways/aprons until Overpass is reachable).'
    );
    const { runways, taxiways, aprons } = buildFromFallback();
    payload = {
      source: 'ourairports-fallback',
      fetchedAt: new Date().toISOString(),
      origin: EDDF_ORIGIN,
      runways,
      taxiways,
      aprons,
    };
  }

  sanityCheck(payload.runways);

  await writeFile(OUTPUT_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
  console.log(`\nWrote ${path.relative(process.cwd(), OUTPUT_PATH)} (source: ${payload.source}).`);
}

main().catch((err) => {
  console.error('fetch-eddf-data.mjs failed unexpectedly:', err);
  process.exitCode = 1;
});
