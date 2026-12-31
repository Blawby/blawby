import { resolve } from 'node:path'
import { build } from 'esbuild'

/** The real business hub as a Worker module, with one read added: the time its alarm is armed for. */
export async function bundleBusinessHub(): Promise<string> {
  const { outputFiles } = await build({
    stdin: {
      contents: `import { GuestInboxHubObject } from '~/server/cloudflare/durable-objects/guest-inbox-hub'
        export class Hub extends GuestInboxHubObject { armedAt() { return this.ctx.storage.getAlarm() }
          async alarm(i) { console.log('ALARM start'); try { await super.alarm(i); console.log('ALARM ok') } catch (e) { console.log('ALARM', String(e), ...(e.errors ?? []).map(x => String(x) + ' / ' + String(x.cause?.stack ?? x.cause))); throw e } } }
        export default { fetch() { return new Response('ok') } }`,
      resolveDir: resolve('.'), loader: 'ts',
    },
    bundle: true, write: false, format: 'esm', platform: 'node', conditions: ['worker', 'import'], mainFields: ['module', 'main'],
    tsconfigRaw: {}, alias: { '~': resolve('.'), '#claimed-public-routes': resolve('tests/unit/support/claimed-public-routes-unavailable.mjs') }, logLevel: 'silent', external: ['cloudflare:*'],
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire('/');" },
    // The hub loads each kind of work on demand. These writes and their announcement load the schedule and audience
    // modules; the rest stays out of the bundle.
    plugins: [{ name: 'hub-imports', setup(bundle) {
      bundle.onResolve({ filter: /./ }, args => args.kind === 'dynamic-import' && !/\/(scheduled-publications|scheduled-guest-messages|member-access)$/.test(args.path)
        ? { path: args.path, external: true } : undefined)
      // The deployed build polyfills the operating system modules workerd lacks; nothing these writes reach calls one.
      bundle.onResolve({ filter: /^(node:)?(fs|fs\/promises|os|http|https|http2|child_process|tty)$/ }, args => ({ path: args.path, namespace: 'absent' }))
      bundle.onLoad({ filter: /./, namespace: 'absent' }, () => ({ contents: 'module.exports = {}' }))
    } }],
  })
  return outputFiles[0]!.text
}
