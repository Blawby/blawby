const fs = require('fs');
const { basename, dirname, resolve } = require('node:path');

// Shared with nuxt.config.ts so a surface cannot be registered in one place and
// missed in the other.
const publicSurfaceCssPaths = require('./build/public-surface-css.json');
const precomputedManifestCandidates = [
  '.output/server/_chunks/precomputed.mjs',
  '.output/server/chunks/_/client.precomputed.mjs',
  '.output/server/chunks/build/client.precomputed.mjs',
];
const precomputedManifestPath = precomputedManifestCandidates.find(candidate => fs.existsSync(candidate));
if (!precomputedManifestPath) {
  throw new Error(`Unable to find Nuxt client preload manifest. Checked: ${precomputedManifestCandidates.join(', ')}`);
}

let precomputedManifest = fs.readFileSync(precomputedManifestPath, 'utf8');
for (const [sourceName, targetPath] of Object.entries(publicSurfaceCssPaths)) {
  const publicAssetPath = `.output/public/_nuxt/${targetPath}`;
  if (!fs.existsSync(publicAssetPath)) {
    throw new Error(`Missing public surface stylesheet: ${publicAssetPath}`);
  }

  const sourcePattern = sourceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hashPattern = '[A-Za-z0-9_-]+';
  precomputedManifest = precomputedManifest
    .replace(new RegExp(`/_nuxt/(?:assets/)?surfaces/${sourcePattern}\\.${hashPattern}\\.css`, 'g'), `/_nuxt/${targetPath}`)
    .replace(new RegExp(`/_nuxt/${sourcePattern}\\.${hashPattern}\\.css`, 'g'), `/_nuxt/${targetPath}`)
    .replace(new RegExp(`(^|[^A-Za-z0-9_/-])assets/surfaces/${sourcePattern}\\.${hashPattern}\\.css`, 'g'), `$1${targetPath}`)
    .replace(new RegExp(`(^|[^A-Za-z0-9_/-])${sourcePattern}\\.${hashPattern}\\.css`, 'g'), `$1${targetPath}`);
}

const staleSurfaceCss = Object.keys(publicSurfaceCssPaths)
  .filter(sourceName => new RegExp(`${sourceName}\\.[A-Za-z0-9_-]+\\.css`).test(precomputedManifest));
if (staleSurfaceCss.length > 0) {
  throw new Error(`Stale public surface stylesheet references remain: ${staleSurfaceCss.join(', ')}`);
}
fs.writeFileSync(precomputedManifestPath, precomputedManifest);
console.log(`Patched successfully: ${precomputedManifestPath}`);

// Nuxt's precomputed dependency maps contain inline asset declarations for
// dynamic layouts, so removing flags from those declarations cannot suppress
// their resource-hint links. The explicit SSR stylesheet links above are the
// canonical loads; skip only these stable surface files when rendering preload or
// prefetch hints.
const rendererPath = '.output/server/_libs/@nuxt/nitro-server.mjs';
if (!fs.existsSync(rendererPath)) {
  throw new Error(`Unable to find Nuxt renderer: ${rendererPath}`);
}
let renderer = fs.readFileSync(rendererPath, 'utf8');
const hintFunctions = [
  'function getPreloadLinks(ssrContext, rendererContext, options) {\n\tconst { preload } = getRequestDependencies(ssrContext, rendererContext, options);\n\tconst result = [];\n\tfor (const key in preload) {\n\t\tconst resource = preload[key];',
  'function getPrefetchLinks(ssrContext, rendererContext, options) {\n\tconst { prefetch } = getRequestDependencies(ssrContext, rendererContext, options);\n\tconst result = [];\n\tfor (const key in prefetch) {\n\t\tconst resource = prefetch[key];',
];
for (const marker of hintFunctions) {
  if (!renderer.includes(marker)) {
    throw new Error(`Unable to locate generated resource-hint renderer: ${marker.slice(0, 32)}`);
  }
  renderer = renderer.replace(marker, `${marker}\n\t\tif (${Object.values(publicSurfaceCssPaths).map(targetPath => `resource.file === ${JSON.stringify(targetPath)}`).join(' || ')}) continue;`);
}
fs.writeFileSync(rendererPath, renderer);
console.log(`Patched successfully: ${rendererPath}`);

// V8 stores the Worker's source at two bytes a character when any character is outside ASCII. esbuild escapes strings but
// leaves regular expressions and comments as written, so a few dozen characters there doubled the source's memory.
const escapeNonAscii = source => source.replace(/(\\*)([\u0080-\uffff])/g, (_match, slashes, character) =>
  `${slashes.length % 2 ? slashes.slice(1) : slashes}\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
for (const file of fs.readdirSync('.output/server', { recursive: true })) {
  if (!/\.[cm]?js$/.test(file)) continue;
  const path = `.output/server/${file}`;
  const source = fs.readFileSync(path, 'utf8');
  const escaped = escapeNonAscii(source);
  if (escaped !== source) fs.writeFileSync(path, escaped);
}

// Wrangler discovers files under the module root without traversing the imports
// in the uploaded chunks. Put Nitro's external data and WASM imports there.
const moduleRoot = '.output/server';
fs.cpSync('i18n/catalogs', `${moduleRoot}/i18n/catalogs`, { recursive: true });
fs.mkdirSync(`${moduleRoot}/wasm`, { recursive: true });
for (const file of fs.readdirSync(moduleRoot, { recursive: true })) {
  if (!file.endsWith('.mjs')) continue;
  const path = `${moduleRoot}/${file}`;
  const source = fs.readFileSync(path, 'utf8');
  const root = '../'.repeat(file.split(/[\\/]/).length - 1) || './';
  const moved = source
    .replace(/(\bfrom ?["'])(?:\.\.\/)+(i18n\/catalogs\/[^"']+\.json["'])/g, `$1${root}$2`)
    .replace(/(\b(?:from\s+|import\(\s*)["'])([^"'\s]+\.wasm)(?=["'])/g, (_match, prefix, specifier) => {
      const binary = specifier.startsWith('.') || specifier.startsWith('/')
        ? resolve(dirname(path), specifier)
        : require.resolve(specifier, { paths: [resolve(dirname(path))] });
      const name = basename(binary);
      fs.copyFileSync(binary, `${moduleRoot}/wasm/${name}`);
      return `${prefix}${root}wasm/${name}`;
    });
  if (moved !== source) fs.writeFileSync(path, moved);
}
