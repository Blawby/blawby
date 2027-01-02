import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

export async function readDashboardSource<T>(revision: string, read: (directory: string) => Promise<T>): Promise<T> {
  const parent = resolve('.wrangler/ios-contract')
  mkdirSync(parent, { recursive: true })
  const directory = mkdtempSync(`${parent}/dashboard-source-`)
  try {
    const archive = execFileSync('git', ['archive', revision, '--', 'shared', 'utils', 'apps/dashboard/src'], {
      env: { ...process.env, GIT_ALLOW_PROTOCOL: '' },
      maxBuffer: 16 * 1024 * 1024,
    })
    execFileSync('tar', ['-xf', '-', '-C', directory], { input: archive })
    return await read(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
