/* 설정 화면 */
const $ = (id) => document.getElementById(id);
function onClickOnce(id, action) {
  const button = $(id);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try { await action(); }
    finally { button.disabled = false; }
  });
}
const FIELDS = ['provider', 'baseUrl', 'apiKey', 'model', 'lang', 'chunkChars'];
const DEFAULTS = { ...TS.ollamaPreset, lang: 'ko' };
const PRESETS = {
  ollama: TS.ollamaPreset,
  openai: { provider: 'openai', baseUrl: 'https://api.openai.com/v1' },
  anthropic: { provider: 'anthropic', baseUrl: 'https://api.anthropic.com' },
};
const SERVER_PRESET = { provider: 'openai', baseUrl: '', apiKey: '', model: '', chunkChars: 8000 }; // 서버 AI: 주소는 사용자가 입력
const KIND_LABEL = { local: '로컬', server: '서버', cloud: '클라우드' };
let pulling = false;
let saved = null; // 마지막으로 저장된 값 (저장하지 않은 변경 확인용)

/* ---------- 왼쪽 메뉴와 페이지 ---------- */

const PAGES = ['ai', 'local', 'connection', 'summary', 'workspace', 'about'];
const WIDE = new Set(['workspace']); // 꽉 찬 화면을 쓰고 저장 막대가 필요 없는 메뉴
const NO_SAVE = new Set(['workspace', 'about']);
const SUBPAGE = { local: 'ai', connection: 'ai' }; // 왼쪽 메뉴에는 없고 요약할 AI 카드에서 들어가는 하위 화면

// 주소 해시: #페이지 또는 #workspace/summ:영상ID (작업공간에서 그 자료를 바로 연다)
function go(raw) {
  const [page0, arg] = String(raw || '').split('/');
  let page = page0;
  if (!PAGES.includes(page)) page = 'ai';
  currentPage = page;
  document.body.classList.toggle('wide', WIDE.has(page));
  document.querySelector('.savebar').hidden = NO_SAVE.has(page);
  if (page === 'workspace') openWorkspaceFrame(arg ? decodeURIComponent(arg) : '');
  for (const s of document.querySelectorAll('.page')) s.hidden = s.dataset.page !== page;
  for (const a of document.querySelectorAll('nav a')) {
    if (a.dataset.page === (SUBPAGE[page] || page)) {
      a.setAttribute('aria-current', 'page');
      a.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // 좁은 창의 가로 메뉴에서도 보이게
    } else a.removeAttribute('aria-current');
  }
  if (location.hash !== '#' + page && !(arg && location.hash.startsWith('#' + page))) history.replaceState(null, '', '#' + page);
  document.querySelector('.scroller').scrollTop = 0;
  if (page === 'local') checkLocal();
  if (page === 'about') {
    loadStats();
    refreshFolder().catch((e) => { $('folderState').textContent = '저장 폴더를 확인하지 못했어요. ' + e.message; });
  }
}

// 작업공간은 처음 열 때만 불러온다. 자료 지정(record)이 달라지면 다시 연다
function openWorkspaceFrame(record) {
  const f = $('wsFrame');
  const url = new URL(f.dataset.src, location.href);
  if (/^summ:[A-Za-z0-9_-]{11}$/.test(record)) url.searchParams.set('record', record);
  if (f.getAttribute('src') !== url.href && (!f.getAttribute('src') || record)) f.src = url.href;
}

// 요약한 영상 화면에서 저장하지 않은 메모가 있으면, 다른 메뉴로 가기 전에 화면 안 확인창으로 묻는다
let currentPage = '';
let leaving = false;
window.addEventListener('hashchange', async () => {
  const next = location.hash.slice(1);
  if (leaving) return;
  const drafts = currentPage === 'workspace' && next.split('/')[0] !== 'workspace' ? $('wsFrame').contentWindow?.tsDrafts : null;
  if (drafts?.has()) {
    leaving = true;
    history.replaceState(null, '', '#workspace'); // 답을 받을 때까지 지금 화면에 머문다
    const ok = await TSDialog.confirm({ title: '메모를 저장하지 않았어요', message: '[확인]을 누르면 작성 중이던 메모가 사라져요.\n다른 메뉴로 이동할까요?', ok: '확인', cancel: '취소' });
    leaving = false;
    if (!ok) return;
    drafts.clear();
  }
  go(next);
});
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));

// 설정 검색: 메뉴 이름과 숨은 검색어로 거르고, Enter 를 누르면 첫 항목으로 간다
$('navSearch').addEventListener('input', () => {
  const q = $('navSearch').value.trim().toLowerCase();
  let shown = 0;
  for (const a of document.querySelectorAll('nav a')) {
    // 띄어쓴 단어가 모두 들어 있으면 찾은 것으로 본다 (예: "요약 언어")
    const hay = (a.textContent + ' ' + a.dataset.keys).toLowerCase();
    const hit = !q || q.split(/\s+/).every((w) => hay.includes(w));
    a.hidden = !hit;
    if (hit) shown++;
  }
  for (const g of document.querySelectorAll('.nav-group')) g.hidden = ![...g.querySelectorAll('a')].some((a) => !a.hidden);
  $('navEmpty').hidden = shown > 0;
});
$('navSearch').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const first = [...document.querySelectorAll('nav a')].find((a) => !a.hidden);
  if (first?.dataset.page) go(first.dataset.page);
  else first?.click();
});

/* ---------- 저장 상태 표시 ---------- */

function say(text, ok) {
  const s = $('status');
  s.textContent = text;
  s.className = ok === true ? 'ok' : ok === false ? 'bad' : '';
}

// "저장해야 적용돼요" 같은 안내는 실제로 바뀐 값이 있을 때만 보여 준다
function hint(text) { say(isDirty() ? text : '저장된 설정이에요.'); }

// 지금 고른 AI 종류: local(이 PC) · server(내가 아는 AI 서버) · cloud(OpenAI·Claude 등). 저장할 때 같이 저장한다
let curKind = 'local';
let lastServer = { baseUrl: '', model: '' }; // 서버 주소를 잠시 다른 종류로 바꿨다 돌아와도 유지

function read() {
  const v = {};
  FIELDS.forEach((k) => { v[k] = $(k).value.trim(); });
  v.baseUrl = v.baseUrl.replace(/\/+$/, '');
  v.chunkChars = Number($(('chunkChars')).value) || 12000;
  v.kind = curKind;
  return v;
}

const isDirty = () => !!saved && (curKind !== (saved.kind ?? curKind) || FIELDS.some((k) => String(read()[k]) !== String(saved[k] ?? '')));

