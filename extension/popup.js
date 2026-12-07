/* 팝업: 지금까지 만든 요약 기록 보기·내보내기·삭제 */
const listEl = document.getElementById('list');

async function allRecords(includeNotesOnly = false) {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((key) => key.startsWith('summ:'));
  if (includeNotesOnly) {
    for (const key of Object.keys(all)) {
      if (/^note:summ:[A-Za-z0-9_-]{11}$/.test(key) && all[key] && !all[key.slice(5)]) keys.push(key.slice(5));
    }
  }
  return keys.map((key) => ({
    ...(all[key] || { videoId: key.slice(5), title: key.slice(5) }),
    note: all['note:' + key] || '',
  })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function render() {
  const recs = await allRecords();
  listEl.replaceChildren();
  document.getElementById('total').textContent = recs.length ? `${recs.length}개 저장됨` : '';
  if (!recs.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    const text = document.createElement('p');
    text.textContent = '아직 저장한 요약이 없어요. 유튜브 영상 옆 패널에서 요약을 시작해 보세요.';
    const start = document.createElement('button');
    start.className = 'btn';
    start.textContent = '유튜브에서 시작하기';
    start.addEventListener('click', () => chrome.tabs.create({ url: 'https://www.youtube.com/' }));
    d.append(text, start);
    listEl.append(d);
    return;
  }
  for (const r of recs) {
    const item = document.createElement('article');
    item.className = 'item';
    const record = document.createElement('a');
    record.className = 'record';
    record.href = TS.videoUrl(r.videoId);
    record.target = '_blank';
    record.rel = 'noopener';
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = r.title || r.videoId;
    t.title = r.title || r.videoId;
    const m = document.createElement('span');
    m.className = 'm';
    const when = document.createElement('span');
    when.textContent = [r.createdAt && new Date(r.createdAt).toLocaleDateString('ko-KR')].filter(Boolean).join(' · ');
    m.append(when);
    record.append(t, m);
    item.append(record);
    const del = document.createElement('button');
    del.className = 'delete';
    del.textContent = '삭제';
    del.setAttribute('aria-label', `${t.textContent} 요약 삭제`);
    del.addEventListener('click', async () => {
      if (!confirm('선택한 영상 요약을 삭제할까요?')) return;
      await chrome.storage.local.remove(TS.recordKey(r));
      render();
    });
    item.append(del);
    listEl.append(item);
  }
}

document.getElementById('expMd').addEventListener('click', async () => {
  const recs = await allRecords(true);
  download('tubeSumm-요약모음.md', recs.map((r) => TS.toMarkdown(r, r.note)).join('\n\n---\n\n'), 'text/markdown;charset=utf-8');
});
document.getElementById('expJson').addEventListener('click', async () => {
  download('tubeSumm-백업.json', JSON.stringify(await allRecords(true), null, 2), 'application/json');
});
// 작업공간은 설정 화면의 한 메뉴다
function workspaceUrl(key) {
  return chrome.runtime.getURL('options.html') + '#workspace' + (key ? '/' + encodeURIComponent(key) : '');
}

document.getElementById('openWorkspace').addEventListener('click', () => chrome.tabs.create({ url: workspaceUrl() }));
document.getElementById('opt').addEventListener('click', () => chrome.runtime.openOptionsPage());

render();

// 새 버전이 있으면 맨 위에 알려 준다 (확인은 백그라운드가 12시간마다 조용히 해 둔다)
chrome.storage.local.get('upd:last').then(({ 'upd:last': last }) => {
  const now = chrome.runtime.getManifest().version;
  if (!last || TS.cmpVersion(last.version, now) <= 0) return;
  document.getElementById('updText').textContent = `새 버전 ${last.version}이 있어요. 지금은 ${now}이에요.`;
  document.getElementById('updGo').addEventListener('click', () => {
    const link = last.zip || last.page;
    if (link) chrome.tabs.create({ url: link }); else chrome.runtime.openOptionsPage();
  });
  document.getElementById('upd').hidden = false;
});
