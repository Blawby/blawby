type Say = (key: string, values?: Record<string, string | number>) => string

const rules: ReadonlyArray<readonly [(password: string) => boolean, string]> = [
  [password => password.length >= 8, 'cms.password_rule_min_length'],
  [password => password.length <= 128, 'cms.password_rule_max_length'],
  [password => /[a-z]/.test(password), 'cms.password_rule_lowercase'],
  [password => /[A-Z]/.test(password), 'cms.password_rule_uppercase'],
  [password => /\d/.test(password), 'cms.password_rule_number'],
  [password => /[^A-Za-z0-9]/.test(password), 'cms.password_rule_special'],
]

/** What a chosen password still lacks, in the reader's language, or '' when it meets every rule. */
export function validatePassword(password: string, say: Say, locale: string): string {
  if (!password) return say('cms.password_is_required')
  const unmet = rules.filter(([met]) => !met(password)).map(([, key]) => say(key))
  return unmet.length ? say('cms.password_must_value_1', { value_1: new Intl.ListFormat(locale, { type: 'conjunction' }).format(unmet) }) : ''
}
