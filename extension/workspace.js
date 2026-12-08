const $ = (id) => document.getElementById(id);
const library = $('records');
const details = $('detail');
let rows = [];
let selected = new URLSearchParams(location.search).get('record');
let activeTab = 'key';
const drafts = new Map(); // 저장 전 메모 초안(자료별)
let toastTimer = 0;

// 영상 페이지 패널과 같은 선 아이콘 (24 격자, 선 2, 둥근 끝)
const ICONS = {
  open: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  copy: ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
  download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5', 'M12 15V3'],
  save: ['M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7', 'M7 3v4a1 1 0 0 0 1 1h7'],
  note: ['M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7', 'M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z'],
  trash: ['M3 6h18', 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6', 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2', 'M10 11v6', 'M14 11v6'],
};

function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ic');
  for (const d of ICONS[name]) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

function node(tag, text, attributes = {}) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
  return el;
}

function button(text, action, attributes) {
  const el = node('button', text, { type: 'button', ...attributes });
  el.addEventListener('click', action);
  return el;
}

// 이름 대신 아이콘만 보이는 버튼 (이름은 툴팁·접근성용)
function iconButton(name, label, action, extra = {}) {
  const el = node('button', null, { type: 'button', class: 'icon-btn', title: label, 'aria-label': label, ...extra });
  el.append(icon(name));
  if (action) el.addEventListener('click', action);
  return el;
}

// 진행 중("…"으로 끝남) 안내는 유지하고, 결과 안내는 잠시 뒤 사라진다
function status(message) {
  $('message').textContent = message;
  clearTimeout(toastTimer);
  if (message && !/…$/.test(message)) toastTimer = setTimeout(() => { $('message').textContent = ''; }, 5000);
}