// 주소 확인: 비어 있지 않으면 http(s) 주소여야 한다
function checkUrl(v) {
  if (!v.baseUrl) return;
  let u;
  try { u = new URL(v.baseUrl); } catch { throw new Error('서버 주소 형식이 올바르지 않아요. 예: http://192.168.0.10:8000/v1'); }
  TS.checkKeyTransport(v);
  if (!/^https?:$/.test(u.protocol)) throw new Error('서버 주소는 http:// 또는 https:// 로 시작해야 해요.');
}

function updateDirty() {
  const dirty = isDirty();
  $('saveState').classList.toggle('dirty', dirty);
  $('save').classList.toggle('main', dirty);
  if (dirty && !$('status').className) say('저장하지 않은 변경이 있어요.');
  if (!dirty && $('status').textContent === '저장하지 않은 변경이 있어요.') say('저장된 설정이에요.');
  updateSummary();
}

for (const k of FIELDS) $(k).addEventListener('input', () => { $('status').className = ''; updateDirty(); });
for (const k of FIELDS) $(k).addEventListener('change', updateDirty);
// 직접 만진 적이 없는 화면은 크롬이 확인창을 막고 오류로 기록하므로, 만진 뒤에만 묻는다
window.addEventListener('beforeunload', (e) => { if (isDirty() && navigator.userActivation?.hasBeenActive) e.preventDefault(); });

function fill(preset) {
  Object.entries(preset).forEach(([k, val]) => { $(k).value = val; });
  $('models').replaceChildren();
  $('modelChips').replaceChildren();
  $('modelChips').hidden = true;
  updateDirty();
}

// 서버 주소에 접근할 권한을 사용자에게 한 번 묻는다 (저장·테스트 버튼을 누른 순간에만 가능)
async function ensurePermission(baseUrl) {
  if (!baseUrl) return true;
  let origin;
  try { origin = new URL(baseUrl).origin + '/*'; } catch (e) { throw new Error('서버 주소 형식이 올바르지 않아요.'); }
  const ok = await chrome.permissions.request({ origins: [origin] });
  if (!ok) throw new Error('이 서버에 접속할 권한을 허용해야 사용할 수 있어요.');
  return true;
}

/* ---------- 요약할 AI 고르기 ---------- */

// 예전에 저장한(종류 없이 저장된) 설정에서 종류를 알아낸다
function legacyKind(v) {
  if (v.provider === 'ollama') return 'local';
  return 'cloud';
}

// 메뉴 배지·현재 모델·로컬 안내를 지금 입력값에 맞춘다
function updateSummary() {
  const v = read();
  const kind = curKind;
  // 서버 칸: 고른 종류일 때만 보이고, 세부 설정 값과 맞춘다
  $('serverForm').hidden = kind !== 'server';
  if (kind === 'server') {
    lastServer = { baseUrl: v.baseUrl, model: v.model };
    if (document.activeElement !== $('serverUrl')) $('serverUrl').value = v.baseUrl;
  }
  // 연결 세부 설정 화면은 고른 종류에 맞는 항목만 보여 준다 (서버 AI는 주소·모델만, 클라우드는 회사·API 키까지)
  const srv = kind === 'server';
  $('connQuick').hidden = srv;
  $('connProvider').hidden = srv;
  $('connTitle').textContent = srv ? '서버 AI 연결 세부 설정' : '클라우드 AI 연결 세부 설정';
  $('connDesc').textContent = srv ? '쓰고 있는 AI 서버의 주소와 모델을 직접 정해요. 보통은 주소만 넣으면 모델은 자동으로 골라요.' : '회사와 API 키, 모델을 직접 정해요. 보통은 [요약할 AI]에서 고르기만 하면 자동으로 채워져요.';
  $('baseUrl').placeholder = srv ? 'http://192.168.0.10:8000/v1' : 'https://api.openai.com/v1';
  $('apiKey').placeholder = srv ? '필요할 때만' : 'API 키';
  $('model').placeholder = srv ? '비워 두면 서버에서 골라요' : '비워 두면 저장할 때 골라요';
  $('connH2').textContent = srv ? '서버 AI' : '서버';
  $('connUrlHelp').textContent = srv ? 'OpenAI 호환 서버의 주소예요. 보통 …/v1 로 끝나요.' : 'OpenAI 호환은 보통 …/v1 로 끝나요. Claude는 비워 두면 기본 주소를 써요.';
  $('connKeyHelp').textContent = srv ? '서버가 키를 요구할 때만 넣어요. 보통은 비워 둬요. 키는 이 PC의 크롬에 암호화 없이 저장돼요.' : '클라우드 AI에 필요해요. 키는 이 PC의 크롬에 암호화 없이 저장되니 공용 PC에서는 입력하지 마세요.';
  // 세부 설정에서 모델 목록 칩 표시
  for (const b of $('modelChips').children) b.setAttribute('aria-pressed', String(b.dataset.m === v.model));
  const radio = document.querySelector(`input[name=kind][value=${kind}]`);
  if (radio && !radio.checked) radio.checked = true;
  $('navKind').textContent = KIND_LABEL[kind];
  $('currentModel').textContent = v.model ? `${v.model} · ${v.baseUrl || '기본 주소'}` : '아직 고르지 않았어요';
  $('localNotUsed').hidden = kind === 'local';
  // 로컬 카드 콤보박스: 로컬을 쓸 때만 지금 모델을 표시
  const q = $('quickModel');
  if (document.activeElement !== q) q.value = kind === 'local' && [...q.options].some((o) => o.value === v.model) ? v.model : '';
  // 클라우드 카드 토글: 클라우드가 아니면 접고, 입력칸은 세부 설정 값과 맞춘다
  if (kind !== 'cloud') $('cloudToggle').checked = false;
  $('cloudForm').hidden = !$('cloudToggle').checked;
  if (kind === 'cloud') {
    $('cloudVendor').value = v.provider === 'anthropic' ? 'anthropic' : 'openai';
    if (document.activeElement !== $('cloudKey')) $('cloudKey').value = v.apiKey;
  }
}

/* ---------- 카드 안 빠른 설정: 로컬 모델 콤보박스, 클라우드 API 키 토글 ---------- */

$('quickModel').addEventListener('change', () => {
  const m = $('quickModel').value;
  if (m === '__more') { go('local'); updateSummary(); return; }
  if (!m) return;
  fill({ ...TS.ollamaPreset, model: m });
  hint(`로컬 AI의 ${m} 모델을 골랐어요. [저장]을 눌러야 적용돼요.`);
});

function renderQuick(names, on) {
  const opt = (value, text, disabled) => Object.assign(document.createElement('option'), { value, textContent: text, disabled: !!disabled });
  const list = on
    ? [opt('', names.length ? '모델 고르기' : '설치된 모델이 없어요', true), ...names.map((n) => opt(n, n))]
    : [opt('', '로컬 AI가 꺼져 있어요', true)];
  $('quickModel').replaceChildren(...list, opt('__more', on ? '모델 더 내려받기·관리…' : '로컬 AI 켜는 방법 보기…'));
  $('quickDot').className = 'dot ' + (on ? 'on' : 'off');
  updateSummary();
}

