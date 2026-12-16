import slugify from 'slugify'

export function slugifyTitle(value: string): string {
  return slugify(value, { lower: true, strict: true, trim: true })
}
