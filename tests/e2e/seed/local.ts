import { seedE2e } from './seed.ts'

/** `yarn local:seed`: the E2E businesses in the local Worker `yarn dev` serves on port 3000. */
const args = process.argv.slice(2)
if (args.length && !(args.length === 1 && args[0] === '--lodging')) throw new Error('Usage: yarn local:seed [--lodging]')
await seedE2e('http://localhost:3000', args.length ? 'lodging' : undefined)
