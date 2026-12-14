/** An address with one @, a name before it and a dotted domain after it: the shape every email field and request takes before the provider checks it. */
export const isEmailAddress = (text: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)
