// https://nuxt.com/docs/api/configuration/nuxt-config
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { getIcons } from '@iconify/utils'
import { visualizer } from 'rollup-plugin-visualizer'
import { DOCS_CATEGORY_ART } from './utils/docs-category-art'
import { PLATFORM_THEME_STORAGE_KEY, readPlatformThemePreference } from './shared/platform-theme'
import { dashboardFrameIcons } from './shared/dashboard-web-nav'
import { ZARAZ_ANALYTICS_PURPOSE_ID, ZARAZ_CONSENT_COOKIE_NAME, initZarazGoogleConsentMode } from './shared/zaraz-consent-mode'
import { ROBOTS_DISABLED_DIRECTIVE, ROBOTS_ENABLED_DIRECTIVE } from './shared/robots-directive'
import { localizedPublicRouteAliases, publicDocumentRouteRules } from './build/localized-public-routes'
import { platformLocale } from './shared/platform-locales'
// One source for the entry -> public path map; patch.cjs rewrites the built
// manifest from the same file, so a surface cannot be registered in one place
// and missed in the other.
import publicSurfaceCssPaths from './build/public-surface-css.json'
import {
  claimedRoutesFromHandlers,
  claimedRoutesFromPages,
  mergeClaimedRoutes,
  nonRouteClaimedRoutes,
  type ClaimedRoute,
} from './build/claimed-public-routes'

// Filled by pages:extend and read by nitro:init after server routes are scanned.
let claimedPageRoutes: ClaimedRoute[] = []
const claimedRoutesModulePath = resolve(import.meta.dirname, '.nuxt-generated/claimed-public-routes.mjs')
const mcpReferencePath = resolve(import.meta.dirname, '.nuxt-generated/mcp-tool-reference.txt')
const englishCatalogData = resolve(import.meta.dirname, '.nuxt-generated/i18n/catalogs/en.json')

// nuxt/icon's serverBundle bundles a named collection in full — no usage-based
// tree-shaking. Lucide supplies general UI glyphs; the small local collections
// supply provider logos and original domain pictograms. The client bundle
// includes their data at build time, with no icon API or Worker collection.
const requireFromConfig = createRequire(import.meta.url)
const customIconData = requireFromConfig('./build/icon-data/custom-icons.json')
function pickIcons(collection: string, names: readonly string[], data = customIconData[collection]) {
  if (!data) throw new Error(`No local icon data for collection: ${collection}`)
  const subset = getIcons(data, [...names], true)
  if (!subset) throw new Error(`Missing icon(s) in ${collection} data: ${names.join(', ')}`)

  if (subset.not_found && subset.not_found.length > 0) {
    throw new Error(`Missing icon(s) in ${collection} data: ${subset.not_found.join(', ')}`)
  }

  return subset
}
// The server-drawn dashboard frame draws a few Lucide icons; importing the package put all of Lucide in the Worker.
const dashboardFrameIconData = pickIcons('lucide', dashboardFrameIcons, requireFromConfig('@iconify-json/lucide/icons.json'))
// Optional build analysis for bundle inspection; it has no runtime effect.
const analyzeBundle = process.env.PERF_BUNDLE_ANALYZE === 'true'
const workerWasmExternal = /(?:index_bg|yoga|webp_dec|squoosh_png_bg)\.wasm$/


function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function surfaceCssAssetPath(fileName: string) {
  const basename = fileName.replaceAll('\\', '/').split('/').pop()
  if (!basename) return null

  for (const [sourceName, targetPath] of Object.entries(publicSurfaceCssPaths)) {
    const sourcePattern = new RegExp(`^${escapeRegExp(sourceName)}(?:\\.[A-Za-z0-9_-]+)?\\.css$`)
    if (sourcePattern.test(basename)) {
      return targetPath
    }
  }

  return null
}

