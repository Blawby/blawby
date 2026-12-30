import { z } from 'zod/mini'
import en from 'zod/v4/locales/en.js'

// zod/mini speaks no language until told; a refused field reads zod's English, as it did with classic zod. Each contract imports `z` from
// zod/mini itself and this module beside it: the Worker's bundler initialises a library's schemas only for a module that imports them.
z.config(en())
