const ENCRYPT = new TextEncoder().encode('/Encrypt')

/** Whether a PDF is protected, by a password to open it or to change it: its trailer, which is never compressed, then names an encryption dictionary. */
export function isProtectedPdf(bytes: Uint8Array): boolean {
  for (let at = bytes.indexOf(ENCRYPT[0]!); at !== -1; at = bytes.indexOf(ENCRYPT[0]!, at + 1)) {
    if (ENCRYPT.every((byte, index) => bytes[at + index] === byte)
      && /^\s*(?:\d+\s+\d+\s+R|<<)/.test(String.fromCharCode(...bytes.subarray(at + ENCRYPT.length, at + ENCRYPT.length + 40)))) return true
  }
  return false
}
