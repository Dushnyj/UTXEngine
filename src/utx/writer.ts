import { UtxError } from './binary.ts'
import { MAX_FILE_BYTES } from './envelope.ts'

/** One layout routine for measuring, emitting, and comparing against an existing
 * file. A comparison never writes to the original or copies its mip payloads. */
export class Writer {
  readonly #output: Uint8Array | undefined
  readonly #compare: boolean
  #at = 0

  constructor(output?: Uint8Array, compare = false) {
    this.#output = output
    this.#compare = compare
  }

  get position() { return this.#at }

  #advance(n: number) {
    const start = this.#at
    this.#at += n
    if (this.#at > MAX_FILE_BYTES) throw new UtxError('bounds', 'Package too large')
    if (this.#output && this.#at > this.#output.length) throw new UtxError('verify', 'Unexpected package size')
    return start
  }

  byte(value: number) {
    const i = this.#advance(1)
    if (!this.#output) return
    if (!this.#compare) this.#output[i] = value
    else if (this.#output[i] !== value) throw new UtxError('profile', 'Unsupported package layout', i)
  }

  u32(n: number) {
    this.byte(n & 255)
    this.byte(n >>> 8 & 255)
    this.byte(n >>> 16 & 255)
    this.byte(n >>> 24)
  }

  index(n: number) {
    let v = Math.abs(n)
    if (!Number.isInteger(n) || v > 0x7fffffff) throw new UtxError('encoding', 'Invalid CompactIndex')
    this.byte((n < 0 ? 128 : 0) | (v >= 64 ? 64 : 0) | (v & 63))
    v >>>= 6
    while (v) {
      this.byte((v >= 128 ? 128 : 0) | (v & 127))
      v >>>= 7
    }
  }

  ascii(value: string) {
    this.index(value.length + 1)
    for (let i = 0; i < value.length; i++) this.byte(value.charCodeAt(i))
    this.byte(0)
  }

  bytes(data: Uint8Array) {
    const at = this.#advance(data.length)
    const target = this.#output
    if (!target) return
    if (!this.#compare) target.set(data, at)
    else if (target.buffer !== data.buffer || target.byteOffset + at !== data.byteOffset) {
      for (let i = 0; i < data.length; i++) {
        if (target[at + i] !== data[i]) throw new UtxError('profile', 'Unsupported package payload', at + i)
      }
    }
  }
}

export function indexSize(n: number) {
  const v = Math.abs(n)
  return v < 64 ? 1 : v < 8192 ? 2 : v < 1048576 ? 3 : v < 134217728 ? 4 : 5
}
