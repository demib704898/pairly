// build-coastline.mjs - turn the TopoJSON land set into a compact GeoJSON of
// coastline rings the globe can draw.
//
// 110m is the right resolution here: at globe scale anything finer is invisible,
// and the file stays ~100 KB so it caches in the WebView and loads instantly on
// a phone connection.
//
// Usage: node mobile/scripts/build-coastline.mjs
import fs from 'node:fs';
import path from 'node:path';
import { feature } from 'topojson-client';

const src = path.resolve('mobile/node_modules/world-atlas/land-110m.json');
const outDir = path.resolve('web/geo');
const out = path.join(outDir, 'coastline.json');

const topo = JSON.parse(fs.readFileSync(src, 'utf8'));
const land = feature(topo, topo.objects.land);

// Flatten to arrays of [lng, lat] rings, rounded to 2 decimals (~1 km): the
// globe is drawn at a few hundred pixels, so more precision is wasted bytes.
const rings = [];
const addRing = (coords) => {
  if (!Array.isArray(coords) || coords.length < 4) return;
  const ring = coords.map((c) => [Math.round(c[0] * 100) / 100, Math.round(c[1] * 100) / 100]);
  rings.push(ring);
};

for (const f of land.features) {
  const g = f.geometry;
  if (g.type === 'Polygon') g.coordinates.forEach(addRing);
  else if (g.type === 'MultiPolygon') g.coordinates.forEach((poly) => poly.forEach(addRing));
}

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(out, JSON.stringify({ rings }), 'utf8');

const kb = (fs.statSync(out).size / 1024).toFixed(1);
console.log(`${rings.length} coastline rings -> ${out} (${kb} kB)`);
