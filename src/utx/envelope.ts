import { Reader, UtxError, type ByteSource } from './binary.ts'

const signature = 'GamekitData121'
const prefix = Uint8Array.from([...signature].flatMap(c => [c.charCodeAt(0), 0]))

export const FILE_PREFIX_BYTES = prefix.length
// The opaque footer is not part of the Unreal object space.
export const FILE_FOOTER_BYTES = 20
export const MAX_FILE_BYTES = 192 * 1024 * 1024

// The version-121 file representation depends on the original basename.
// Never infer a different name from the payload or silently retry another profile.
export function validateFilename(filename: string) {
  if (typeof filename !== 'string' || !/^[\w-]+\.utx$/i.test(filename) || filename.length > 255) {
    throw new UtxError('profile', 'Expected the original UTX basename, not a path')
  }
}

function nameCode(filename: string): number {
  validateFilename(filename)
  let sum = 0
  for (const ch of filename.toLowerCase()) sum += ch.charCodeAt(0)
  return sum & 0xff
}

function transcode121(filename: string, source: Uint8Array, target: Uint8Array) {
  const code = nameCode(filename)
  for (let i = 0; i < source.length; i++) target[i] = source[i]! ^ code
}

export interface Envelope extends ByteSource {
  readonly container: 'Unreal' | 'GamekitData121'
  readonly prefix: number
}

function isUnreal(file: Uint8Array) {
  return file.length >= 4 && new DataView(file.buffer, file.byteOffset, 4).getUint32(0, true) === 0x9e2a83c1
}

export function readEnvelope(filename: string, file: Uint8Array): Envelope {
  const code = nameCode(filename)
  if (file.length > MAX_FILE_BYTES || file.length < 64) throw new UtxError('bounds', 'Invalid file size')
  if (isUnreal(file)) {
    return { container: 'Unreal', prefix: 0, length: file.length, byte: i => file[i]! }
  }
  if (!prefix.every((octet, i) => file[i] === octet)) {
    throw new UtxError('container', 'Unsupported UTX container')
  }
  // A view, not a decoded copy of every object. Skipping a mip does not touch its payload.
  const body: Envelope = {
    container: 'GamekitData121', prefix: prefix.length,
    length: file.length - prefix.length,
    byte: i => file[prefix.length + i]! ^ code,
  }
  if (new Reader(body).u32() !== 0x9e2a83c1) {
    throw new UtxError('profile', 'Invalid Unreal signature or incorrect original filename')
  }
  return body
}

export function readLevel(filename: string, file: Uint8Array, offset: number, length: number) {
  if (isUnreal(file)) return new Uint8Array(file.subarray(offset, offset + length))
  const result = new Uint8Array(length)
  transcode121(filename, file.subarray(offset, offset + length), result)
  return result
}

export function writeLevel(filename: string, file: Uint8Array, offset: number, data: Uint8Array) {
  const raw = isUnreal(file)
  if (offset < (raw ? 0 : prefix.length) + 64 || offset + data.length > file.length) {
    throw new UtxError('bounds', 'Level outside package body')
  }
  if (raw) file.set(data, offset)
  else transcode121(filename, data, file.subarray(offset, offset + data.length))
}
