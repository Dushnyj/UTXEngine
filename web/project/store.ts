export type Recent = { id: string; updated: number; names: string[]; blob: Blob; unfinished: boolean }
const table = 'recent'

async function access(write: boolean, action: (store: IDBObjectStore) => void) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('utx-engine.projects', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(table, { keyPath: 'id' })
      .createIndex('updated', 'updated')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(table, write ? 'readwrite' : 'readonly')
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error ?? new Error('Не удалось сохранить проект в браузере.'))
      action(tx.objectStore(table))
    })
  } finally { db.close() }
}

export async function recentProjects() {
  let records: Recent[] = []
  await access(false, store => {
    const request = store.index('updated').getAll()
    request.onsuccess = () => { records = request.result.reverse() }
  })
  return records
}

export const forgetProject = (id: string) => access(true, store => store.delete(id))

export function rememberProject(project: Recent, signal: AbortSignal) {
  return access(true, store => {
    if (signal.aborted) return
    store.put(project)
    const request = store.index('updated').getAllKeys()
    request.onsuccess = () => {
      for (const id of request.result.slice(0, -5)) store.delete(id)
    }
  })
}