$('cloudToggle').addEventListener('change', () => {
  if ($('cloudToggle').checked && curKind !== 'cloud') {
    const r = document.querySelector('input[name=kind][value=cloud]');
    r.checked = true;
    r.dispatchEvent(new Event('change'));
  }
  updateSummary();
  if ($('cloudToggle').checked) $('cloudKey').focus();
});
$('cloudVendor').addEventListener('change', () => {
  // 회사가 바뀌면 이전 회사의 API 키·모델은 쓸 수 없으니 비운다
  fill({ ...PRESETS[$('cloudVendor').value], apiKey: '', model: '' });
  $('cloudKey').value = '';
  say(`${$('cloudVendor').selectedOptions[0].textContent}로 바꿨어요. API 키를 넣고 [연결 테스트] 후 저장해 주세요. 모델은 알아서 골라요.`);
});
$('cloudKey').addEventListener('input', () => { $('apiKey').value = $('cloudKey').value.trim(); updateDirty(); });

document.querySelectorAll('input[name=kind]').forEach((r) => r.addEventListener('change', () => {
  const was = curKind;
  curKind = r.value;
  if (r.value === 'local' && was !== 'local') fill({ ...TS.ollamaPreset, model: '' });
  if (r.value === 'server' && was !== 'server') fill({ ...SERVER_PRESET, ...lastServer });
  if (r.value === 'cloud' && was !== 'cloud') fill({ ...PRESETS.openai, apiKey: '', model: '' });
  if (r.value === 'local') { checkLocal(); hint('로컬 AI로 바꿨어요. 모델을 고른 뒤 저장해 주세요.'); }
  if (r.value === 'server') { updateSummary(); $('serverUrl').focus(); say('서버 AI로 바꿨어요. 서버 주소를 넣고 [연결 테스트] 후 저장해 주세요.'); detectServerModel(); }
  if (r.value === 'cloud') {
    $('cloudToggle').checked = true;
    updateSummary();
    say('클라우드 AI로 바꿨어요. 회사를 고르고 API 키를 넣어 주세요. 모델은 저장할 때 알아서 골라요.');
  }
}));

// 카드에서는 모델 이름을 묻지 않는다. 서버가 알려 주는 모델 목록에서 알아서 고른다
// - 서버: 지금 적힌 모델이 서버에 없으면(서버 모델이 바뀐 경우) 서버의 모델로 맞춘다
// - 클라우드: 모델이 비어 있을 때만, 회사별 무난한 모델을 고른다 (세부 설정에서 직접 바꿀 수 있다)
function pickCloudModel(provider, ids) {
  const first = (re) => ids.find((id) => re.test(id));
  return provider === 'anthropic'
    ? first(/sonnet/i) || first(/haiku/i) || ids[0]
    : first(/^gpt-5-mini/) || first(/^gpt-4.1-mini|^gpt-4o-mini/) || first(/mini/) || first(/^gpt-/) || ids[0];
}
async function autoModel() {
  const v = read();
  const res = await chrome.runtime.sendMessage({ type: 'models', settings: v });
  if (!res?.ok) throw new Error(res?.error || '모델 목록을 읽지 못했어요.');
  const before = v.model;
  if (curKind === 'server' && !res.models.includes(before)) $('model').value = res.models[0];
  if (curKind === 'cloud' && !before) $('model').value = pickCloudModel(v.provider, res.models);
  updateDirty();
  return { changed: $('model').value.trim() !== before, model: $('model').value.trim() };
}
// 서버를 고르거나 주소를 바꾸면 조용히 모델을 맞춘다 (연결이 안 되면 [연결 테스트]에서 이유를 알려 준다)
async function detectServerModel() {
  const v = read();
  if (curKind !== 'server' || !v.baseUrl) return;
  try {
    checkUrl(v);
    const r = await autoModel();
    if (r.changed) say(`서버의 모델 "${r.model}"(으)로 맞췄어요. [연결 테스트] 후 저장해 주세요.`);
  } catch { /* 무시 */ }
}
$('serverUrl').addEventListener('change', detectServerModel);
$('serverUrl').addEventListener('input', () => { $('baseUrl').value = $('serverUrl').value.trim(); updateDirty(); });

// 세부 설정에서 호출 방식을 바꾸면 그 방식의 기본 주소로 맞추고, 다른 회사의 키는 비운다
$('provider').addEventListener('change', () => {
  const p = $('provider').value;
  const cur = $('baseUrl').value.trim().replace(/\/+$/, '');
  const known = [TS.ollamaPreset.baseUrl, PRESETS.openai.baseUrl, PRESETS.anthropic.baseUrl];
  if (p === 'ollama') { curKind = 'local'; if (!cur || known.includes(cur)) $('baseUrl').value = TS.ollamaPreset.baseUrl; }
  else if (p === 'anthropic') { curKind = 'cloud'; if (!cur || known.includes(cur)) $('baseUrl').value = PRESETS.anthropic.baseUrl; $('apiKey').value = ''; }
  else {
    if (curKind === 'local') curKind = 'cloud';
    if (!cur || known.includes(cur)) $('baseUrl').value = curKind === 'server' ? lastServer.baseUrl : PRESETS.openai.baseUrl;
    if (cur === PRESETS.anthropic.baseUrl) $('apiKey').value = '';
  }
  $('cloudKey').value = $('apiKey').value;
  updateDirty();
});

document.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => {
  curKind = 'cloud';
  fill({ ...PRESETS[b.dataset.p], apiKey: '', model: '' });
  $('cloudKey').value = '';
  $('apiKey').focus();
  say(`${b.textContent} 주소를 채웠어요. API 키와 모델 이름을 넣고 [연결 테스트] 후 저장해 주세요.`);
}));

/* ---------- 이 PC 로컬 AI (Ollama) ---------- */

function localState(kind, text) {
  $('localState').className = 'state';
  $('localState').querySelector('.dot').className = 'dot ' + kind;
  $('localStateText').textContent = text;
}

const gb = (bytes) => (bytes / 1024 ** 3).toFixed(1) + 'GB';
// 요약에 못 쓰는 임베딩 모델은 목록에서 뺀다
const isChat = (m) => !/embed|minilm|bge-/i.test(m.name) && !/bert/i.test(m.details?.family || '');

// 로컬 AI가 꺼져 있는 동안 5초마다 조용히 다시 확인해, 설치 창이 끝나면 저절로 알아챈다
let localWasOff = false;
let pollTimer = 0;
function pollLocal() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(() => { if (document.visibilityState === 'visible') checkLocal(true); else pollLocal(); }, 5000);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && localWasOff) checkLocal(true); });