function setView(view) {
  document.body.dataset.view = view;
  if (view === 'read') details.closest('.stage').scrollTo(0, 0);
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const a = node('a', '', { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function refresh(refreshDetail = true) {
  const all = await chrome.storage.local.get(null);
  const previous = selected;
  const keys = Object.keys(all).filter((key) => /^summ:[A-Za-z0-9_-]{11}$/.test(key));
  for (const key of Object.keys(all)) {
    if (/^note:summ:[A-Za-z0-9_-]{11}$/.test(key) && all[key] && !keys.includes(key.slice(5))) keys.push(key.slice(5));
  }
  rows = keys.map((key) => ({
    key, rec: all[key] || { videoId: key.slice(5), title: key.slice(5) },
    note: all['note:' + key] || '', script: all['tr:' + key] || [], scriptT: all['trx:' + key] || null,
  })).sort((a, b) => (b.rec.createdAt || 0) - (a.rec.createdAt || 0));
  if (!rows.some((row) => row.key === selected)) selected = rows[0]?.key;
  renderList();
  if (refreshDetail || previous !== selected) renderDetail();
}

// 저장하지 않은 메모를 버려도 되는지 화면 안 확인창으로 묻는다
function confirmDiscard(question) {
  return TSDialog.confirm({ title: '메모를 저장하지 않았어요', message: '[확인]을 누르면 작성 중이던 메모가 사라져요.\n' + question, ok: '확인', cancel: '취소' });
}
// 설정 화면이 다른 메뉴로 넘어가기 전에 물어볼 수 있게 내보낸다
window.tsDrafts = { has: () => drafts.size > 0, clear: () => { drafts.clear(); renderDetail(); } };

function renderList() {
  const query = $('query').value.trim().toLocaleLowerCase();
  const list = rows.filter(({ rec, note }) => {
    const text = [rec.title, rec.result?.overview, ...(rec.result?.key_points || []), note].join(' ').toLocaleLowerCase();
    return text.includes(query);
  });
  const sort = $('sort').value;
  const byTitle = (x, y) => String(x.rec.title || '').localeCompare(String(y.rec.title || ''), 'ko');
  list.sort(sort === 'old' ? (x, y) => (x.rec.createdAt || 0) - (y.rec.createdAt || 0)
    : sort === 'title' ? byTitle
    : sort === 'memo' ? (x, y) => Boolean(y.note) - Boolean(x.note) || (y.rec.createdAt || 0) - (x.rec.createdAt || 0)
    : (x, y) => (y.rec.createdAt || 0) - (x.rec.createdAt || 0));
  $('count').textContent = list.length === rows.length ? String(rows.length) : `${list.length} / ${rows.length}`;
  library.replaceChildren();
  if (!list.length) library.append(node('p', rows.length ? '조건에 맞는 자료가 없어요.' : '아직 저장한 자료가 없어요. 유튜브 영상에서 요약해 보세요.', { class: 'empty' }));
  for (const row of list) {
    const item = node('button', null, { type: 'button', class: 'rec', 'aria-current': String(row.key === selected) });
    item.addEventListener('click', async () => {
      if (selected !== row.key) {
        // 저장하지 않은 메모가 있으면 알리고, 확인하면 그 메모를 버린다
        if (drafts.has(selected)) {
          if (!(await confirmDiscard('다른 영상으로 이동할까요?'))) return;
          drafts.delete(selected);
        }
        library.querySelector('[aria-current="true"]')?.setAttribute('aria-current', 'false');
        item.setAttribute('aria-current', 'true');
        selected = row.key;
        activeTab = 'key';
        renderDetail();
      }
      setView('read');
    });
    const meta = node('span', null, { class: 'rec-meta' });
    meta.append(node('span', row.rec.createdAt ? new Date(row.rec.createdAt).toLocaleDateString('ko-KR') : ''));
    if (row.note) { const m = node('span', null, { class: 'has-note', title: '메모 있음' }); m.append(icon('note')); meta.append(m); }
    // 영상은 유튜브 대표 이미지를, 이미지를 못 불러오면 빈 칸을 보여 준다
    const thumb = node('span', null, { class: 'rec-thumb' });
    if (row.rec.videoId) {
      const img = node('img', null, { src: 'https://i.ytimg.com/vi/' + row.rec.videoId + '/mqdefault.jpg', alt: '', loading: 'lazy' });
      img.addEventListener('error', () => img.remove());
      thumb.append(img);
    }
    const text = node('span', null, { class: 'rec-text' });
    text.append(node('span', row.rec.title || row.rec.videoId, { class: 'rec-title' }), meta);
    item.append(thumb, text);
    library.append(item);
  }
}

function reference(rec, ref) {
  return node('a', TS.fmt(ref), { href: TS.videoUrl(rec.videoId, ref), class: 'ref', target: '_blank', rel: 'noopener', title: '이 시간부터 영상 보기' });
}

// 스크립트는 패널과 같이 20초·600자 단위로 묶어 보여 준다
// 스크립트: AI 번역이 저장돼 있으면 번역을, 원문 보기를 눌렀으면 원문을 보여 준다
let showOriginalScript = false;
function scriptBlocks(row) {
  if (row.scriptT?.blocks?.length && !showOriginalScript) return row.scriptT.blocks;
  return row.script.length ? TS.blocks(row.script, 20, 600) : [];
}

function renderResult(view, row) {
  const { rec } = row;
  const result = rec.result;
  view.replaceChildren();
  view.className = 'read';
  if (activeTab === 'key') {
    // 자막이 없어 설명란으로 만든 요약은 먼저 알린다
    if (rec.basis === 'description') view.append(node('p', '자막이 없어 제목·설명란만 보고 만든 요약이에요. 실제 영상 내용과 다를 수 있어요.', { class: 'notice' }));
    if (result.overview) {
      const overview = node('div', null, { class: 'overview' });
      overview.append(node('h3', '전체 요약'), node('p', result.overview));
      view.append(overview);
    }
    const list = node('ol', null, { class: 'points' });
    for (const point of result.key_points || []) list.append(node('li', point));
    view.append(list);
    return;
  }
  if (activeTab === 'script') {
    const blocks = scriptBlocks(row);
    if (!blocks.length) {
      view.append(node('p', '이 영상의 스크립트는 아직 저장되지 않았어요. 영상 페이지에서 요약하거나 스크립트 탭을 한 번 열면 여기에도 저장돼요.', { class: 'empty' }));
      return;
    }
    if (row.scriptT?.blocks?.length) {
      const bar = node('div', null, { class: 'txbar' });
      bar.append(
        node('span', showOriginalScript ? '영상 원문이에요.' : `AI 번역이에요 (${row.scriptT.model || ''}). 어색한 곳은 원문을 보세요.`, { class: 'muted' }),
        button(showOriginalScript ? '번역 보기' : '원문 보기', () => { showOriginalScript = !showOriginalScript; renderResult(view, row); }, { class: 'btn' }));
      view.append(bar);
    }
    for (const b of blocks) {
      const item = node('article', null, { class: 'entry' });
      item.append(reference(rec, b.start), node('p', b.text, { class: 'script-line' }));
      view.append(item);
    }
    return;
  }
  const sections = result[activeTab] || [];
  if (!sections.length) view.append(node('p', rec.basis === 'description' ? '설명란에 이 항목을 만들 정보가 없었어요.' : '아직 만드는 중이거나 만들지 못했어요. 잠시 뒤 다시 열어 보거나, 영상 페이지에서 다시 요약해 주세요.', { class: 'empty' }));
  for (const x of sections) {
    const item = node('article', null, { class: 'entry' });
    const body = node('div');
    body.append(node('h3', x.title), node('p', x.summary));
    item.append(reference(rec, x.t), body);
    view.append(item);
  }
}

// 열려 있는 탭의 내용을 글로 만든다 (복사·저장 공용). 패널과 같은 규칙
function tabText(row) {
  const { rec } = row;
  const r = rec.result || {};
  const time = TS.fmt;
  if (activeTab === 'script') return ['스크립트', scriptBlocks(row).map((b) => `[${time(b.start)}] ${b.text}`).join('\n')];
  if (activeTab === 'timeline') return ['타임라인', (r.timeline || []).map((x) => `[${time(x.t)}] ${x.title}\n${x.summary}`).join('\n\n')];
  return ['핵심 요약', [r.overview, ...(r.key_points || []).map((p, i) => `${i + 1}. ${p}`)].filter(Boolean).join('\n')];
}

function renderDetail() {
  const row = rows.find((item) => item.key === selected);
  details.replaceChildren();
  if (!row) {
    details.append(node('p', '저장한 요약이나 메모를 선택하면 여기에서 볼 수 있어요.', { class: 'empty' }));
    return;
  }
  const { rec, key } = row;
  const result = rec.result;

  const head = node('header', null, { class: 'doc-head' });
  const meta = node('p', null, { class: 'rec-meta' });
  meta.append(node('span', [rec.basis === 'description' ? '설명란 요약' : '', TS.languages[rec.lang], rec.createdAt ? new Date(rec.createdAt).toLocaleDateString('ko-KR') : '', rec.model].filter(Boolean).join(' · ')));
  const actions = node('div', null, { class: 'actions' });
  actions.append(iconButton('open', '영상 열기', () => window.open(TS.videoUrl(rec.videoId), '_blank', 'noopener')));
  if (result) {
    actions.append(
      iconButton('copy', '열린 탭 복사', async () => {
        const [name, text] = tabText(row);
        if (!text) { status(`복사할 ${name} 내용이 없어요.`); return; }
        try {
          await navigator.clipboard.writeText(text);
          status(`복사했어요: ${name}`);
        } catch {
          status('브라우저에서 복사하지 못했어요.');
        }
      }),
      iconButton('download', '열린 탭 내려받기', () => {
        const [name, text] = tabText(row);
        if (!text) { status(`저장할 ${name} 내용이 없어요.`); return; }
        download(`${(rec.title || 'tubeSumm').replace(/[\\/:*?"<>|]/g, '_')} - ${name}.md`, `# ${rec.title || ''}\n\n## ${name}\n\n${text}\n`);
      }),
    );
  }
  actions.append(iconButton('trash', '이 기록 삭제', async () => {
    if (!(await TSDialog.confirm({ title: '이 영상 기록을 삭제할까요?', message: '요약과 메모가 함께 지워져요.', ok: '삭제', cancel: '취소' }))) return;
    try {
      await chrome.storage.local.remove([key, 'note:' + key, 'tr:' + key, 'trx:' + key]);
      drafts.delete(key);
      setView('list');
      await refresh();
      status('기록을 삭제했어요.');
    } catch (error) {
      status('기록을 정리하지 못했어요. ' + error.message);
      await refresh();
    }
  }, { class: 'icon-btn danger-icon' }));
  head.append(button('← 목록', () => setView('list'), { class: 'btn ghost back' }), meta, node('h2', rec.title || rec.videoId));

  const doc = node('div', null, { class: 'doc' });
  const main = node('div');
  if (result) {
    const tabs = node('div', null, { class: 'tabs', role: 'group', 'aria-label': '요약 보기' });
    const summary = node('div');
    // 설명란 요약은 내용이 빈 탭을 숨긴다. 스크립트 탭은 영상 자료에만 있다
    const shown = [['key', '핵심 요약'], ['timeline', '타임라인'], ['script', '스크립트']]
      .filter(([id]) => id === 'script' || rec.basis !== 'description' || id === 'key' || (result[id] || []).length);
    if (!shown.some(([id]) => id === activeTab)) activeTab = 'key';
    for (const [id, label] of shown) {
      const tab = button(label, () => {
        if (activeTab === id) return;
        tabs.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false');
        tab.setAttribute('aria-pressed', 'true');
        activeTab = id;
        renderResult(summary, row);
      }, { class: 'tab', 'aria-pressed': String(activeTab === id) });
      tabs.append(tab);
    }
    renderResult(summary, row);
    // 탭은 왼쪽, 아이콘 버튼은 같은 줄 오른쪽 끝에 둔다
    const bar = node('div', null, { class: 'tabbar' });
    bar.append(tabs, actions);
    main.append(bar, summary);
  } else {
    const bar = node('div', null, { class: 'tabbar' });
    bar.append(node('span'), actions);
    main.append(bar, node('p', '이 자료는 메모만 저장돼 있어요. 영상 페이지에서 요약하면 여기에 함께 표시돼요.', { class: 'empty' }));
  }

  const draft = drafts.has(key) ? drafts.get(key) : row.note;
  const editor = node('form', null, { class: 'note' });
  const field = node('textarea', draft, { id: 'detail-note', maxlength: 20000, rows: 2, placeholder: '떠오른 생각이나 나중에 볼 점을 적어 두세요', 'aria-label': '메모' });
  const saveStatus = node('span', '', { class: 'note-state', role: 'status' });
  const markDraft = () => {
    const dirty = field.value.trim() !== row.note;
    if (dirty) drafts.set(key, field.value); else drafts.delete(key);
    saveStatus.textContent = dirty ? '저장하지 않은 변경이 있어요' : '';
    saveStatus.classList.toggle('dirty', dirty);
    saveButton.classList.toggle('on', dirty);
  };
  field.addEventListener('input', markDraft);
  const saveButton = iconButton('save', '메모 저장', null, { type: 'submit' });
  if (draft.trim() !== row.note) markDraft(); // 저장 전 초안이 남아 있으면 상태를 바로 표시
  // 글상자 한 칸 안에 입력창과 저장 아이콘을 한 줄로 둔다. 상태 글자는 제목 줄 오른쪽에 둔다
  const memoBox = node('div', null, { class: 'memo-box' });
  memoBox.append(field, saveButton);
  const noteHead = node('div', null, { class: 'note-head' });
  noteHead.append(node('h3', '메모'), saveStatus);
  editor.append(noteHead, memoBox);
  let saving = Promise.resolve();
  const commit = () => {
    const value = field.value.trim();
    saving = saving.then(async () => {
      if (value === row.note) { saveStatus.textContent = '저장된 메모예요.'; return; }
      try {
        await chrome.storage.local.set({ ['note:' + key]: value });
        row.note = value;
        if (field.value.trim() === value) drafts.delete(key);
        await refresh(false);
        saveStatus.classList.remove('dirty');
        saveButton.classList.toggle('on', field.value.trim() !== row.note);
        saveStatus.textContent = '메모를 저장했어요.';
      } catch (error) {
        saveStatus.textContent = '저장하지 못했어요. ' + error.message;
      }
    });
    return saving;
  };
  editor.addEventListener('submit', (event) => { event.preventDefault(); commit(); });
  doc.append(main, editor);
  details.append(head, doc);
}

// 저장하지 않은 메모가 있는데 창을 닫거나 새로 고치려 하면 브라우저가 한 번 물어본다
addEventListener('beforeunload', (event) => { if (drafts.size) { event.preventDefault(); event.returnValue = ''; } });

$('query').addEventListener('input', renderList);
$('sort').addEventListener('change', renderList);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (Object.keys(changes).some((key) => /^(summ:|note:|tr:|trx:)/.test(key))) {
    refresh(Object.hasOwn(changes, selected) || Object.hasOwn(changes, 'tr:' + selected) || Object.hasOwn(changes, 'trx:' + selected)).catch((error) => status(error.message));
  }
});
if (selected) setView('read');
refresh().catch((error) => status(error.message));
