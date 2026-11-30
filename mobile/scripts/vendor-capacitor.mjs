// vendor-capacitor.mjs - copy Capacitor's ESM entry into www/vendor.
//
// The shell is plain static files: no bundler, no import resolution. A bare
// "from '@capacitor/core'" therefore cannot resolve in the WebView, so the ESM
// build is vendored and mapped with an import map in index.html.
//
// Re-run after changing the Capacitor version.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] || '.');
const src = path.join(root, 'node_modules', '@capacitor', 'core', 'dist', 'index.js');
const outDir = path.join(root, 'www', 'vendor');
const out = path.join(outDir, 'capacitor-core.js');

if (!fs.existsSync(src)) {
  console.error(`missing ${src} — run npm install first`);
  process.exit(1);
}

const text = fs.readFileSync(src, 'utf8');

// The bundled ESM entry may itself use relative imports; Capacitor ships a
// single self-contained file, so anything else is an unexpected layout worth
// failing on rather than silently producing a broken app.
const bareImports = [...text.matchAll(/^\s*import\s[^'"]*['"]([^'"./][^'"]*)['"]/gm)].map((m) => m[1]);
if (bareImports.length) {
  console.error(`@capacitor/core has unexpected bare imports: ${[...new Set(bareImports)].join(', ')}`);
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(out, text);

const version = JSON.parse(
  fs.readFileSync(path.join(root, 'node_modules', '@capacitor', 'core', 'package.json'), 'utf8'),
).version;

console.log(`vendored @capacitor/core ${version} -> www/vendor/capacitor-core.js (${(text.length / 1024).toFixed(1)} kB)`);