async function checkLocal(quiet) {
  clearTimeout(pollTimer);
  if (!quiet) {
    localState('', '확인하는 중…');
    $('installGuide').hidden = true;
    $('localModels').hidden = true;
  }
  const off = (text) => {
    localState('off', text);
    $('installGuide').hidden = false;
    $('localModels').hidden = true;
    renderQuick([], false);
    localWasOff = true;
    pollLocal();
  };
  let res;
  try {
    res = await fetch(TS.ollamaHost + '/api/version', { signal: AbortSignal.timeout(4000) });
  } catch {
    off('로컬 AI가 꺼져 있거나 아직 설치되지 않았어요.');
    return;
  }
  if (res.status === 403) {
    off('로컬 AI는 켜져 있지만 이 확장의 접속을 막고 있어요. 아래 설치 파일을 한 번 실행하면 허용돼요.');
    return;
  }
  const { version } = await res.json().catch(() => ({}));
  try {
    const tags = await (await fetch(TS.ollamaHost + '/api/tags')).json();
    const list = (tags.models || []).filter(isChat);
    // 설치 창이 아직 모델을 받는 중이면(모델 0개) 계속 기다린다
    if (!list.length && localWasOff) { localState('', `로컬 AI가 켜졌어요. 모델을 받는 중이면 끝날 때까지 기다려요…`); $('localModels').hidden = false; renderModels(list); renderQuick([], true); pollLocal(); return; }
    renderModels(list);
    // 로컬 AI를 골랐는데 모델이 비어 있으면(처음 설정) 설치된 모델 중 하나를 미리 골라 둔다
    if ($('provider').value === 'ollama' && !$('model').value && list.length) {
      const names = list.map((m) => m.name);
      $('model').value = TS.localModels.map((c) => c.id).find((id) => names.includes(id)) || names[0];
      updateDirty();
    }
    renderQuick(list.map((m) => m.name), true);
    localState('on',`로컬 AI 실행 중${version ? ` (Ollama ${version})` : ''}`);
    $('installGuide').hidden = true;
    $('localModels').hidden = false;
    if (localWasOff) {
      localWasOff = false;
      say(!list.length ? '로컬 AI를 찾았어요. 모델을 하나 내려받아 주세요.'
        : isDirty() ? `로컬 AI를 찾았어요! ${$('model').value || list[0].name} 모델을 고르고 [저장]을 눌러 주세요.`
        : '로컬 AI가 다시 켜졌어요. 바로 요약할 수 있어요.', true);
    }
  } catch (e) {
    off('모델 목록을 읽지 못했어요: ' + e.message);
  }
}

// 설치 파일 폴더 찾기: 크롬 확장 화면(이 확장의 세부정보)을 연다. 거기의 "다음에서 로드됨" 경로를 누르면 폴더가 열린다
function shareZipUrl() {
  const version = chrome.runtime.getManifest().version;
  return 'https://github.com/ncreative7/tubeSumm/releases/download/v' + version + '/tubeSumm-' + version + '.zip';
}
onClickOnce('openExtFolder', async () => {
  try {
    const { installType } = await chrome.management.getSelf();
    const manager = navigator.userAgent.includes('Edg/') ? 'edge://extensions/' : 'chrome://extensions/';
    const url = installType === 'development' ? manager + '?id=' + chrome.runtime.id : shareZipUrl();
    await chrome.tabs.create({ url });
  } catch (e) { $('offHint').textContent = '설치 안내를 열지 못했어요. ' + e.message; }
});

function renderModels(list) {
  const local = $('provider').value === 'ollama';
  const names = list.map((m) => m.name);
  // 로컬 AI를 쓰는데 고른 모델이 없으면 설치된 첫 모델을 미리 골라 둔다
  if (local && list.length && !names.includes($('model').value.trim())) {
    $('model').value = names.includes(TS.ollamaPreset.model) ? TS.ollamaPreset.model : names[0];
    updateDirty();
  }
  const chosen = local ? $('model').value.trim() : '';
  $('installed').replaceChildren(...(list.length ? list.map((m) => {
    const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'localModel', value: m.name, checked: m.name === chosen });
    input.addEventListener('change', () => {
      fill({ ...TS.ollamaPreset, model: m.name });
      hint(`${m.name} 모델을 골랐어요. [저장]을 눌러야 적용돼요.`);
    });
    const label = document.createElement('label');
    label.className = 'model';
    label.append(input, info(m.name, [gb(m.size), m.details?.parameter_size].filter(Boolean).join(' · ')));
    return label;
  }) : [Object.assign(document.createElement('div'), { className: 'empty', textContent: '아직 설치된 모델이 없어요. 아래에서 하나 내려받으세요.' })]));

  renderCatalog(names);
}

// 내려받기 콤보박스: 고른 모델이 이미 있으면 버튼을 '설치됨'으로 막는다
let installedNames = [];
function renderCatalog(names) {
  installedNames = names;
  const sel = $('catalog');
  const prev = sel.value;
  // 브라우저는 그래픽카드를 알 수 없어 CPU 스레드 수로만 고른다 (설치 파일은 그래픽카드까지 보고 고른다)
  const rec = TS.localModels.find((c) => c.id === ((navigator.hardwareConcurrency || 4) >= 12 ? 'qwen3.5:4b' : 'qwen3.5:2b')) || TS.localModels[0];
  sel.replaceChildren(...TS.localModels.map((c) => Object.assign(document.createElement('option'), {
    value: c.id,
    textContent: `${c.label} · ${c.id} — ${c.size}${names.includes(c.id) ? ' · 설치됨' : ''}`,
  })));
  sel.value = TS.localModels.some((c) => c.id === prev) ? prev : rec.id;
  updatePull();
}

function updatePull() {
  const c = TS.localModels.find((m) => m.id === $('catalog').value);
  $('pullFit').textContent = c ? c.fit : '';
  const have = installedNames.includes($('catalog').value);
  $('pullBtn').textContent = pulling ? '받는 중…' : have ? '설치됨' : '내려받기';
  $('pullBtn').classList.toggle('main', !have && !pulling);
  $('pullBtn').disabled = pulling || have;
  $('catalog').disabled = pulling;
}

$('catalog').addEventListener('change', updatePull);
$('pullBtn').addEventListener('click', () => pull($('catalog').value));

function info(name, meta) {
  const box = document.createElement('div');
  box.className = 'info';
  const n = Object.assign(document.createElement('div'), { className: 'name', textContent: name });
  const m = Object.assign(document.createElement('div'), { className: 'meta', textContent: meta });
  box.append(n, m);
  return box;
}

