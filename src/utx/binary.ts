export type ErrorCode = 'bounds' | 'encoding' | 'container' | 'profile' | 'directory' | 'texture' | 'edit' | 'verify'

export class UtxError extends Error {
  readonly code: ErrorCode
  readonly offset: number | undefined

  constructor(code: ErrorCode, message: string, offset?: number) {
    super(offset === undefined ? message : `${message} (package +0x${offset.toString(16)})`)
    this.name = 'UtxError'
    this.code = code
    this.offset = offset
  }
}

export interface ByteSource {
  readonly length: number
  byte(at: number): number
}

/** All cursors use absolute package offsets, excluding the outer file envelope. */
export class Reader {
  readonly #view: ByteSource
  readonly #end: number
  #at: number

  constructor(bytes: ByteSource | Uint8Array, start = 0, end = bytes.length) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || start > end || end > bytes.length) {
      throw new UtxError('bounds', 'Invalid byte range', start)
    }
    this.#view = bytes instanceof Uint8Array
      ? { length: bytes.length, byte: i => bytes[i]! }
      : bytes
    this.#at = start
    this.#end = end
  }

  get position() { return this.#at }
  get remaining() { return this.#end - this.#at }

  skip(size: number): number {
    if (!Number.isSafeInteger(size) || size < 0 || size > this.remaining) {
      throw new UtxError('bounds', 'Read outside record', this.#at)
    }
    const start = this.#at
    this.#at += size
    return start
  }

  u8() { return this.#view.byte(this.skip(1)) }
  u16() {
    const at = this.skip(2)
    return this.#view.byte(at) | (this.#view.byte(at + 1) << 8)
  }
  i32() { return this.u16() | (this.u16() << 16) }
  u32() { return this.i32() >>> 0 }

  // UE1/UE2 CompactIndex has a sign bit and six data bits in the first byte.
  index(): number {
    const start = this.#at
    const first = this.u8()
    let value = first & 0x3f
    if (first & 0x40) {
      for (let shift = 6; shift <= 27; shift += 7) {
        const octet = this.u8()
        if (octet === 0 || (shift === 27 && octet > 15)) {
          throw new UtxError('encoding', 'Invalid CompactIndex', start)
        }
        value += (octet & 0x7f) * 2 ** shift
        if (!(octet & 0x80)) break
      }
    }
    if (first === 0x80) throw new UtxError('encoding', 'Negative zero index', start)
    return first & 0x80 ? -value : value
  }

  count(max: number): number {
    const n = this.index()
    if (n < 0 || n > max) throw new UtxError('bounds', 'Invalid array length', this.#at)
    return n
  }

  // FString length includes the null terminator. Negative lengths count UTF-16 units.
  string(limit: number): string {
    const n = this.index()
    if (n === 0) return ''
    if (Math.abs(n) > limit) throw new UtxError('bounds', 'String too long', this.#at)
    let value = ''
    for (let i = 0; i < Math.abs(n); i++) {
      const ch = n < 0 ? this.u16() : this.u8()
      if ((ch === 0) !== (i === Math.abs(n) - 1)) {
        throw new UtxError('encoding', 'Invalid string terminator', this.#at)
      }
      if (ch) value += String.fromCharCode(ch)
    }
    return value
  }
}
