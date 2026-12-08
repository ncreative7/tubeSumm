/* 사용자가 고른 폴더에 기록·설정을 파일로 저장하고 되돌리는 도구 (설정 화면·백그라운드가 함께 쓴다).
   폴더 손잡이는 이 확장 안(IndexedDB)에만 기억된다. 확장을 지우면 손잡이는 사라지지만 폴더의 파일은 남는다. */
globalThis.TSFolder = (() => {
  const DB = 'tubeSumm-folders';
  const openDb = () => new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('h');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  async function idb(mode, fn) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const t = db.transaction('h', mode);
      const q = fn(t.objectStore('h'));
      t.oncomplete = () => { db.close(); resolve(q && q.result); };
      t.onerror = () => { db.close(); reject(t.error); };
    });
  }
  const getHandle = (name) => idb('readonly', (s) => s.get(name));
  const setHandle = (name, h) => idb('readwrite', (s) => s.put(h, name));

  // 손잡이와 허용 상태. ask=true 는 버튼을 누른 직후에만 쓴다 (허용창이 뜬다)
  async function perm(name, ask) {
    const h = await getHandle(name);
    if (!h) return { h: null, state: 'none' };
    let state = await h.queryPermission({ mode: 'readwrite' });
    if (state !== 'granted' && ask) state = await h.requestPermission({ mode: 'readwrite' });
    return { h, state };
  }

  // 폴더에 저장할 항목: 영상 요약·메모·타임라인·스크립트 기록과 설정
  const isSaved = (k) => k === 'settings' || /^(summ|note|tr|trx):/.test(k);
  const fileOf = (k) => k.replace(/[^\w.-]/g, '_') + '.json';
  const RECORDS = '기록';

  async function writeText(dir, name, text) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(text);
    await w.close();
  }
  async function recordsDir(root) { return root.getDirectoryHandle(RECORDS, { create: true }); }
  const dirFor = async (root, k) => (k === 'settings' ? root : recordsDir(root));

  // 바뀐 항목만 저장하거나 (값이 undefined 면 파일을 지운다)
  async function saveMap(root, map) {
    let n = 0;
    for (const [k, v] of map) {
      const dir = await dirFor(root, k);
      if (v === undefined) {
        try { await dir.removeEntry(fileOf(k)); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
      } else {
        await writeText(dir, fileOf(k), JSON.stringify({ key: k, value: k === 'settings' ? { ...v, apiKey: '' } : v }));
        n++;
      }
    }
    return n;
  }
  // 지금 크롬에 있는 항목을 모두 저장한다 (폴더의 파일을 지우지는 않는다)
  async function saveAll(root, replayDeletes = true) {
    const all = await chrome.storage.local.get(null);
    const map = new Map(Object.keys(all).filter(isSaved).map((k) => [k, all[k]]));
    const deleted = Object.keys(all).filter((k) => k.startsWith('folder:deleted:'));
    for (const marker of deleted) {
      const key = marker.slice('folder:deleted:'.length);
      if (replayDeletes && isSaved(key) && !(key in all)) map.set(key, undefined);
    }
    const n = await saveMap(root, map);
    if (deleted.length) await chrome.storage.local.remove(deleted);
    await chrome.storage.local.remove(['folder:pending', 'folder:err']);
    return n;
  }

  // 폴더의 파일을 읽는다 → [{ key, value }]
  async function readAll(root) {
    const out = [];
    const readDir = async (dir) => {
      for await (const [name, h] of dir.entries()) {
        if (h.kind !== 'file' || !name.endsWith('.json')) continue;
        try {
          const j = JSON.parse(await (await h.getFile()).text());
          if (j && typeof j.key === 'string' && isSaved(j.key) && 'value' in j) out.push(j);
        } catch { /* 깨진 파일은 건너뛴다 */ }
      }
    };
    await readDir(root);
    try { await readDir(await root.getDirectoryHandle(RECORDS)); } catch { /* 기록 폴더가 아직 없다 */ }
    return out;
  }
  // 폴더에서 되돌린다. 크롬에 이미 있는 기록은 그대로 두고, 없는 것만 채운다. includeSettings 면 설정도 폴더 것으로 바꾼다
  async function loadAll(root, includeSettings) {
    const items = await readAll(root);
    const have = await chrome.storage.local.get(items.map((i) => i.key));
    const put = {};
    let rec = 0;
    for (const i of items) {
      if (i.key === 'settings') { if (includeSettings) {
        const sameServer = have.settings?.provider === i.value.provider && have.settings?.baseUrl === i.value.baseUrl;
        put.settings = { ...i.value, apiKey: sameServer ? have.settings.apiKey : '' };
      } continue; }
      if (!(i.key in have)) { put[i.key] = i.value; if (/^summ:/.test(i.key)) rec++; }
    }
    if (Object.keys(put).length) await chrome.storage.local.set(put);
    return { rec, total: items.length, settings: !!put.settings };
  }

  return { getHandle, setHandle, perm, isSaved, saveMap, saveAll, readAll, loadAll };
})();
