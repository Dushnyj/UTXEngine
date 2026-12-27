/** Primitive operations for integrations preserving encoded levels. Use openUtx
 * or the workspace SDK when the caller does not already own a package layout. */
export { Reader, UtxError, type ByteSource } from './utx/binary.ts'
export { readDirectory, type TextureExport } from './utx/directory.ts'
export { FILE_PREFIX_BYTES, FILE_FOOTER_BYTES, readEnvelope, readLevel, writeLevel, type Envelope } from './utx/envelope.ts'
export { byteLength, readTexture, type MipLevel, type TextureFormat, type TextureInfo } from './utx/texture.ts'
export { decode, encodePixels, encodeChanges, dxtMipParent, nextMip, type Pixels } from './utx/pixels.ts'
