import { z } from 'zod/mini'

// The contracts' schemas, in zod/mini: its functions leave out what the dashboard's first scripts never use. It speaks no language until told;
// a refused field reads zod's English, as it did before.
z.config(z.locales.en())

export { z }
