// Riffinery - sample storage in IndexedDB, so dropped files and VST renders survive a reload.
'use strict';

const Store = (() => {
  let dbp = null;
  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open('tibdaw', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('samples', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function put(s) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction('samples', 'readwrite');
      const o = { id: s.id, data: s.data, rate: s.rate, name: s.name };
      if (s.data2) o.data2 = s.data2; // the right channel of a stereo recording
      t.objectStore('samples').put(o);
      t.oncomplete = () => res(); t.onerror = () => rej(t.error);
    });
  }
  async function get(id) {
    const d = await db();
    return new Promise((res, rej) => {
      const r = d.transaction('samples').objectStore('samples').get(id);
      r.onsuccess = () => res(r.result || null); r.onerror = () => rej(r.error);
    });
  }
  // any record (backups use this): { id, ... }
  async function putRaw(o) {
    const d = await db();
    return new Promise((res, rej) => { const t = d.transaction('samples', 'readwrite'); t.objectStore('samples').put(o); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
  }
  async function keys(prefix) {
    const d = await db();
    return new Promise((res, rej) => { const r = d.transaction('samples').objectStore('samples').getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff')); r.onsuccess = () => res(r.result || []); r.onerror = () => rej(r.error); });
  }
  async function del(id) {
    const d = await db();
    return new Promise((res, rej) => { const t = d.transaction('samples', 'readwrite'); t.objectStore('samples').delete(id); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
  }
  return { put, get, putRaw, keys, del };
})();
