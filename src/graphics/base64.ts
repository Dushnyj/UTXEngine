const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const padding = '='.charCodeAt(0)
const digits = new Int8Array(128).fill(-1)
for (let i = 0; i < alphabet.length; i++) digits[alphabet.charCodeAt(i)] = i

// Enough for a 4096² RGBA PNG. Templates impose a smaller aggregate budget.
const maxEncoded = 96 * 1024 * 1024
function checkLength(length: number, limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 0 || length > Math.min(limit, maxEncoded)) {
    throw new RangeError('Превышен допустимый размер данных Base64.')
  }
}

/** Standard padded Base64. maxLength limits the encoded string, before allocation. */
export function encodeBase64(bytes: Uint8Array, maxLength = maxEncoded): string {
  const length = Math.ceil(bytes.length / 3) * 4
  checkLength(length, maxLength)
  // Avoid both a full-size binary string and spreading the entire input onto the stack.
  const chunk = new Uint8Array(Math.min(length, 16384))
  const parts: string[] = []
  let n = 0
  for (let i = 0; i < bytes.length; i += 3) {
    const word = bytes[i]! << 16 | (bytes[i + 1] ?? 0) << 8 | (bytes[i + 2] ?? 0)
    chunk[n++] = alphabet.charCodeAt(word >>> 18)
    chunk[n++] = alphabet.charCodeAt((word >>> 12) & 63)
    chunk[n++] = i + 1 < bytes.length ? alphabet.charCodeAt((word >>> 6) & 63) : padding
    chunk[n++] = i + 2 < bytes.length ? alphabet.charCodeAt(word & 63) : padding
    if (n === chunk.length) {
      parts.push(String.fromCharCode(...chunk))
      n = 0
    }
  }
  if (n) parts.push(String.fromCharCode(...chunk.subarray(0, n)))
  return parts.join('')
}

/** Reject non-canonical input, including misplaced padding and non-zero unused bits. */
export function decodeBase64(text: string, maxLength = maxEncoded): Uint8Array<ArrayBuffer> {
  checkLength(text.length, maxLength)
  if (text.length % 4) throw new Error('Неверная длина Base64.')
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0
  const bytes = new Uint8Array(text.length / 4 * 3 - pad)
  let word = 0, bits = 0, n = 0
  for (let i = 0; i < text.length - pad; i++) {
    const digit = digits[text.charCodeAt(i)]
    if (digit === undefined || digit < 0) throw new Error('Неверный символ Base64.')
    word = (word << 6) | digit
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes[n++] = word >>> bits
      word &= (1 << bits) - 1
    }
  }
  if (word) throw new Error('Неверное дополнение Base64.')
  return bytes
}
