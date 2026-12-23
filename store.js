// Books live only on this device: details in IndexedDB, audio in the browser's private file area (OPFS).

const CHUNK = 8 * 1024 * 1024;

const db = new Promise((resolve, reject) => {
  const open = indexedDB.open('audiobooks', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('books', { keyPath: 'id' });
  open.onsuccess = () => resolve(open.result);
  open.onerror = () => reject(open.error);
});

async function run(mode, action) {
  const tx = (await db).transaction('books', mode), request = action(tx.objectStore('books'));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export const allBooks = () => run('readonly', s => s.getAll());
const folder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('audio', { create: true });
const fileName = id => `${id}.m4a`;

export async function audioOf(id) {
  const file = await (await (await folder()).getFileHandle(fileName(id))).getFile();
  return file.slice(0, file.size, 'audio/mp4'); // Safari needs the type; the file name alone doesn't give it
}

export async function addBook(book, file, onProgress, signal) {
  const handle = await (await folder()).getFileHandle(fileName(book.id), { create: true });
  if (!handle.createWritable) throw new Error('This player needs iOS 26 or later.');
  const out = await handle.createWritable();
  try {
    for (let at = 0; at < file.size; at += CHUNK) {
      signal.throwIfAborted();
      await out.write(await file.slice(at, at + CHUNK).arrayBuffer());
      onProgress(Math.min(1, (at + CHUNK) / file.size));
    }
    await out.close();
  } catch (error) {
    await out.abort().catch(() => {});
    throw error;
  }
  const saved = (await handle.getFile()).size;
  if (saved !== file.size) throw new Error('The copy came out incomplete. Try importing it again.');
  await run('readwrite', s => s.put(book));
}

export async function removeBook(id) {
  await run('readwrite', s => s.delete(id));
  await (await folder()).removeEntry(fileName(id)).catch(() => {});
}

// An import that was cut off leaves audio with no book. Clear it so it doesn't hold space.
export async function sweep(books) {
  const known = new Set(books.map(b => fileName(b.id))), dir = await folder();
  for await (const name of dir.keys()) if (!known.has(name)) await dir.removeEntry(name).catch(() => {});
}

const get = (key, otherwise) => { try { return JSON.parse(localStorage.getItem(key)) ?? otherwise; } catch { return otherwise; } };
const set = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* full or blocked: carry on without it */ } };
export const positionOf = id => get(`position:${id}`, 0);
export const savePosition = (id, seconds) => set(`position:${id}`, Math.round(seconds * 10) / 10);
export const setting = (name, otherwise) => get(`setting:${name}`, otherwise);
export const saveSetting = (name, value) => set(`setting:${name}`, value);
