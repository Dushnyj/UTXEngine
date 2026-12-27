import { decodeBase64, encodeBase64, parseTemplate, serialize, validate } from '../graphics/index.ts'
import { packagePath } from '../transfer/paths.ts'
import { RENDERER_VERSION, SDK_CONTRACT_VERSION, SdkError, type Asset, type Fingerprint,
  type Operation, type Recipe } from './types.ts'

const MiB = 1024 * 1024
const maxDocument = 128 * MiB
const maxRaw = 256 * MiB
const fields = (item: object, allowed: string[]) => Object.keys(item).every(k => allowed.includes(k))
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const integer = (n: unknown, min: number, max: number) => Number.isInteger(n) && Number(n) >= min && Number(n) <= max
const flag = (v: unknown) => v === undefined || typeof v === 'boolean'
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(v)
export const digest = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)

export function filePath(path: string) {
  if (typeof path !== 'string') return undefined
  try { return packagePath(path) }
  catch { return undefined }
}

function check(ok: unknown, message: string, operation?: string): asserts ok {
  if (!ok) throw new SdkError({ code: 'invalid-recipe', stage: 'recipe', severity: 'error', message,
    ...(operation && { operation }) })
}

function validPin(p: Fingerprint) {
  return object(p) && fields(p, ['packageSha256','contentSha256','width','height','levels','format']) &&
    digest(p.packageSha256) && digest(p.contentSha256) && integer(p.width, 1, 4096) && integer(p.height, 1, 4096) &&
    integer(p.levels, 1, 13) && ['DXT1','DXT3','DXT5','G16','P8','RGBA8'].includes(p.format)
}

function protect<T>(work: () => T): T {
  try { return work() }
  catch (error) {
    if (error instanceof SdkError) throw error
    throw new SdkError({ code: 'invalid-recipe', stage: 'recipe', severity: 'error',
      message: error instanceof Error ? error.message : 'Invalid recipe' }, error)
  }
}

// Wire and in-memory forms share the same strict schema. Only binary assets need a codec.
function decode(input: unknown, wire: boolean): Recipe {
  check(object(input) && fields(input, ['version','contractVersion','rendererVersion','assets','operations']) &&
    input.version === 1 &&
    Array.isArray(input.assets) && input.assets.length <= 8192 &&
    Array.isArray(input.operations) && input.operations.length <= 100000, 'Invalid recipe version, fields or counts')
  check(input.contractVersion === undefined || input.contractVersion === SDK_CONTRACT_VERSION,
    'Unsupported SDK contract version')
  check(input.rendererVersion === undefined || input.rendererVersion === RENDERER_VERSION,
    'Unsupported rendering algorithm version')
  const ids = new Set<string>()
  const assets: Asset[] = []
  let raw = 0
  for (const asset of input.assets as Asset[]) {
    check(object(asset) && id(asset.id) && !ids.has(asset.id), 'Invalid or duplicate asset ID')
    ids.add(asset.id)
    if (asset.kind === 'template') {
      check(fields(asset, ['id','kind','template']), 'Unknown template fields')
      const template = wire ? parseTemplate(JSON.stringify(asset.template)) : asset.template
      raw += validate(template).raw
      assets.push({ id: asset.id, kind: 'template', template })
    } else {
      check(asset.kind === 'png' && fields(asset, ['id','kind','png','fit','smooth']) &&
        ['exact','fit','crop','stretch'].includes(asset.fit) && typeof asset.smooth === 'boolean', 'Invalid PNG settings')
      const png = wire && typeof asset.png === 'string' ? decodeBase64(asset.png) : asset.png
      check(png instanceof Uint8Array && png.length > 0 && png.length <= 72 * MiB, 'Invalid PNG asset')
      raw += png.length
      assets.push({ ...asset, png })
    }
    check(raw <= maxRaw, 'Recipe exceeds the binary asset budget')
  }
  const operations = input.operations as Operation[]
  const used = new Set<string>()
  for (const op of operations) {
    check(object(op) && id(op.id) && !used.has(op.id), 'Invalid or duplicate operation ID')
    used.add(op.id)
    check(fields(op, ['id','file','texture','level','asset','enabled','expected','pendingPin','allowResize']) &&
      ids.has(op.asset) && filePath(op.file) && typeof op.texture === 'string' &&
      op.texture.length <= 1024 && op.texture.length && !/[\u0000-\u001f]/.test(op.texture) &&
      integer(op.level, 0, 12) && flag(op.enabled) && flag(op.allowResize) &&
      (op.pendingPin === undefined || (op.pendingPin === true && op.expected === undefined)) &&
      (op.expected === undefined || validPin(op.expected)), 'Invalid operation or missing asset', op.id)
  }
  return { version: 1, contractVersion: SDK_CONTRACT_VERSION, rendererVersion: RENDERER_VERSION, assets, operations }
}

/** Validates and copies the recipe. Migration never reads a source or changes a fingerprint. */
export function migrateRecipe(recipe: Recipe): Recipe {
  return protect(() => structuredClone(decode(recipe, false)))
}

/** Bind only the reviewed operation to the exact observed bytes, never to a future read. */
export function acceptFingerprint(recipe: Recipe, operationId: string, observed: Fingerprint): Recipe {
  const updated = migrateRecipe(recipe)
  const op = updated.operations.find(item => item.id === operationId)
  check(op && validPin(observed), 'Unknown operation or invalid fingerprint', operationId)
  op.expected = { ...observed }
  delete op.pendingPin
  return updated
}

export function parseRecipe(text: string): Recipe {
  return protect(() => {
    check(typeof text === 'string' && text.length <= maxDocument && new TextEncoder().encode(text).length <= maxDocument,
      'Recipe exceeds 128 MiB')
    return decode(JSON.parse(text), true)
  })
}

export function serializeRecipe(recipe: Recipe): string {
  return protect(() => {
    const { operations, assets, ...versions } = decode(recipe, false)
    let remaining = maxDocument
    const encoded = assets.map(asset => {
      const item = asset.kind === 'template' ? { ...asset, template: JSON.parse(serialize(asset.template)) as unknown }
        : { ...asset, png: encodeBase64(asset.png) }
      remaining -= JSON.stringify(item).length
      check(remaining >= 0, 'Recipe exceeds 128 MiB')
      return item
    })
    const text = JSON.stringify({ ...versions, assets: encoded, operations })
    check(new TextEncoder().encode(text).length <= maxDocument, 'Recipe exceeds 128 MiB')
    return text
  })
}