function publicSurfaceCssAssetFileName(assetInfo: { name?: string; fileName?: string }) {
  const fileName = assetInfo.name || assetInfo.fileName || ''
  return surfaceCssAssetPath(fileName)
    ? `_nuxt/${surfaceCssAssetPath(fileName)}`
    : '_nuxt/assets/[name]-[hash][extname]'
}

export default defineNuxtConfig({
  modules: [
    '@nuxt/scripts',
    '@nuxtjs/robots',
    '@nuxtjs/sitemap',
    'nuxt-schema-org',
    '@nuxt/ui',
    './build/guest-inbox-hub-dev',
  ],

  ui: {
    colorMode: false,
    // Font faces are the @fontsource packages' own rules, imported by the
    // stylesheets that use them (assets/css/font-presets.css), so a build
    // fetches nothing from a font service.
    fonts: false,
  },

  app: {
    head: {
      htmlAttrs: {
        lang: 'en',
      },
      bodyAttrs: {
        class: 'platform-theme',
      },
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'theme-color', content: '#1F2547' }
      ],
      script: [
        {
          key: 'platform-theme-init',
          innerHTML: `if(document.documentElement.dataset.theme!=='dark'){const p=(${readPlatformThemePreference.toString()})(localStorage,'${PLATFORM_THEME_STORAGE_KEY}')??'system';const d=p==='dark'||(p==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d)}`,
        },
        {
          key: 'zaraz-consent-mode-init',
          tagPosition: 'bodyOpen',
          innerHTML: `(${initZarazGoogleConsentMode.toString()})(window.zaraz,document.cookie,'${ZARAZ_CONSENT_COOKIE_NAME}','${ZARAZ_ANALYTICS_PURPOSE_ID}')`,
        },
      ],
      link: [
        // Every tenant hero/content image is served from Cloudflare Images
        // (imagedelivery.net) — a third-party origin the browser otherwise
        // doesn't discover until it parses the <img> tag deep in <body>,
        // paying DNS+TCP+TLS setup serially after that. Preconnecting lets
        // that handshake happen in parallel with initial HTML parsing,
        // which matters most for the LCP image on image-heavy hero pages.
        // No `crossorigin` here deliberately — our <img> tags don't set it
        // either (plain no-cors requests), and Chrome only reuses a
        // preconnected connection when its CORS mode matches the real
        // request; a mismatched crossorigin attribute makes this a no-op.
        { rel: 'preconnect', href: 'https://imagedelivery.net' },
      ],
    },
  },

  alias: {
    '#claimed-public-routes': claimedRoutesModulePath,
  },

  compatibilityDate: '2024-11-01',

  // Each layout links its surface stylesheet (/_nuxt/surfaces/*.css), preloaded
  // by server/plugins/public-resource-hints.ts and cached across pages. Inlining
  // it as well put the whole stylesheet into every HTML response a second time.
  features: {
    inlineStyles: false,
  },

  experimental: {
    // Nuxt 5 consumes this runtime option before the current schema exposes it.
    // @ts-expect-error Nuxt 5 native Nitro mode is required for this Worker.
    nitroViteEnvironment: false,
    defaults: {
      nuxtLink: {
        prefetch: false,
      },
    },
  },
  imports: {
    transform: {
      include: [/node_modules[\\/]@nuxt[\\/]icon[\\/]/],
    },
  },
  debug: false,
  devtools: { enabled: false },
  icon: {
    provider: 'none',
    fallbackToApi: false,
    serverBundle: false,
    clientBundle: {
      scan: {
        globInclude: ['**/*.{vue,jsx,tsx,md,mdc,mdx}', '{composables,server,shared,utils}/**/*.ts', 'app.config.ts'],
      },
      icons: [
        'lucide:menu',
        'lucide:house',
        'lucide:users',
        'lucide:credit-card',
        'lucide:calendar',
        'lucide:globe',
      ],
    },
    customCollections: [
      pickIcons('simple-icons', ['afterpay', 'airbnb', 'claude', 'facebook', 'google', 'googlemaps', 'instagram', 'klarna', 'modelcontextprotocol', 'openai', 'whatsapp']),
      pickIcons('logos', ['amex', 'apple-pay', 'discord-icon', 'discover', 'facebook', 'google-ads', 'google-analytics', 'google-calendar', 'google-icon', 'google-maps', 'google-pay', 'google-search-console', 'mastercard', 'meta-icon', 'visa', 'whatsapp-icon', 'youtube-icon']),
      pickIcons('skill-icons', ['instagram']),
      customIconData.blawby,
    ],
  },
  runtimeConfig: {
    public: {
      platformDomain: process.env.NUXT_PUBLIC_PLATFORM_DOMAIN || '',
      freeOrganizationDomain: process.env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN || '',
      appName: process.env.NUXT_PUBLIC_APP_NAME || '',
      siteUrl: process.env.NUXT_PUBLIC_SITE_URL || '',
      helpUrl: process.env.NUXT_PUBLIC_HELP_URL || 'https://blawby.com/help',
      stripePublishableKey: process.env.NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || '',

      whatsappNumber: process.env.NUXT_PUBLIC_WHATSAPP_NUMBER || process.env.WHATSAPP_NUMBER || '16197200000',
    },

  },

  vite: {
    // Preserve Vue's concrete server/client mismatch details in production builds.
    define: { __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: true },
    build: {
      modulePreload: false,
      rollupOptions: {
        // Nitro bundles shared modules after Vite; retain their resolved source paths.
        makeAbsoluteExternalsRelative: false,
        external: [workerWasmExternal],
        output: {
          assetFileNames: publicSurfaceCssAssetFileName,
        },
      },
    },
    // Nitro bundles server modules and the locale provider for the server render.
    $server: {
      build: {
        rollupOptions: {
          external: [
            new RegExp(`^${escapeRegExp(resolve(import.meta.dirname, 'server'))}/`),
            new RegExp(`^${escapeRegExp(resolve(import.meta.dirname, 'shared/platform-locales.ts'))}$`),
          ],
        },
      },
    },
    server: {
      watch: {
        ignored: ['**/.wrangler/**', '**/.data/**', '**/node_modules/**', '**/.git/**', '**/.nuxt/**', '**/.output/**', '**/dist/**']
      },
      allowedHosts: ['.blawby.com']
    },
  },

  hooks: {
    ready(nuxt) {
      const clientComposables = nuxt.options.optimization.treeShake.composables.client
      if (clientComposables.vue) clientComposables.vue = clientComposables.vue.filter(name => name !== 'onServerPrefetch')
      // The development manifest lists only the entry; a build's lists every font file Vite emitted.
      if (nuxt.options.dev) return
      nuxt.hook('build:manifest', (manifest) => {
        // Stylesheets load the @fontsource faces and a rendered page hints no font,
        // so the ~1,600 font files Vite lists would only be copied into the
        // precomputed dependency map compiled into every Worker isolate.
        const isFont = (file: string) => /\.(?:woff2?|ttf|otf|eot)$/.test(file)
        let removed = 0
        for (const [key, chunk] of Object.entries(manifest)) {
          if (isFont(key)) {
            Reflect.deleteProperty(manifest, key)
            removed += 1
          }
          else if (chunk.assets?.some(isFont)) {
            chunk.assets = chunk.assets.filter(asset => !isFont(asset))
            removed += 1
          }
        }
        if (!removed) throw new Error('The Vite manifest lists no font files; remove this build:manifest hook')
      })
    },
    'app:templates'(app) {
      app.templates.push({
        filename: 'public-document-script.mjs',
        write: true,
        getContents: async () => {
          const { build } = await import('vite')
          const [result] = [await build({
            configFile: false,
            logLevel: 'error',
            build: {
              write: false,
              lib: {
                entry: resolve(import.meta.dirname, 'utils/public-document-entry.ts'),
                formats: ['iife'],
                name: 'PublicDocument',
              },
            },
          })].flat()
          if (!result || !('output' in result)) throw new Error('Expected one public document script')
          const script = result.output.find(chunk => chunk.type === 'chunk')
          if (!script || script.type !== 'chunk') throw new Error('Public document script was not built')
          return `export default ${JSON.stringify(script.code.replace(/<\/script/gi, '<\\/script'))}\n`
        },
      })
    },
    'pages:extend'(pages) {
      pages.push(...localizedPublicRouteAliases(pages))
      // Captured here because this is where the resolved route tree exists. The
      // Worker needs it to answer "does anything already claim this path?" — see
      // build/claimed-public-routes.ts.
      claimedPageRoutes = claimedRoutesFromPages(pages)
    },
    'nitro:config'(nitroConfig) {
      if (typeof nitroConfig.errorHandler !== 'string') throw new Error('Nuxt must provide one native error handler')
      nitroConfig.alias = { ...nitroConfig.alias, '#nuxt-native-error-handler': nitroConfig.errorHandler }
      nitroConfig.errorHandler = resolve(import.meta.dirname, 'server/error-handler.ts')
      if (!nitroConfig.dev) {
        // Wrangler defines NODE_ENV for the bundled entry. Nitro must define it for the separately uploaded chunks.
        nitroConfig.replace = { ...nitroConfig.replace, 'process.env.NODE_ENV': JSON.stringify('production') }
      }
      // A route's handler loads with its first request, as the app's own do: the modules' (robots.txt, the sitemaps) were evaluated at every
      // isolate's startup, so a dashboard request paid for public-site setup on a cold isolate. Middleware runs on every request and stays.
      nitroConfig.handlers = nitroConfig.handlers?.filter(
        handler => handler.route !== '/api/_nuxt_icon/:collection',
      ).map(handler => handler.middleware ? handler : { ...handler, lazy: true })
    },
    'nitro:init'(nitro) {
      // Nitro always mounts the project's assets/ folder as server storage. Here that
      // folder is the browser's (stylesheets, images, the demo video), which nothing on
      // the server reads; mounted, every file was base64 in the Worker bundle.
      nitro.options.serverAssets = nitro.options.serverAssets.filter(asset => asset.dir !== resolve(nitro.options.rootDir, 'assets'))
      // Nitro has now scanned both server/api and server/routes.
      // Written to a real file rather than a Nitro virtual module because the
      // page loader is reachable from the Vite SSR graph too (TenantPublicPage
      // imports it), and both builders have to resolve the same artifact.
      const claimed = mergeClaimedRoutes(
        claimedPageRoutes,
        claimedRoutesFromHandlers([...nitro.options.handlers, ...nitro.scannedHandlers]),
        nonRouteClaimedRoutes(),
      )
      mkdirSync(dirname(claimedRoutesModulePath), { recursive: true })
      writeFileSync(claimedRoutesModulePath, `export const CLAIMED_PUBLIC_ROUTES = ${JSON.stringify(claimed)}\n`)
      // The build has already flattened and validated the source catalog when registering localized routes.
      mkdirSync(dirname(englishCatalogData), { recursive: true })
      writeFileSync(englishCatalogData, JSON.stringify(platformLocale('en')!.messages))
    },
    async 'nitro:build:before'(nitro) {
      if (nitro.options.dev) return
      if (nitro.options.preset === 'cloudflare-module' && nitro.options.builder === 'rolldown') {
        // Match only the bare import. Workers have no terminal to initialize.
        nitro.options.alias['consola$'] = fileURLToPath(import.meta.resolve('consola/basic'))
      }
      // Run with the catalog check's Node resolver, isolated from Nuxt's build process.
      const { stdout } = await promisify(execFile)(process.execPath, [
        '--import', './tests/unit/support/register-aliases.mjs',
        '--input-type=module', '--eval',
        `import { loadMcpToolReference } from './build/mcp-tool-reference.ts'
         process.stdout.write(await loadMcpToolReference())`,
      ], { cwd: nitro.options.rootDir, maxBuffer: Infinity })
      // Wrangler loads .txt as a Text module. Keep the full reference out of the script compiled for each new Worker.
      writeFileSync(mcpReferencePath, stdout)
      nitro.options.virtual[resolve(nitro.options.rootDir, 'build/mcp-tool-reference.ts')] =
        `import reference from '../.nuxt-generated/mcp-tool-reference.txt'\nexport const loadMcpToolReference = async () => reference\n`
    },
    'vite:extendConfig'(viteConfig, { isClient }) {
      if (analyzeBundle && isClient) {
        viteConfig.plugins?.push(visualizer({
          filename: process.env.PERF_BUNDLE_ANALYZE_OUT || 'bundle-analysis.html',
          template: 'treemap',
          gzipSize: true,
          brotliSize: true,
        }))
      }

    },
  },

  site: {
    url: process.env.NUXT_PUBLIC_SITE_URL,
    name: process.env.NUXT_PUBLIC_APP_NAME,
    description: 'Manage your website, bookings, and customer conversations from one workspace or through ChatGPT and Claude.',
    defaultLocale: 'en',
  },

  schemaOrg: {
    defaults: false,
    reactive: true,
  },

  // Crawler guidance. @nuxtjs/robots owns /robots.txt and the X-Robots-Tag
  // response header, which stays the authoritative indexing control for private
  // routes and non-production hosts. It does not own the `<meta name="robots">`
  // tag: `metaTag: false` leaves that to useSocialMetadata, so one derivation
  // (shared/robots-directive.ts) produces the served directive for every page —
  // CMS-driven and hardcoded alike — instead of two emitters racing through
  // useHead's dedupe. The enabled/disabled values come from the same derivation
  // so the header and the meta tag agree byte for byte.
  robots: {
    metaTag: false,
    robotsEnabledValue: ROBOTS_ENABLED_DIRECTIVE,
    robotsDisabledValue: ROBOTS_DISABLED_DIRECTIVE,
    groups: [
      {
        userAgent: ['*'],
        allow: ['/'],
        disallow: [
          '/api',
          '/auth',
          '/dashboard',
          '/dev',
          '/oauth',
          '/transfer',
          '/invite/',
        ],
      },
    ],
    sitemap: '/sitemap.xml',
  },

  // The shared pages tree is not an SEO inventory. All automatic application
  // sources are disabled; server/utils/sitemap.ts owns the complete URL set
  // on the original host-aware request event. Shared runtime caching is disabled
  // so a sitemap generated for one hostname can never be reused for another.
  sitemap: {
    excludeAppSources: true,
    cacheMaxAgeSeconds: 0,
    runtimeCacheStorage: false,
  },

  // Components configuration
  components: [
    {
      path: '~/components',
      pattern: '*.vue',
      pathPrefix: false,
    },
    {
      path: '~/components/tenant-pages',
      pathPrefix: false,
    },
    {
      path: '~/components/tenant',
      pathPrefix: false,
    },
    {
      path: '~/components/platform',
      prefix: 'Platform',
    },
    {
      path: '~/components/auth',
      prefix: 'Auth',
      pathPrefix: false,
    },
    {
      path: '~/components/ui',
      pathPrefix: false,
    },
    {
      path: '~/components/billing',
      prefix: 'Billing',
      pathPrefix: false,
    },
    {
      path: '~/components/blog',
      pathPrefix: false,
    },
  ],

  // Global watcher exclusions
  watchers: {
    chokidar: {
      ignored: ['**/.wrangler/**', '**/.data/**', '**/node_modules/**', '**/.git/**', '**/.nuxt/**', '**/.output/**', '**/dist/**']
    }
  },

  routeRules: {
    // Preserve old artwork URLs while serving the current shield icons.
    ...Object.fromEntries([
      ['logo', '512'],
      ['logo-192', '192'],
      ['maskable-192', 'maskable-192'],
      ['maskable-512', 'maskable-512'],
    ].flatMap(([oldFile, icon]) => ['krabi-claw', 'blawby'].map(prefix => [
      `/${prefix}-${oldFile}.png`,
      { redirect: { to: `/platform/blawby-${icon}.png`, status: 301 } },
    ]))),
    // Preserve published docs illustration and social-card URLs.
    ...Object.fromEntries([...new Set(Object.values(DOCS_CATEGORY_ART).map(({ file }) => file))]
      .flatMap(file => ['', '-og'].map(suffix => [
        `/platform/docs/categories/${file.replace(/^blawby-/, 'krabiclaw-')}${suffix}.png`,
        { redirect: { to: `/platform/docs/categories/${file}${suffix}.png`, status: 301 } },
      ]))),
    ...publicDocumentRouteRules,
    // Versioned static assets — immutable forever
    '/assets/**': { headers: { 'cache-control': 'public, max-age=31536000, immutable' } },
    '/_nuxt/**':  { headers: { 'cache-control': 'public, max-age=31536000, immutable' } },
    // The dashboard's web build (scripts/build-expo-web.mjs): every script and stylesheet is named by its content hash.
    '/_expo/**': { headers: { 'cache-control': 'public, max-age=31536000, immutable' } },
    '/_nuxt/surfaces/**': { headers: { 'cache-control': 'no-cache, max-age=0, must-revalidate' } },

    // OAuth consent + login pages — anti-framing required by OpenAI MCP CSP spec.
    // frame-ancestors 'none' prevents clickjacking on the consent/auth flow.
    // Keep the legacy framing header alongside the CSP for older clients.
    '/oauth/**': {
      headers: {
        'cache-control': 'no-store',
        'content-security-policy': "frame-ancestors 'none'",
        'x-frame-options': 'DENY',
      },
    },

    // Auth/API/dashboard — never cache
    '/api/**':       { headers: { 'cache-control': 'no-store' } },
    // The dashboard is the Expo app's page, answered by server/routes/dashboard with what the server read for the URL.
    '/dashboard/**': { headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } },
    '/auth/**':      { headers: { 'cache-control': 'no-store' } },
    '/signup':       { headers: { 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" } },
    '/login':        { headers: { 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" } },
  },

  // Nitro configuration for Cloudflare deployment
  nitro: {
    preset: 'cloudflare-module',
    cloudflare: {
      deployConfig: false,
    },
    rolldownConfig: {
      output: {
        strictExecutionOrder: true,
      },
    },
    // Leave the resolved WASM import for Wrangler, which uploads .wasm as a precompiled
    // module. Nitro's Rollup pass cannot parse the binary, and Workers cannot compile raw
    // R2 bytes at runtime.
    // The Worker's catalogs (shared/platform-catalogs.workerd.ts) stay outside its script too: Wrangler uploads each as a Data module
    // (wrangler.toml rules). Node's copy imports them as JSON and is bundled with them.
    rollupConfig: {
      external: (id: string, importer: string | undefined) => id === mcpReferencePath || workerWasmExternal.test(id)
        || /\/i18n\/catalogs\/[^/]+\.json$/.test(id) && Boolean(importer?.endsWith('/shared/platform-catalogs.workerd.ts')),
    },
    // The dashboard's web app (scripts/build-expo-web.mjs): its scripts and images are static files, and its page is the dashboard route's.
    publicAssets: [{ dir: resolve(import.meta.dirname, '.expo-web/public'), baseURL: '/', maxAge: 31536000 }],
    serverAssets: [{ baseName: 'expo-web', dir: resolve(import.meta.dirname, '.expo-web/server') }],
    // Workers Assets answers a request for any file in the public directory before the Worker runs
    // (wrangler.toml has no run_worker_first), so Nitro's list of those files could only ever answer "no".
    virtual: {
      '#nitro/virtual/public-assets-data': 'export default {}',
      '#dashboard-frame-icons': `export default ${JSON.stringify(dashboardFrameIconData)}`,
    },
  }
})
