const fs = require('fs');
const { basename, dirname, isAbsolute, relative, resolve, sep } = require('node:path');
const { initSync, parse } = require('es-module-lexer');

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
const moduleRoot = fs.realpathSync('.output/server');
fs.cpSync('i18n/catalogs', resolve(moduleRoot, 'i18n/catalogs'), { recursive: true });
fs.mkdirSync(resolve(moduleRoot, 'wasm'), { recursive: true });
const wasmSources = new Map();

initSync();
for (const file of fs.readdirSync(moduleRoot, { recursive: true })) {
  if (!file.endsWith('.mjs')) continue;
  const path = resolve(moduleRoot, file);
  const directory = dirname(path);
  const source = fs.readFileSync(path, 'utf8');
  const [imports] = parse(source, file);
  let moved = source;
  for (const { n: specifier, s: start, e: end, d: dynamic } of imports.reverse()) {
    let target;
    if (specifier?.endsWith('.wasm')) {
      const sourcePath = specifier.startsWith('.') || isAbsolute(specifier)
        ? resolve(directory, specifier)
        : require.resolve(specifier, { paths: [directory] });
      const binary = fs.realpathSync(sourcePath);
      const name = basename(binary);
      const previous = wasmSources.get(name);
      if (previous && previous !== binary) {
        throw new Error(`Conflicting WASM modules named ${name}: ${previous} and ${binary}`);
      }
      target = resolve(moduleRoot, 'wasm', name);
      if (!previous) {
        fs.copyFileSync(binary, target, fs.constants.COPYFILE_EXCL);
        wasmSources.set(name, binary);
      }
    } else if (/^(?:\.\.\/)+i18n\/catalogs\/[^/]+\.json$/.test(specifier ?? '')) {
      target = resolve(moduleRoot, 'i18n/catalogs', basename(specifier));
    }
    if (!target) continue;
    const relativePath = relative(directory, target).split(sep).join('/');
    const rewritten = relativePath.startsWith('../') ? relativePath : `./${relativePath}`;
    moved = moved.slice(0, start) + (dynamic === -1 ? rewritten : JSON.stringify(rewritten)) + moved.slice(end);
  }
  const [rewrittenImports] = parse(moved, file);
  for (const { n: specifier } of rewrittenImports) {
    if (!specifier || !/\.(?:wasm|json)$/.test(specifier)) continue;
    const asset = resolve(directory, specifier);
    if (!/^\.\.?\//.test(specifier) || !asset.startsWith(moduleRoot + sep)
      || !fs.statSync(asset, { throwIfNoEntry: false })?.isFile()
      || !fs.realpathSync(asset).startsWith(moduleRoot + sep)) {
      throw new Error(`Invalid Worker asset import ${specifier} in ${file}`);
    }
  }
  if (moved !== source) fs.writeFileSync(path, moved);
}
