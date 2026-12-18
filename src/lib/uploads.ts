/**
 * Uploaded image bytes live in IndexedDB (data URLs), not localStorage.
 * A tiny in-memory map mirrors them so rendering stays synchronous.
 */

const DB_NAME = 'mosaic-uploads';
const STORE = 'uploads';
const mem = new Map<string, string>();
let loaded = false;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB failed'));
  });
}

export async function loadUploads(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readonly');
      const store = tx.objectStore(STORE);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (cur) {
          if (typeof cur.value === 'string') mem.set(String(cur.key), cur.value);
          cur.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
    db.close();
  } catch {
    // Private mode or blocked storage — uploads simply live for this session.
  }
}

export function getUpload(id: string): string | undefined {
  return mem.get(id);
}

export async function saveUpload(id: string, dataUrl: string): Promise<void> {
  mem.set(id, dataUrl);
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(dataUrl, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
    db.close();
  } catch {
    // keep in memory only
  }
}

export async function deleteUpload(id: string): Promise<void> {
  mem.delete(id);
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
    db.close();
  } catch {
    // ignore
  }
}

export function uploadIdsInMemory(): string[] {
  return [...mem.keys()];
}
