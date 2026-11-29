const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** 14-char random id (≈72 bits) from the platform CSPRNG. */
export function newId(prefix = ''): string {
  const bytes = new Uint8Array(14);
  globalThis.crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % 36];
  return prefix ? `${prefix}_${s}` : s;
}