// Ollama에 모델 내려받기를 시키고 진행률을 보여 준다
async function pull(id) {
  if (pulling) return;
  pulling = true;
  const bar = $('pullBar');
  const text = $('pullText');
  bar.value = 0;
  text.textContent = '시작하는 중…';
  $('pullProg').hidden = false;
  updatePull();
  try {
    const res = await fetch(TS.ollamaHost + '/api/pull', { method: 'POST', body: JSON.stringify({ model: id, stream: true }) });
    if (!res.ok) throw new Error(`로컬 AI 오류 ${res.status}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let tail = '', ok = false;
    // Ollama는 파일 조각마다 진행률을 따로 보내므로 조각별로 모아 전체 합계로 보여 준다
    const parts = new Map();
    const steps = { 'pulling manifest': '목록 확인 중…', 'verifying sha256 digest': '받은 파일 검사 중…', 'writing manifest': '설치 마무리 중…', success: '완료' };
    for (;;) {
      const { done, value } = await reader.read();
      const lines = (tail + dec.decode(value || new Uint8Array(), { stream: !done })).split('\n');
      tail = done ? '' : lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const p = JSON.parse(line);
        if (p.error) throw new Error(p.error);
        if (p.status === 'success') ok = true;
        if (p.digest && p.total) {
          parts.set(p.digest, { total: p.total, completed: p.completed || 0 });
          let total = 0, completed = 0;
          for (const x of parts.values()) { total += x.total; completed += x.completed; }
          bar.value = Math.floor((completed / total) * 100);
          text.textContent = `${gb(completed)} / ${gb(total)} 받는 중 (${bar.value}%)`;
        } else if (p.status) {
          bar.removeAttribute('value');
          text.textContent = steps[p.status] || p.status;
        }
      }
      if (done) break;
    }
    if (!ok) throw new Error('내려받기가 중간에 끊겼어요.');
    pulling = false;
    $('pullProg').hidden = true;
    fill({ ...TS.ollamaPreset, model: id });
    say(`${id} 모델을 설치하고 골랐어요. [저장]을 눌러야 적용돼요.`, true);
    await checkLocal();
  } catch (e) {
    pulling = false;
    $('pullProg').hidden = true;
    say('모델을 내려받지 못했어요: ' + e.message, false);
    updatePull();
  }
}

onClickOnce('recheck', () => checkLocal(false));

/* ---------- 정보와 데이터 ---------- */

async function loadStats() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all);
  $('statVideo').textContent = keys.filter((k) => /^summ:/.test(k)).length + '개';
  $('statNote').textContent = keys.filter((k) => /^note:/.test(k) && String(all[k]).trim()).length + '개';
  const bytes = await chrome.storage.local.getBytesInUse(null);
  $('statBytes').textContent = bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + 'KB' : (bytes / 1024 / 1024).toFixed(1) + 'MB';
}

$('ver').textContent = $('ver2').textContent = chrome.runtime.getManifest().version;

/* ---------- 업데이트 확인 ---------- */
/* ---------- 자동 업데이트 ---------- */

let unpacked = false;
let connectedExtFolder = null;
let extPermission = 'none';

async function refreshUpdateStatus() {
  if (!unpacked) return;
  const { 'upd:last': info, 'upd:error': error } = await chrome.storage.local.get(['upd:last', 'upd:error']);
  if (TS.windowsUpdates()) {
    $('updText').textContent = error ? '자동 업데이트를 확인하지 못했어요. ' + error
      : info ? '설치된 버전 ' + chrome.runtime.getManifest().version + ' · 마지막 확인 ' + new Date(info.at).toLocaleString()
      : 'Windows 설치 프로그램이 새 버전을 자동으로 확인해요.';
    return;
  }
  const { h, state } = await TSFolder.perm('ext', false);
  connectedExtFolder = h;
  extPermission = state;
  const newer = info && TS.cmpVersion(info.version, chrome.runtime.getManifest().version) > 0;
  $('navUpd').hidden = !newer;
  const label = state === 'prompt' ? '폴더 다시 허용' : state === 'granted' ? '업데이트 폴더 변경' : '업데이트 폴더 연결';
  $('updApply').textContent = label;
  $('welcomeConnect').textContent = label;
  $('updHelp').textContent = state === 'granted'
    ? '브라우저를 켤 때와 12시간마다 새 버전을 확인하고 자동으로 설치해요. 지금 보려면 [업데이트 확인]을 눌러요.'
    : '[업데이트 확인]을 눌러 새 버전이 있으면 설치할 수 있어요. 처음 한 번은 설치할 때 압축을 푼 폴더(manifest.json이 있는 폴더)를 골라야 해요. 미리 [업데이트 폴더 연결]을 해 두면 새 버전이 나올 때 알아서 설치해요.';
  const ahead = info && TS.cmpVersion(info.version, chrome.runtime.getManifest().version) < 0;
  $('updText').textContent = newer ? '새 버전 ' + info.version + '이 있어요.'
    : ahead ? '현재 설치한 버전이 공개 버전 ' + info.version + '보다 높아요.'
    : info ? '최신 버전이에요.' : '새 버전이 나왔는지 확인할 수 있어요.';
  // 진행·완료 안내는 그대로 두고, 오류만 보여 주거나 지난 오류를 지운다
  if (error) {
    $('updState').className = 'hint bad';
    $('updState').textContent = '업데이트하지 못했어요. ' + error;
  } else if ($('updState').classList.contains('bad')) {
    $('updState').className = 'hint';
    $('updState').textContent = '';
  }
}

// 설치 폴더를 연결한다. 이미 허용돼 있으면 그대로 쓰고, 아니면 허용창이나 폴더 선택창을 띄운다 (버튼을 누른 직후에만 가능)
async function connectExtFolder(choose = true) {
  // 폴더 선택은 클릭 시점에 열어야 한다. 저장소 조회를 먼저 기다리지 않는다.
  const reuse = connectedExtFolder && (extPermission === 'prompt' || (!choose && extPermission === 'granted'));
  const h = reuse ? connectedExtFolder :
    await showDirectoryPicker({ id: 'tubesumm-ext', mode: 'readwrite', startIn: 'documents' });
  if (reuse && extPermission === 'prompt' && await h.requestPermission({ mode: 'readwrite' }) !== 'granted') {
    extPermission = 'denied';
    $('updApply').textContent = $('welcomeConnect').textContent = '업데이트 폴더 연결';
    throw new Error('업데이트 폴더의 쓰기 권한을 허용해야 자동으로 설치할 수 있어요.');
  }
  const current = chrome.runtime.getManifest();
  let selected;
  try { selected = JSON.parse(await (await (await h.getFileHandle('manifest.json')).getFile()).text()); }
  catch { /* 폴더에 매니페스트 파일이 없는 경우 */ }
  if (selected?.name !== current.name || selected?.version !== current.version) throw new Error('현재 설치한 tubeSumm 폴더를 골라 주세요.');
  await TSFolder.setHandle('ext', h);
  connectedExtFolder = h;
  extPermission = 'granted';
}

// 새 버전을 받아 설치한다 (설치가 끝나면 확장이 스스로 다시 불러온다)
async function startUpdate(status = $('updState'), alreadyConnected = false) {
  status.className = 'hint';
  status.textContent = alreadyConnected ? '폴더를 연결했어요. 지금 새 버전을 확인하고 있어요…' : '업데이트하는 중이에요. 잠시만 기다려 주세요…';
  try {
    if (!alreadyConnected) await connectExtFolder(false);
    const result = await chrome.runtime.sendMessage({ type: 'applyUpdate', force: alreadyConnected });
    if (!result?.ok) throw new Error(result?.error || '업데이트하지 못했어요.');
    status.className = 'hint ok';
    status.textContent = !result.info ? '진행 중인 업데이트를 마무리하고 있어요.'
      : TS.cmpVersion(result.info.version, chrome.runtime.getManifest().version) > 0
      ? '새 파일을 설치했어요. 요약·번역 중인 것이 있으면 끝난 뒤에 다시 불러와요.' : '자동 업데이트를 연결했어요. 현재 설치할 새 버전이 없어요.';
    return true;
  } catch (e) {
    // 설치 직후 확장이 다시 불러와지면 응답이 끊긴다. 이것은 실패가 아니다
    if (/message port closed|Extension context invalidated|Receiving end does not exist/i.test(String(e.message))) {
      status.className = 'hint';
      status.textContent = '연결이 종료됐어요. 다시 열린 설정 화면에서 설치된 버전을 확인해 주세요.';
      return;
    }
    if (e.name === 'AbortError') { status.textContent = '폴더 선택을 취소했어요.'; return; }
    status.className = 'hint bad';
    status.textContent = '업데이트하지 못했어요. ' + e.message;
  }
}

// [업데이트 확인]: 새 버전이 있는지만 보고, 있으면 설치할지 묻는다
async function checkUpdate() {
  const button = $('updCheck');
  button.disabled = true;
  $('updText').textContent = '확인하는 중…';
  try {
    const result = await chrome.runtime.sendMessage({ type: 'checkUpdate' });
    if (!result?.ok) throw new Error(result?.error || '버전을 확인하지 못했어요.');
    await refreshUpdateStatus();
    const info = result.info;
    if (!TS.windowsUpdates() && info && TS.cmpVersion(info.version, chrome.runtime.getManifest().version) > 0) {
      const yes = await TSDialog.confirm({ title: '', message: '최신버전이 있습니다.\n업데이트 할까요?', ok: '확인', cancel: '취소' });
      if (yes) await startUpdate();
    }
  } catch (e) {
    $('updText').textContent = e.message;
  } finally {
    button.disabled = false;
  }
}
$('updCheck').addEventListener('click', checkUpdate);

// [업데이트 폴더 연결]: 설치 폴더를 미리 연결해 두면 새 버전을 알아서 설치한다
async function pickUpdateFolder(button, status) {
  button.disabled = true;
  status.className = 'hint';
  status.textContent = '브라우저의 폴더 선택 창에서 설치할 때 압축을 푼 폴더를 골라 주세요.';
  try {
    await connectExtFolder();
    await refreshUpdateStatus();
    return await startUpdate(status, true);
  } catch (e) {
    status.className = 'hint bad';
    status.textContent = e.name === 'AbortError'
      ? '폴더가 연결되지 않았어요. 설치 폴더는 문서 등의 하위 폴더에 두세요. AppData와 Windows 폴더는 크롬이 차단해요.'
      : e.name === 'SecurityError' || e.name === 'NotAllowedError'
        ? '브라우저가 폴더 선택이나 쓰기 권한을 허용하지 않았어요. 이 설정 탭에서 [업데이트 폴더 연결]을 다시 눌러 주세요.'
        : e.message;
    return false;
  } finally {
    button.disabled = false;
  }
}
$('updApply').addEventListener('click', () => pickUpdateFolder($('updApply'), $('updState')));

// 처음 설정 화면의 [업데이트 폴더 연결] 안내: 압축을 풀어 설치한 확장에서 아직 연결 전일 때만, 나중에를 누르기 전까지 보여 준다
async function refreshWelcomeUpdate() {
  if (TS.windowsUpdates()) { $('welcomeUpd').hidden = true; return; }
  if (!unpacked || welcomeUpdDone) { if (!unpacked) $('welcomeUpd').hidden = true; return; }
  const { state } = await TSFolder.perm('ext', false);
  const { 'ui:updHint': skip } = await chrome.storage.local.get('ui:updHint');
  $('welcomeUpd').hidden = state === 'granted' || !!skip;
}
let welcomeUpdDone = false;
$('welcomeConnect').addEventListener('click', async () => {
  if (await pickUpdateFolder($('welcomeConnect'), $('welcomeUpdState'))) {
    welcomeUpdDone = true;
    $('welcomeUpdActs').hidden = true;
  }
});
$('welcomeSkip').addEventListener('click', async () => {
  await chrome.storage.local.set({ 'ui:updHint': true });
  $('welcomeUpd').hidden = true;
});

chrome.management.getSelf().then(({ installType }) => {
  unpacked = installType === 'development';
  if (!unpacked) {
    $('localSource').textContent = '공개 설치 파일을 받아 압축을 풀어 주세요.';
    $('localRun').textContent = 'setup 폴더에서 터미널을 열고 다음 명령을 실행해요: ';
    const cmd = document.createElement('code');
    cmd.textContent = '.\\install-local-ai.cmd -BrowserExtensionId ' + chrome.runtime.id;
    $('localRun').append(cmd);
    $('openExtFolder').textContent = '공개 설치 파일 받기';
  }
  $('updCheck').hidden = !unpacked;
  $('updApply').hidden = $('updHelp').hidden = !unpacked || TS.windowsUpdates();
  if (unpacked) refreshUpdateStatus().catch(() => {});
  else $('updText').textContent = '브라우저가 새 버전을 자동으로 설치해요.';
  refreshWelcomeUpdate().catch(() => {});
}).catch(() => {});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes['upd:last'] || changes['upd:error'])) refreshUpdateStatus().catch(() => {});
});

/* ---------- 저장·테스트 ---------- */

async function load() {
  const { settings } = await chrome.storage.local.get('settings');
  // 처음 설치: 저장한 값이 없으면 로컬 AI를 미리 골라 두고(모델은 비움) 첫 설정 안내를 보여 준다
  const first = !settings;
  const v = first ? { ...TS.ollamaPreset, model: '', lang: 'ko' } : { ...DEFAULTS, ...settings };
  FIELDS.forEach((k) => { $(k).value = v[k]; });
  curKind = first ? 'local' : (settings.kind === 'intranet' ? 'server' : ['local', 'server', 'cloud'].includes(settings.kind) ? settings.kind : legacyKind(v));
  if (curKind === 'server') lastServer = { baseUrl: v.baseUrl, model: v.model };
  saved = first ? {} : read();
  $('welcome').hidden = !first;
  if (first) say('아직 저장하지 않았어요. 요약할 AI를 고르고 [저장]을 눌러 주세요.');
  $('cloudToggle').checked = curKind === 'cloud';
  updateDirty();
  go(location.hash.slice(1));
  if (location.hash !== '#local') checkLocal(); // 메뉴 점·로컬 카드 콤보박스를 채운다
}

// 저장·테스트 직전에 모델을 확인한다. 서버에 연결이 안 되면 적혀 있는 모델로 그대로 진행한다
async function withAutoModel(v) {
  if (curKind === 'server' || (curKind === 'cloud' && !v.model)) {
    try { await autoModel(); } catch (e) { if (!$('model').value.trim()) throw e; }
    return read();
  }
  return v;
}

onClickOnce('save', async () => {
  try {
    let v = read();
    if (v.provider !== 'anthropic' && !v.baseUrl) throw new Error(curKind === 'server' ? '서버 AI 주소를 입력해 주세요.' : '서버 주소를 입력해 주세요. (요약할 AI → 연결 세부 설정)');
    checkUrl(v);
    if (curKind === 'cloud' && !v.apiKey) throw new Error('클라우드 AI는 API 키가 필요해요. 요약할 AI 카드나 연결 세부 설정에서 입력해 주세요.');
    if (v.chunkChars < 3000 || v.chunkChars > 200000) throw new Error('한 번에 보낼 자막 길이는 3000~200000 글자로 입력해 주세요. ([요약 방식])');
    say('설정과 접속 권한을 확인하는 중…');
    await ensurePermission(v.baseUrl || (v.provider === 'anthropic' ? 'https://api.anthropic.com' : ''));
    v = await withAutoModel(v);
    if (!v.model) throw new Error(v.provider === 'ollama' ? '사용할 로컬 모델을 골라 주세요. 없으면 요약할 AI 카드의 [모델 관리·설치]에서 먼저 내려받으세요.' : '모델 이름을 입력해 주세요. (연결 세부 설정의 "목록 불러오기"로 고를 수 있어요)');
    await chrome.storage.local.set({ settings: v });
    saved = v;
    updateDirty();
    $('welcome').hidden = true;
    say(`저장했어요. 이제 ${v.model} 모델로 요약해요.`, true);
  } catch (e) { say(e.message, false); }
});

onClickOnce('loadModels', async () => {
  try {
    const v = read();
    if (v.provider !== 'anthropic' && !v.baseUrl) throw new Error('서버 주소를 먼저 입력해 주세요.');
    checkUrl(v);
    await ensurePermission(v.baseUrl || (v.provider === 'anthropic' ? 'https://api.anthropic.com' : ''));
    say('모델 목록을 불러오는 중…');
    const res = await chrome.runtime.sendMessage({ type: 'models', settings: v });
    if (!res.ok) throw new Error(res.error);
    $('models').replaceChildren(...res.models.map((m) => Object.assign(document.createElement('option'), { value: m })));
    // 칩으로 보여 줘서 이미 모델 이름이 적혀 있어도 전체 목록에서 고를 수 있다
    $('modelChips').replaceChildren(...res.models.map((m) => {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: m });
      b.dataset.m = m;
      b.addEventListener('click', () => {
        $('model').value = m;
        for (const c of $('modelChips').children) c.setAttribute('aria-pressed', String(c === b));
        updateDirty();
        say(`모델 "${m}"을(를) 골랐어요. 저장해 주세요.`);
      });
      return b;
    }));
    $('modelChips').hidden = false;
    if (res.models.length === 1 && !$('model').value) $('model').value = res.models[0];
    updateDirty();
    say(`모델 ${res.models.length}개를 찾았어요. 아래에서 눌러 고르세요.`, true);
  } catch (e) { say(e.message, false); }
});

onClickOnce('test', async () => {
  try {
    let v = read();
    if (v.provider !== 'anthropic' && !v.baseUrl) throw new Error('서버 주소를 먼저 입력해 주세요.');
    checkUrl(v);
    if (curKind === 'cloud' && !v.apiKey) throw new Error('클라우드 AI는 API 키가 필요해요.');
    await ensurePermission(v.baseUrl || (v.provider === 'anthropic' ? 'https://api.anthropic.com' : ''));
    v = await withAutoModel(v);
    if (!v.model) throw new Error('모델을 먼저 골라 주세요.');
    say('테스트 중… (로컬 AI는 첫 실행 때 모델을 불러오느라 1분쯤 걸릴 수 있어요)');
    const res = await chrome.runtime.sendMessage({ type: 'test', settings: v });
    if (!res.ok) throw new Error(res.error);
    say(`연결 성공 (${res.ms}ms) · AI 답: ${res.reply}${isDirty() ? '\n저장은 따로 눌러야 적용돼요.' : ''}`, true);
  } catch (e) { say('연결 실패: ' + e.message, false); }
});

/* ---------- 테마 설정 (고르면 바로 저장·적용) ---------- */

chrome.storage.local.get('ui:theme').then((got) => { $('themePref').value = ['light', 'dark', 'system'].includes(got['ui:theme']) ? got['ui:theme'] : 'auto'; });
$('themePref').addEventListener('change', () => {
  const v = $('themePref').value;
  if (v === 'auto') chrome.storage.local.remove('ui:theme'); else chrome.storage.local.set({ 'ui:theme': v });
});

/* ---------- 다른 PC에 줄 설치 파일(.zip) ---------- */

$('makeZip').addEventListener('click', async () => {
  const btn = $('makeZip');
  const state = $('zipState');
  btn.disabled = true;
  state.className = 'hint';
  state.textContent = '파일을 모으는 중…';
  try {
    if ((await chrome.management.getSelf()).installType !== 'development') {
      await chrome.tabs.create({ url: shareZipUrl() });
      state.textContent = '공개 릴리스의 설치 파일을 열었어요.';
      return;
    }
    const list = await (await fetch(chrome.runtime.getURL('filelist.json'))).json();
    const entries = [];
    for (const name of list) {
      const res = await fetch(chrome.runtime.getURL(name));
      if (!res.ok) throw new Error(name + ' 파일을 읽지 못했어요.');
      if (name === 'manifest.json' && TS.windowsUpdates()) {
        const manifest = await res.json();
        delete manifest.version_name;
        manifest.permissions = manifest.permissions.filter(permission => permission !== 'nativeMessaging');
        entries.push({ name, data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) });
      } else {
        entries.push({ name, data: new Uint8Array(await res.arrayBuffer()) });
      }
    }
    state.textContent = `압축하는 중… (파일 ${entries.length}개)`;
    const blob = await TSZip.build(entries);
    const zipName = `tubeSumm-${chrome.runtime.getManifest().version}.zip`;
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: zipName });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    state.className = 'hint ok';
    state.textContent = `${zipName} 을 받았어요. (파일 ${entries.length}개, ${(blob.size / 1024 / 1024).toFixed(1)}MB)`;
  } catch (e) {
    state.className = 'hint bad';
    state.textContent = '설치 파일을 만들지 못했어요: ' + e.message;
  } finally {
    btn.disabled = false;
  }
});

/* ---------- 저장 폴더 ---------- */
// 기록·설정을 사용자가 고른 폴더에도 파일로 남겨, 확장을 지우고 다시 설치해도 되돌릴 수 있게 한다
let backupFolder = { h: null, state: 'none' };
async function refreshFolder() {
  const st = $('folderState');
  const { h, state } = await TSFolder.perm('data', false);
  backupFolder = { h, state };
  const flags = await chrome.storage.local.get(['folder:pending', 'folder:err']);
  $('folderSave').hidden = $('folderLoad').hidden = !h;
  if (!h) {
    $('folderName').textContent = '폴더를 정하지 않았어요';
    $('folderPick').textContent = '폴더 고르기';
    st.className = 'hint';
    st.textContent = '폴더를 고르면 지금까지의 기록이 바로 저장되고, 앞으로 요약할 때마다 자동으로 저장돼요.';
    return;
  }
  $('folderName').textContent = '저장 폴더: ' + h.name;
  if (state === 'granted') {
    $('folderPick').textContent = '폴더 바꾸기';
    st.className = flags['folder:err'] ? 'hint bad' : 'hint ok';
    st.textContent = flags['folder:err'] ? '폴더에 저장하지 못했어요: ' + flags['folder:err'] : '요약할 때마다 이 폴더에 자동으로 저장돼요.';
    // 허용이 풀려 있는 동안 못 남긴 기록이 있으면 지금 한꺼번에 저장한다
    if (flags['folder:pending']) {
      try { await TSFolder.saveAll(h); }
      catch (e) { st.className = 'hint bad'; st.textContent = '밀린 기록을 저장하지 못했어요. ' + e.message; }
    }
  } else {
    $('folderPick').textContent = '폴더 다시 허용';
    st.className = 'hint bad';
    st.textContent = '크롬을 다시 켠 뒤라 폴더 쓰기 허용이 풀렸어요. [폴더 다시 허용]을 눌러 주세요. 그동안의 기록은 허용하면 바로 저장돼요.';
  }
}

async function offerRestore(h) {
  const items = await TSFolder.readAll(h);
  const have = await chrome.storage.local.get(items.map((i) => i.key));
  const missing = items.filter((i) => i.key !== 'settings' && !(i.key in have)).length;
  // 설정은 지금 크롬에 있는 것과 다를 때만 불러올 거리로 센다 (같은데 매번 묻지 않는다)
  const cur = (await chrome.storage.local.get('settings')).settings;
  const hasSettings = items.some((i) => i.key === 'settings' && (i.value?.apiKey || JSON.stringify({ ...i.value, apiKey: '' }) !== JSON.stringify({ ...cur, apiKey: '' })));
  if (!missing && !hasSettings) return false;
  const ok = await TSDialog.confirm({ title: '폴더에 저장된 기록이 있어요', message: `저장 항목 ${missing}개${hasSettings ? '와 저장된 AI 설정' : ''}을 불러올까요?\n지금 크롬에 있는 기록은 그대로 두고 없는 것만 채워요.${hasSettings ? ' 설정은 폴더에 저장된 값으로 바뀌어요.' : ''}`, ok: '불러오기', cancel: '불러오지 않기' });
  if (!ok) return null;
  const r = await TSFolder.loadAll(h, hasSettings);
  $('folderState').className = 'hint ok';
  $('folderState').textContent = `영상 요약 ${r.rec}개${r.settings ? '와 설정' : ''}을 불러왔어요.`;
  if (r.settings) load();
  loadStats();
  return true;
}

function onBackupAction(id, action) {
  const controls = ['folderPick', 'folderSave', 'folderLoad'].map($);
  $(id).addEventListener('click', async () => {
    controls.forEach((button) => { button.disabled = true; });
    try { await action(); }
    finally { controls.forEach((button) => { button.disabled = false; }); }
  });
}
onBackupAction('folderPick', async () => {
  const st = $('folderState');
  try {
    const previous = backupFolder;
    if (previous.state === 'prompt') {
      st.textContent = '브라우저에서 폴더 쓰기 권한을 허용해 주세요.';
      if (await previous.h.requestPermission({ mode: 'readwrite' }) !== 'granted') throw new Error('폴더 쓰기 권한이 필요해요.');
      await refreshFolder();
      return;
    }
    st.textContent = '기록을 저장할 폴더를 선택해 주세요.';
    const h = await showDirectoryPicker({ id: 'tubesumm-data', mode: 'readwrite', startIn: 'documents' });
    const sameFolder = h === previous.h || (previous.h && await h.isSameEntry(previous.h));
    const restored = await offerRestore(h);
    if (restored === null) { st.textContent = '폴더 연결을 취소했어요.'; return; }
    await TSFolder.setHandle('data', h);
    const n = await TSFolder.saveAll(h, Boolean(sameFolder));
    await refreshFolder();
    if (!restored) { st.className = 'hint ok'; st.textContent = `이 폴더에 저장했어요. (기록 ${n}개)`; }
  } catch (e) {
    if (e.name === 'AbortError') { st.textContent = '폴더 선택을 취소했어요.'; return; }
    st.className = 'hint bad';
    st.textContent = '폴더를 쓸 수 없어요: ' + (e && e.message || e);
  }
});
async function writableBackupFolder() {
  const h = backupFolder.h;
  if (!h || await h.requestPermission({ mode: 'readwrite' }) !== 'granted') throw new Error('저장 폴더의 쓰기 권한을 허용해 주세요.');
  return h;
}
onBackupAction('folderSave', async () => {
  const st = $('folderState');
  try {
    st.textContent = '기록을 저장하는 중이에요.';
    const h = await writableBackupFolder();
    const n = await TSFolder.saveAll(h);
    await refreshFolder();
    st.className = 'hint ok';
    st.textContent = `지금 저장했어요. (기록 ${n}개)`;
  } catch (e) { st.className = 'hint bad'; st.textContent = '저장하지 못했어요: ' + (e && e.message || e); }
});
onBackupAction('folderLoad', async () => {
  const st = $('folderState');
  try {
    st.textContent = '저장 폴더를 읽는 중이에요.';
    const h = await writableBackupFolder();
    const restored = await offerRestore(h);
    if (!restored) { st.className = 'hint'; st.textContent = restored === null ? '불러오기를 취소했어요.' : '불러올 새 기록이 없어요.'; }
  } catch (e) { st.className = 'hint bad'; st.textContent = '불러오지 못했어요: ' + (e && e.message || e); }
});

load();
