// The iOS contract check: every iOS build people have installed, built from its
// own source, reads a local Worker of this commit (tests/ios-contract). A pass
// on a clean, pushed commit is recorded as that commit's `iOS contract` status,
// which the production deploy requires (docs/operations/release-and-outage-prevention.md).
import { execFileSync, spawnSync } from 'node:child_process'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const repository = 'Blawby/blawby'
const commit = git('rev-parse', 'HEAD')
// A status describes a commit, so it is only recorded for exactly that commit's files.
const dirty = git('status', '--porcelain', '--untracked-files=no')

const run = spawnSync('corepack', ['yarn', 'playwright', 'test', '--config', 'playwright.ios-contract.config.ts', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, PLAYWRIGHT_PORT: process.env.PLAYWRIGHT_PORT ?? '3577', PLAYWRIGHT_HELP_URL: 'https://blawby.com/help' },
})
if (run.status !== 0) process.exit(run.status ?? 1)
if (process.argv.length > 2) {
  console.log('iOS contract passed with extra arguments; no status recorded.')
} else if (dirty) {
  console.log(`iOS contract passed, but tracked files differ from ${commit}; no status recorded.`)
} else {
  execFileSync('gh', ['api', `repos/${repository}/statuses/${commit}`, '-f', 'state=success', '-f', 'context=iOS contract', '-f', 'description=yarn ios:contract passed on this commit'], { stdio: ['ignore', 'ignore', 'inherit'] })
  console.log(`iOS contract passed; status recorded on ${commit}.`)
}
