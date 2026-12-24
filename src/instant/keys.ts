// Trading keys, kept in this browser. Its own scripts cannot read a key, only sign with it.
import { getAddressFromPublicKey, type Address } from '@solana/addresses'
import { createSignerFromKeyPair } from '@solana/signers'

const storeName = 'trading-keys'

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('wyklo-instant', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}
async function use<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const change = db.transaction(storeName, mode)
      const request = act(change.objectStore(storeName))
      change.oncomplete = () => resolve(request.result)
      change.onerror = change.onabort = () => reject(change.error)
    })
  } finally {
    db.close()
  }
}

// Make a key and save it before anyone approves it, so an approval is never for a key that was lost.
export async function newTradingKey() {
  const pair = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify'])
  const key = await getAddressFromPublicKey(pair.publicKey)
  await use('readwrite', (store) => store.put(pair, key))
  return key
}

// The key at this address, if this browser made it.
export async function tradingKey(key: Address) {
  const pair = await use<CryptoKeyPair | undefined>('readonly', (store) => store.get(key))
  return pair && createSignerFromKeyPair(pair)
}

export const forgetTradingKey = (key: Address) => use('readwrite', (store) => store.delete(key))
