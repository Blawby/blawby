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

// Wrangler discovers modules in the upload root without walking the chunks' imports.
// Copy each external asset there and make the importing chunk reference its uploaded path.
const moduleRoot = resolve('.output/server');
const catalogDirectory = resolve(moduleRoot, 'i18n/catalogs');
fs.cpSync('i18n/catalogs', catalogDirectory, { recursive: true });
fs.copyFileSync('.nuxt-generated/i18n/catalogs/en.json', resolve(catalogDirectory, 'en.json'), fs.constants.COPYFILE_EXCL);
const referenceSource = resolve('.nuxt-generated/mcp-tool-reference.txt');
const copiedAssets = new Map();

initSync();
for (const file of fs.readdirSync(moduleRoot, { recursive: true })) {
  if (!/\.[cm]?js$/.test(file)) continue;
  const path = resolve(moduleRoot, file);
  const directory = dirname(path);
  const source = fs.readFileSync(path, 'utf8');
  const [imports] = parse(source, file);
  let rewritten = source;
  for (const { n: specifier, s: start, e: end, d: dynamic } of imports.reverse()) {
    if (!specifier || !/\.(?:json|txt|wasm)$/.test(specifier)) continue;
    let asset = resolve(directory, specifier);
    let target;
    if (asset === referenceSource) {
      target = resolve(moduleRoot, 'mcp-tool-reference.txt');
    } else if (asset.endsWith('.wasm')) {
      if (!specifier.startsWith('.') && !isAbsolute(specifier)) {
        asset = require.resolve(specifier, { paths: [directory] });
      }
      asset = fs.realpathSync(asset);
      target = resolve(moduleRoot, 'wasm', basename(asset));
    } else {
      throw new Error(`Unsupported Worker asset import ${specifier} in ${file}`);
    }

    const copied = copiedAssets.get(target);
    if (copied && copied !== asset) throw new Error(`Worker module collision for ${target}: ${copied} and ${asset}`);
    if (!copied) {
      fs.mkdirSync(dirname(target), { recursive: true });
      fs.copyFileSync(asset, target, fs.constants.COPYFILE_EXCL);
      copiedAssets.set(target, asset);
    }

    const relativePath = relative(directory, target).split(sep).join('/');
    const uploadedSpecifier = relativePath.startsWith('../') ? relativePath : `./${relativePath}`;
    const replacement = dynamic === -1 ? uploadedSpecifier : JSON.stringify(uploadedSpecifier);
    rewritten = rewritten.slice(0, start) + replacement + rewritten.slice(end);
  }
  const escaped = escapeNonAscii(rewritten);
  if (escaped !== source) fs.writeFileSync(path, escaped);
}
