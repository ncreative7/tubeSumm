/* 유튜브 영상 페이지 오른쪽 위에 요약 패널을 붙인다 */
(() => {
  if (window.__tubeSumm) return;
  window.__tubeSumm = true;

  const state = {
    videoId: null, status: 'idle', rec: null, transcript: null,
    tab: 'key', msg: '', needSettings: false, rowEls: [], activeIdx: -1,
    collapsed: false, follow: true, query: '', showSearch: false, height: 0, theme: 'auto',
    note: '', noteStatus: '', showNote: false, aiStartedAt: 0, preview: '',
    tx: undefined, txLang: 'ko', txRun: null, txErr: '', showOrig: false,
  };
  let watchedVideo = null;

  /* ---------- 작은 도구 ---------- */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // 받침이 있으면 "을", 없으면 "를" (요약을·스크립트를)
  const eulReul = (w) => w + (((w.charCodeAt(w.length - 1) - 0xAC00) % 28) ? '을' : '를');

  // 확장을 업데이트·새로고침하면 이미 열려 있던 탭의 패널은 크롬과 연결이 끊긴다.
  // 그때 버튼을 누르면 오류("Extension context invalidated") 대신 새로고침 안내를 보여 준다
  function stale() {
    if (chrome.runtime?.id) return false;
    if (typeof box !== 'undefined' && !box.querySelector('.stale')) {
      const again = document.createElement('button');
      again.className = 'btn cta';
      again.textContent = '페이지 새로고침';
      again.addEventListener('click', () => location.reload());
      box.replaceChildren(h('div', { class: 'pad stale' },
        h('p', { class: 'lead' }, 'tubeSumm이 업데이트됐어요. 이 페이지를 새로고침하면 다시 쓸 수 있어요. (요약과 메모는 그대로 남아 있어요)'),
        again));
    }
    return true;
  }

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), (e) => { if (!stale()) return v(e); });
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  function getVideoId() {
    const u = new URL(location.href);
    if (u.pathname === '/watch') return u.searchParams.get('v');
    const m = u.pathname.match(/^\/live\/([^/?#]+)/);
    return m ? m[1] : null;
  }

  function getTitle() {
    const t = document.querySelector('h1.ytd-watch-metadata')?.textContent?.trim();
    return t || document.title.replace(/\s*-\s*YouTube\s*$/, '').trim() || state.videoId;
  }

  function getVideo() {
    return document.querySelector('video.html5-main-video') || document.querySelector('video');
  }

  function seek(t) {
    const v = getVideo();
    if (v) v.currentTime = t;
  }

  /* ---------- 자막 가져오기 (열린 창 → 내부 API → 창 열기 → 자막 트랙) ---------- */

  // 화면에 열린 스크립트 창 읽기 (열려 있을 때·2단계에서 사용)
  function readDomSegments() {
    const out = [];
    const txt = (el) => ((el && (el.innerText || el.textContent)) || '').trim();
    document.querySelectorAll('transcript-segment-view-model').forEach((seg) => {
      const ts = txt(seg.querySelector('.ytwTranscriptSegmentViewModelTimestamp'));
      const tx = [...seg.querySelectorAll('span.ytAttributedStringHost[role="text"]')].map(txt).filter(Boolean).join(' ');
      const sec = TS.parse(ts);
      if (sec != null && tx) out.push({ start: sec, text: tx });
    });
    if (out.length) return out;
    document.querySelectorAll('ytd-transcript-segment-renderer').forEach((seg) => {
      const sec = TS.parse(txt(seg.querySelector('.segment-timestamp')));
      const tx = txt(seg.querySelector('.segment-text'));
      if (sec != null && tx) out.push({ start: sec, text: tx });
    });
    return out;
  }

  function findTranscriptButton() {
    const re = /스크립트|transcript/i;
    const list = [
      ...document.querySelectorAll('ytd-video-description-transcript-section-renderer button'),
      ...document.querySelectorAll('ytd-watch-metadata button, #description button'),
    ];
    // 영상 플레이어의 자막(CC) 버튼은 건드리지 않는다
    return list.find((b) => b.getClientRects().length && !b.closest('#movie_player') &&
      re.test((b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '')));
  }

  let descExpandedByUs = false;

  async function openTranscriptPanel(videoId) {
    const end = Date.now() + 6000;
    let expanded = false;
    while (getVideoId() === videoId && Date.now() < end) {
      const button = findTranscriptButton();
      if (button) {
        button.click();
        return true;
      }
      if (!expanded) {
        const controls = document.querySelectorAll('#description-inline-expander #expand, ytd-watch-metadata #description #expand');
        const more = [...controls].find((el) => el.getClientRects().length);
        if (more) {
          more.click();
          expanded = true;
          descExpandedByUs = true;
        }
      }
      await sleep(250);
    }
    return false;
  }

  async function waitSegments(videoId, ms) {
    const end = Date.now() + ms;
    while (getVideoId() === videoId && Date.now() < end) {
      const s = readDomSegments();
      if (s.length) return s;
      await sleep(200);
    }
    return [];
  }

  // 지금 펼쳐진 유튜브 옆 창 목록 (새 "동영상 정보" 창은 target-id 가 없어서 펼침 상태로 찾는다)
  const EXPANDED = 'ytd-engagement-panel-section-list-renderer[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"]';
  const expandedPanels = () => new Set(document.querySelectorAll(EXPANDED));

  // 우리가 새로 연 창만 닫는다 (사용자가 먼저 열어 둔 창은 그대로)
  function closeTranscriptPanel(before) {
    try {
      for (const panel of document.querySelectorAll(EXPANDED)) {
        if (before.has(panel)) continue;
        const close = panel.querySelector('#visibility-button button, button[aria-label="닫기"], button[aria-label="Close"]');
        if (close) close.click();
        else panel.setAttribute('visibility', 'ENGAGEMENT_PANEL_VISIBILITY_HIDDEN');
      }
      // 스크립트 버튼을 찾으려고 펼친 설명란도 다시 접는다
      if (descExpandedByUs) {
        const less = [...document.querySelectorAll('#description-inline-expander #collapse, ytd-watch-metadata #description #collapse')].find((el) => el.getClientRects().length);
        less?.click();
        descExpandedByUs = false;
      }
    } catch (e) { /* 닫기 실패는 무시 */ }
  }

  // 영상 페이지 HTML에서 marker 뒤에 오는 JSON 객체 하나를 꺼낸다
  function extractJsonAfter(html, marker) {
    const i = html.indexOf(marker);
    if (i < 0) return null;
    const s = html.indexOf('{', i + marker.length);
    if (s < 0) return null;
    let depth = 0, inStr = false, esc = false;
    for (let k = s; k < html.length; k++) {
      const c = html[k];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(html.slice(s, k + 1)); } catch (e) { return null; }
        }
      }
    }
    return null;
  }

  const extractPlayerResponse = (html) => extractJsonAfter(html, 'ytInitialPlayerResponse');

  // 영상 페이지 HTML은 자막 단계 여러 곳에서 쓰므로 한 번만 받는다
  const pageHtml = new Map();
  async function watchHtml(videoId) {
    if (!pageHtml.has(videoId)) {
      pageHtml.clear();
      pageHtml.set(videoId, fetch(`https://www.youtube.com/watch?v=${videoId}`, { credentials: 'include' }).then((r) => r.text()));
    }
    try { return await pageHtml.get(videoId); } catch (e) { pageHtml.delete(videoId); throw e; }
  }

  // 객체 안 어디에 있든 key 가 같은 값을 모두 모은다
  function collect(obj, key, out = []) {
    if (!obj || typeof obj !== 'object') return out;
    if (Array.isArray(obj)) { for (const v of obj) collect(v, key, out); return out; }
    for (const [k, v] of Object.entries(obj)) {
      if (k === key) out.push(v);
      else collect(v, key, out);
    }
    return out;
  }

  // 1단계: 유튜브 새 스크립트 창이 쓰는 get_panel 요청을 직접 보낸다 (화면에 창이 열리지 않음)
  // 예전 get_transcript 는 2026-12 현재 "Precondition check failed" 로 막혀 있어 쓰지 않는다
  async function fetchTranscriptApi(videoId) {
    const html = await watchHtml(videoId);
    const cmd = collect(extractJsonAfter(html, 'ytInitialData'), 'updateEngagementPanelContentCommand')
      .find((c) => c?.globalConfiguration?.params && /transcript/i.test(JSON.stringify(c)));
    const context = extractJsonAfter(html, '"INNERTUBE_CONTEXT":');
    if (!cmd || !context) return [];
    const panelId = (JSON.stringify(cmd).match(/"(PA\w*transcript\w*)"/i) || [])[1] || 'PAmodern_transcript_view';
    const res = await fetch('https://www.youtube.com/youtubei/v1/get_panel?prettyPrint=false', {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ context, panelId, params: cmd.globalConfiguration.params }),
    });
    if (!res.ok) return [];
    return collect(await res.json(), 'transcriptSegmentViewModel')
      .map((s) => ({ start: TS.parse(s.timestamp), text: String(s.simpleText || '').replace(/\s+/g, ' ').trim() }))
      .filter((x) => x.start != null && x.text);
  }

  // 3단계: 영상 페이지의 자막 트랙 주소로 직접 받기
  async function fetchTimedText(videoId) {
    const player = extractPlayerResponse(await watchHtml(videoId));
    const tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    if (!tracks.length) throw new Error('NO_CAPTIONS');
    const { settings } = await chrome.storage.local.get('settings');
    const prefer = [settings?.lang || 'ko', 'ko', 'en'];
    const manual = tracks.filter((t) => t.kind !== 'asr');
    const auto = tracks.filter((t) => t.kind === 'asr');
    const byLang = (list) => { for (const l of prefer) { const f = list.find((t) => (t.languageCode || '').startsWith(l)); if (f) return f; } return null; };
    const pick = byLang(manual) || byLang(auto) || manual[0] || auto[0];
    const u = new URL(pick.baseUrl);
    u.searchParams.set('fmt', 'json3');
    const r = await fetch(u.toString(), { credentials: 'include' });
    const body = await r.text();
    if (!body) throw new Error('EMPTY_CAPTIONS');
    const data = JSON.parse(body);
    const out = (data.events || [])
      .filter((e) => e.segs)
      .map((e) => ({ start: (e.tStartMs || 0) / 1000, text: e.segs.map((s) => s.utf8 || '').join('').replace(/\s+/g, ' ').trim() }))
      .filter((x) => x.text);
    if (!out.length) throw new Error('EMPTY_CAPTIONS');
    return out;
  }

  // 자막이 없을 때 쓸 재료: 설명란 줄과 챕터 (설명란의 "1:23 제목" 줄은 그 시간으로 둔다)
  async function fetchDescription(videoId) {
    const html = await watchHtml(videoId);
    const details = extractPlayerResponse(html)?.videoDetails || {};
    // 링크는 지우고, 링크만 있던 줄("Facebook:")과 해시태그만 있는 줄은 버린다
    const lines = String(details.shortDescription || '').split(/\n+/)
      .map((s) => s.replace(/https?:\/\/\S+/g, '').trim())
      .filter((s) => s && !/^[^:]{0,40}:$/.test(s) && !/^(#\S+\s*)+$/.test(s)).map((line) => {
      const m = line.match(/^\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?\s*[-–—:|]?\s*(.+)$/);
      return m ? { start: TS.parse(m[1]), text: m[2] } : { start: 0, text: line };
    });
    const hasTimes = lines.some((x) => x.start > 0);
    const chapters = hasTimes ? [] : collect(extractJsonAfter(html, 'ytInitialData'), 'chapterRenderer')
      .map((c) => ({ start: (Number(c.timeRangeStartMillis) || 0) / 1000, text: '챕터: ' + (c.title?.simpleText || '').trim() }))
      .filter((c) => c.text.length > 4);
    const items = lines.concat(chapters).sort((a, b) => a.start - b.start);
    if (items.map((x) => x.text).join(' ').trim().length < 40) throw new Error('NO_DESCRIPTION');
    return { items, duration: Number(details.lengthSeconds) || 0 };
  }

  async function getTranscript(videoId) {
    // 사용자가 이미 열어 둔 스크립트 창이 있으면 그대로 읽는다
    let tr = readDomSegments();
    if (tr.length) return tr;
    try { tr = await fetchTranscriptApi(videoId); } catch (e) { tr = []; }
    if (getVideoId() !== videoId) return [];
    if (tr.length) return tr;
    // 2단계: 그래도 없으면 화면의 스크립트 창을 열어 읽고 다시 닫는다
    const before = expandedPanels();
    const opened = await openTranscriptPanel(videoId);
    if (opened) tr = await waitSegments(videoId, 6500);
    closeTranscriptPanel(before); // 성공·실패와 관계없이 우리가 연 창은 다시 닫는다
    if (tr.length) return tr;
    if (getVideoId() !== videoId) return [];
    return fetchTimedText(videoId);
  }

  // 유튜브 분류가 '음악'인 영상(노래·연주·플레이리스트)은 가사·연주뿐이라 요약하지 않는다. 다른 영상의 분류가 남아 있을 수 있어 영상 번호가 맞을 때만 믿는다
  function isMusicVideo(vid) {
    const genre = document.querySelector('meta[itemprop="genre"]')?.content;
    const id = document.querySelector('meta[itemprop="videoId"]')?.content;
    return genre === 'Music' && (!id || id === vid);
  }

  function friendly(e) {
    const m = String(e?.message || e);
    if (m === 'NO_CAPTIONS') return '이 영상은 자막이 없어서 영상 내용으로는 요약할 수 없어요.';
    if (m === 'MUSIC') return '음악 영상(노래·연주)이에요. 가사나 연주뿐이라 요약할 내용이 없어서 요약하지 않아요.';
    if (m === 'NO_SPEECH') return '이 영상은 말이 거의 없는 음악·연주 영상이에요. 자막에 [음악] 같은 표시뿐이라 요약할 내용이 없어요.';
    if (m === 'NO_DESCRIPTION') return '설명란에도 내용이 거의 없어서 요약할 수 없어요.';
    if (m === 'EMPTY_CAPTIONS') return '자막을 내려받지 못했어요. 영상 설명란의 "스크립트 표시"를 한 번 눌러 연 뒤 다시 시도해 주세요.';
    if (/Extension context invalidated/i.test(m)) return '확장이 업데이트되었어요. 페이지를 새로고침해 주세요.';
    return m;
  }

  /* ---------- 요약 실행 ---------- */

  function fail(message) {
    state.status = 'error';
    state.msg = message;
    state.needSettings = /설정/.test(message);
    render();
  }

  // mode 가 'description' 이면 자막 대신 제목·설명란으로 간단히 요약한다
  function run(mode) {
    if (state.status === 'working' || state.rec?.pending) return;
    const fromDesc = mode === 'description';
    const vid = state.videoId;
    state.status = 'working';
    state.noCaptions = false;
    state.aiStartedAt = 0;
    state.preview = '';
    state.msg = fromDesc ? '설명란을 읽는 중…' : '자막을 가져오는 중…';
    render();
    (async () => {
      try {
        const title = getTitle();
        if (!fromDesc && isMusicVideo(vid)) throw new Error('MUSIC');
        const desc = fromDesc ? await fetchDescription(vid) : null;
        const transcript = desc ? desc.items : state.transcript || await getTranscript(vid);
        if (vid !== state.videoId) return;
        if (!desc) state.transcript = transcript;
        if (!transcript.length) throw new Error('NO_CAPTIONS');
        if (!desc && TS.speech(transcript).none) throw new Error('NO_SPEECH');
        state.aiStartedAt = Date.now();
        state.msg = 'AI가 요약하는 중…';
        render();
        const port = chrome.runtime.connect({ name: 'summarize' });
        port.onMessage.addListener((m) => {
          if (vid !== state.videoId) { port.disconnect(); return; }
          if (m.type === 'progress') {
            state.msg = m.total > 1 ? `AI가 요약하는 중… (${m.done}/${m.total} 단계 완료)` : 'AI가 요약하는 중…';
            refreshProgress();
          } else if (m.type === 'preview') {
            state.preview = m.overview;
            refreshProgress();
          } else if (m.type === 'ping') {
            refreshProgress();
          } else if (m.type === 'partial') {
            // 요약·핵심이 먼저 오면 바로 보여 주고, 타임라인은 만드는 중으로 둔다
            state.rec = { videoId: vid, title, createdAt: Date.now(), result: m.result, pending: true };
            state.status = 'done';
            state.tab = 'key';
            render();
          } else if (m.type === 'result') {
            const keepTab = !!state.rec?.pending;
            const scroll = box.querySelector('.scroll')?.scrollTop || 0;
            state.rec = m.rec;
            state.status = 'done';
            if (!keepTab) state.tab = 'key';
            render();
            if (keepTab) { const sc = box.querySelector('.scroll'); if (sc) sc.scrollTop = scroll; }
            if (m.warning) toast(m.warning);
            port.disconnect();
          } else if (m.type === 'error') {
            fail(m.message);
            port.disconnect();
          }
        });
        port.onDisconnect.addListener(() => {
          if (state.status === 'working' && vid === state.videoId) fail('백그라운드와 연결이 끊겼어요. 다시 시도해 주세요.');
        });
        port.postMessage({ type: 'start', videoId: vid, title, transcript, ...(desc ? { basis: 'description', duration: desc.duration } : {}) });
      } catch (e) {
        if (vid !== state.videoId) return;
        state.noCaptions = ['NO_CAPTIONS', 'NO_SPEECH'].includes(String(e?.message));
        fail(friendly(e));
      }
    })();
  }

  /* ---------- 화면 그리기 ---------- */

  const host = h('div', { id: 'tubesumm-root' });
  host.style.cssText = 'display:block;margin-bottom:12px;';
  // 아직 요약하지 않은 영상에서 패널에 마우스를 올리면 로컬 AI 모델을 미리 올려 둔다 (첫 요약 약 4초 단축)
  // 영상을 열기만 했을 때는 올리지 않아 그래픽카드 메모리를 쓰지 않는다
  let warmedFor = '';
  host.addEventListener('pointerenter', () => {
    if (state.status !== 'idle' || state.rec || warmedFor === state.videoId) return;
    warmedFor = state.videoId;
    chrome.runtime.sendMessage({ type: 'warmup' }).catch(() => {});
  });
  // 패널 글꼴(Pretendard): 그림자 DOM 밖(페이지)에 한 번만 등록해야 적용된다
  if (!document.getElementById('tubesumm-font')) {
    const fontCss = document.createElement('style');
    fontCss.id = 'tubesumm-font';
    fontCss.textContent = "@font-face{font-family:tubeSummSans;src:url('" + chrome.runtime.getURL('fonts/PretendardVariable.woff2') + "') format('woff2');font-weight:100 900;font-display:swap}";
    document.head.append(fontCss);
  }
  const root = host.attachShadow({ mode: 'open' });
  const box = h('div', { class: 'box' });
  // 패널 안 입력칸(메모·찾기)에서 누른 키는 유튜브 단축키(스페이스=재생·정지, f=전체화면 등)로 새어 나가지 않게 막는다
  for (const type of ['keydown', 'keyup', 'keypress']) {
    root.addEventListener(type, (e) => { const t = e.target; if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) e.stopPropagation(); });
  }
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // 유튜브 화면 색·글꼴·칩 버튼 모양에 맞춘다 (html[dark] = 유튜브 다크 모드)
  root.append(h('style', {}, `
    :host { color-scheme:light; --bg:#fff; --fg:#0f0f0f; --fg2:#272727; --sub:#606060; --line:rgba(0,0,0,.1); --chip:rgba(0,0,0,.05); --chip-hover:rgba(0,0,0,.1); --err:#cc0000; --red:#ff0033; --skel:rgba(0,0,0,.06); --bd:rgba(0,0,0,.22); }
    :host([data-theme="dark"]) { color-scheme:dark; --bg:#0f0f0f; --fg:#f1f1f1; --fg2:#e0e0e0; --sub:#aaa; --line:rgba(255,255,255,.2); --chip:rgba(255,255,255,.1); --chip-hover:rgba(255,255,255,.2); --err:#ff4e45; --skel:rgba(255,255,255,.08); --bd:rgba(255,255,255,.3); }
    * { box-sizing:border-box; }
    [hidden] { display:none !important; }
    .box { position:relative; container-type:inline-size; background:var(--bg); color:var(--fg); border:1px solid var(--line); border-radius:12px; font:400 14px/20px tubeSummSans, Pretendard, -apple-system, BlinkMacSystemFont, "Segoe UI", "Malgun Gothic", sans-serif; overflow:hidden; }
    .head, .pad, .scroll, .tabbar, .searchrow, .notepanel { --gx:max(16px, calc((100cqw - 640px) / 2)); padding-inline:var(--gx); }
    button { font:inherit; color:inherit; cursor:pointer; border:0; background:none; -webkit-tap-highlight-color:transparent; }
    button:focus-visible { outline:2px solid var(--fg); outline-offset:2px; }
    textarea:focus, input:focus { outline:0; }
    .ic { flex:none; width:20px; height:20px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
    .head { display:flex; align-items:center; gap:4px; min-height:56px; padding-right:calc(var(--gx) - 6px); }
    .head .icon-btn { width:32px; height:32px; }
    .brand { display:flex; flex:1; align-items:center; gap:12px; min-width:0; padding:8px 0; text-align:left; }
    .mark { flex:none; width:24px; height:24px; border-radius:6px; background:url('${chrome.runtime.getURL('icons/icon48.png')}') center / contain no-repeat; }
    .name { display:flex; flex-direction:column; min-width:0; line-height:1.25; }
    .name b { font-family:inherit; font-size:18px; font-weight:600; letter-spacing:-.01em; }
    .name small { margin-top:2px; overflow:hidden; color:var(--sub); font-size:12px; text-overflow:ellipsis; white-space:nowrap; }
    .name small:empty { display:none; }
    .live { display:inline-block; width:6px; height:6px; margin-right:6px; border-radius:50%; background:var(--red); vertical-align:1px; animation:pulse 1.2s ease-in-out infinite; }
    @keyframes pulse { 50% { opacity:.3; } }
    .icon-btn { display:inline-grid; flex:none; place-items:center; width:40px; height:40px; border-radius:50%; transition:background-color .1s; }
    .icon-btn { color:var(--sub); }
    .icon-btn:hover { background:var(--chip-hover); }
    .icon-btn:active { background:var(--chip-hover); transform:scale(.94); }
    .icon-btn[aria-pressed='true'] { background:var(--chip-hover); }
    .btn { display:inline-flex; align-items:center; justify-content:center; gap:6px; height:34px; padding:0 14px; border:1px solid var(--bd); border-radius:6px; background:transparent; font-size:14px; font-weight:500; white-space:nowrap; transition:background-color .1s, border-color .1s, transform .1s; }
    .btn:hover { background:var(--chip); }
    .btn:active { transform:scale(.98); }
    .btn .ic { width:20px; height:20px; margin-left:-4px; }
    .cta.wide { display:flex; width:100%; height:44px; font-size:15px; font-weight:600; }
    .btn.solid, .cta { border-color:var(--fg); background:var(--fg); color:var(--bg); }
    .btn.solid:hover, .cta:hover { background:var(--fg); opacity:.85; }
    .pad { padding-block:0 16px; }
    .stale { padding-top:14px; display:grid; gap:12px; justify-items:start; }
    .lead { margin:0 0 12px; color:var(--fg2); word-break:keep-all; }
    .muted { color:var(--sub); font-size:12px; line-height:18px; word-break:keep-all; }
    .txbar { display:flex; align-items:center; justify-content:space-between; gap:8px; margin:0 0 10px; }
    .txbar .btn { height:28px; padding:0 10px; font-size:12px; flex:none; }
    .err { display:flex; gap:8px; margin-bottom:12px; color:var(--err); white-space:pre-wrap; word-break:keep-all; }
    .tabbar { display:flex; align-items:stretch; gap:4px; margin-bottom:12px; box-shadow:inset 0 -1px 0 var(--line); }
    .tabs { display:flex; flex:1; gap:20px; min-width:0; overflow-x:auto; scrollbar-width:none; }
    .tab { flex:none; height:40px; padding:0 2px; border-radius:0; color:var(--sub); font-weight:500; white-space:nowrap; transition:color .1s; }
    .tab:hover { color:var(--fg); }
    .tab[aria-selected='true'] { color:var(--fg); box-shadow:inset 0 -2px 0 var(--fg); }
    .tools { display:flex; flex:none; align-self:center; gap:4px; margin-right:-6px; }
    .tools .icon-btn { width:32px; height:32px; }
    .tools .ic { width:20px; height:20px; }
    .searchrow { padding-block:0 12px; }
    .searchbox { display:flex; align-items:center; gap:8px; height:38px; padding:0 2px 0 12px; border:1px solid var(--bd); border-radius:6px; transition:border-color .1s; }
    .searchbox > .ic { width:20px; height:20px; color:var(--sub); }
    .searchbox input { flex:1; min-width:0; height:100%; border:0; background:transparent; color:var(--fg); font:inherit; outline:0; }
    .searchbox input::placeholder { color:var(--sub); }
    .searchbox input::-webkit-search-cancel-button { display:none; }
    .searchbox .icon-btn { width:34px; height:34px; }
    .searchbox .icon-btn .ic { width:20px; height:20px; }
    .count { color:var(--sub); font-size:12px; white-space:nowrap; }
    .scroll { position:relative; max-height:clamp(300px, calc(100vh - 270px), 620px); overflow:auto; overscroll-behavior:contain; padding-block:0 12px; overflow-wrap:anywhere; word-break:keep-all; line-height:22px; font-size:14px; scrollbar-width:thin; scrollbar-color:var(--chip-hover) transparent; }
    .box.noting .scroll { max-height:clamp(160px, calc(100vh - 480px), 420px); }
    .enter { animation:enter .18s ease-out; }
    @keyframes enter { from { opacity:0; transform:translateY(4px); } }
    .overview { margin:0 0 12px; padding:12px; background:var(--chip); border-radius:8px; }
    .overview strong { display:block; margin-bottom:4px; font-size:14px; font-weight:500; }
    .overview p { margin:0; font-size:14px; line-height:20px; }
    .overview .clamp { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:4; overflow:hidden; }
    .overview .clamp.open { display:block; }
    .more { margin-top:4px; padding:0; font-weight:500; }
    .more:hover { text-decoration:underline; }
    .points { margin:0; padding:0; list-style:none; counter-reset:p; }
    .points li { position:relative; padding:8px 0 8px 28px; counter-increment:p; }
    .points li::before { content:counter(p) '.'; position:absolute; left:0; top:8px; width:20px; color:var(--sub); font-weight:500; text-align:right; font-variant-numeric:tabular-nums; }
    .notice { display:flex; gap:8px; align-items:flex-start; margin:0 0 12px; padding:10px 12px; border-radius:8px; background:var(--chip); color:var(--sub); font-size:13px; line-height:18px; }
    .notice svg { flex:none; width:18px; height:18px; fill:currentColor; }
    .disclaimer { margin:8px 0 0; color:var(--sub); font-size:12px; line-height:18px; }
    .row { display:grid; grid-template-columns:52px minmax(0, 1fr); gap:8px; padding:8px; margin:0 -8px; border-radius:8px; transition:background-color .15s; }
    .row:hover { background:var(--chip); }
    .row.active { background:var(--chip); }
    .time { justify-self:start; align-self:start; padding:0; color:var(--fg); font-weight:500; line-height:22px; font-variant-numeric:tabular-nums; }
    .time:hover { text-decoration:underline; }
    .title { font-weight:500; }
    .tl-sum { margin-top:2px; color:var(--sub); white-space:pre-wrap; }
    .bar { display:flex; justify-content:flex-end; margin-bottom:8px; }
    .head .memo { position:relative; }
    .head .memo[aria-expanded='true'] { background:var(--chip); }
    .head .memo .dot { position:absolute; top:5px; right:5px; width:7px; height:7px; border-radius:50%; background:var(--red); box-shadow:0 0 0 2px var(--bg); }
    .steps { display:grid; gap:12px; }
    .step { display:flex; align-items:center; gap:12px; color:var(--sub); }
    .step.on { color:var(--fg); }
    .step .dot { flex:none; display:grid; place-items:center; width:20px; height:20px; border-radius:50%; border:2px solid var(--chip-hover); font-size:11px; }
    .step.done .dot { border:0; background:var(--fg); color:var(--bg); }
    .step.done .dot::before { content:'✓'; }
    .spinner { flex:none; width:20px; height:20px; border:2.5px solid var(--chip-hover); border-top-color:var(--fg); border-radius:50%; animation:spin .8s linear infinite; }
    .elapsed { margin:10px 0 0 32px; color:var(--sub); font-size:12px; }
    @keyframes spin { to { transform:rotate(1turn); } }
    .skel { display:grid; gap:10px; margin:0 0 16px; padding:14px 12px; border-radius:8px; background:var(--chip); }
    .skel i { display:block; height:10px; border-radius:5px; background:linear-gradient(90deg, var(--skel) 25%, var(--chip-hover) 50%, var(--skel) 75%); background-size:200% 100%; animation:shimmer 1.4s linear infinite; }
    .skel i:first-child { width:30%; }
    .skel i:last-child { width:65%; }
    @keyframes shimmer { to { background-position:-200% 0; } }
    .toast { position:absolute; left:12px; right:12px; bottom:12px; z-index:2; width:max-content; max-width:calc(100% - 24px); padding:10px 16px; border-radius:8px; background:var(--fg); color:var(--bg); font-size:14px; box-shadow:0 4px 16px rgba(0,0,0,.25); animation:toast .2s ease-out; }
    @keyframes toast { from { opacity:0; transform:translateY(8px); } }
    ::highlight(tubesumm-find) { background-color:rgba(255, 200, 0, .45); }
    .notepanel { padding-block:12px; border-top:1px solid var(--line); }
    .notepanel .searchbox { height:auto; min-height:38px; align-items:flex-start; }
    .notepanel .searchbox .icon-btn { margin-top:1px; }
    .searchbox textarea { display:block; flex:1; align-self:stretch; min-width:0; min-height:36px; max-height:120px; padding:8px 0; resize:none; color:var(--fg); background:transparent; border:0; outline:0; font:inherit; font-size:14px; line-height:20px; field-sizing:content; }
    textarea::placeholder { color:var(--sub); }
    .grip { display:grid; place-items:center; height:16px; cursor:ns-resize; touch-action:none; border-radius:0 0 12px 12px; }
    .grip::before { content:''; width:36px; height:4px; border-radius:2px; background:var(--chip-hover); transition:background-color .1s; }
    .grip:hover::before, .grip:focus-visible::before, .grip.drag::before { background:var(--sub); }
    .box[data-sized] .scroll { height:var(--sh); max-height:none; }
    @media (prefers-reduced-motion:reduce) { .spinner, .skel i, .enter, .toast, .live { animation:none; } .btn:active, .tab:active, .icon-btn:active { transform:none; } }
    @container (max-width: 340px) { .btn { padding:0 12px; } }
  `), box);

  // 화면 모드: 기본은 유튜브 화면색(없으면 PC 설정)에 맞추고, 설정에서 밝게·어둡게로 고정할 수 있다
  function ytIsDark() {
    // 유튜브가 어두운 테마면 <html dark> 를 붙여 준다. 이 표시가 가장 확실하다 (페이지가 켜지는 중에도 맞다)
    const de = document.documentElement;
    if (de.hasAttribute('dark')) return true;
    // 표시가 없으면 화면의 실제 바탕색으로 한 번 더 본다 (PC 설정이 어두워도 유튜브가 밝으면 밝게)
    for (const el of [document.querySelector('ytd-app'), document.body, de]) {
      const m = el && getComputedStyle(el).backgroundColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (m && (m[4] === undefined || Number(m[4]) > 0.5)) return (0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3]) < 128;
    }
    return false;
  }
  function applyTheme() {
    const dark = state.theme === 'dark' || (state.theme === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : state.theme !== 'light' && ytIsDark());
    if (host.getAttribute('data-theme') !== (dark ? 'dark' : 'light')) host.setAttribute('data-theme', dark ? 'dark' : 'light');
  }
  new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['dark', 'darker-dark-theme', 'class'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  window.addEventListener('yt-navigate-finish', applyTheme);
  document.addEventListener('visibilitychange', applyTheme);
  applyTheme();
  // 페이지가 켜지는 동안 유튜브 색이 바뀔 수 있어, 처음 몇 초는 다시 확인한다
  for (const ms of [300, 1000, 3000, 8000]) setTimeout(applyTheme, ms);

  // 아이콘은 모두 같은 선 스타일(24 격자, 선 2, 둥근 끝)로 맞춘다. 화면에는 20px로 그린다.
  const ring = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
  const ICONS = {
    note: ['M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7', 'M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z'],
    download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5', 'M12 15V3'],
    library: ['M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z'],
    settings: ['M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z', ring(12, 12, 3)],
    collapse: ['m18 15-6-6-6 6'],
    expand: ['m6 9 6 6 6-6'],
    search: [ring(11, 11, 8), 'm21 21-4.3-4.3'],
    close: ['M18 6 6 18', 'm6 6 12 12'],
    follow: [ring(12, 12, 7), 'M12 2v3', 'M12 19v3', 'M2 12h3', 'M19 12h3', ring(12, 12, 1)],
    copy: ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
    refresh: ['M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8', 'M21 3v5h-5', 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16', 'M8 16H3v5'],
    alert: [ring(12, 12, 10), 'M12 8v4', 'M12 16h.01'],
    save: ['M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7', 'M7 3v4a1 1 0 0 0 1 1h7'],
    check: ['M20 6 9 17l-5-5'],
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
  // 설정 탭 열기: 확장이 끊겼거나 응답이 없으면 안내를 띄운다
  function openSettings() {
    chrome.runtime.sendMessage({ type: 'openOptions' }).then((r) => { if (!r?.ok) throw new Error('fail'); })
      .catch((e) => toast(/context invalidated/i.test(String(e?.message)) ? friendly(e) : '설정을 열지 못했어요. 페이지를 새로고침해 주세요.'));
  }

  function iconBtn(name, label, onclick, extra = {}, more = null) {
    return h('button', { class: 'icon-btn', 'aria-label': label, title: label, onclick, ...extra }, icon(name), more);
  }

  // 유튜브식 아래쪽 알림 (복사·저장 결과)
  function toast(text) {
    root.querySelector('.toast')?.remove();
    const t = h('div', { class: 'toast', role: 'status' }, text);
    box.append(t);
    setTimeout(() => t.remove(), 2200);
  }

  function timeBtn(t) {
    return h('button', { class: 'time', title: '이 시간으로 이동', onclick: () => seek(t) }, TS.fmt(t));
  }

  function setCollapsed(v) {
    state.collapsed = v;
    chrome.storage.local.set({ 'ui:collapsed': v }).catch(() => {});
    render();
  }

  function header() {
    const r = state.rec;
    const working = state.status === 'working';
    const sub = state.status === 'done' && r?.pending ? '요약 완료 · 타임라인 만드는 중…'
      : state.status === 'done' && r
      ? `${r.basis === 'description' ? '설명란 요약 · ' : ''}${r.model || ''} · ${new Date(r.createdAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
      : working ? '요약하는 중…' : state.collapsed ? '눌러서 펼치기' : '';
    const toggle = () => setCollapsed(!state.collapsed);
    return h('div', { class: 'head' },
      h('button', { class: 'brand', 'aria-expanded': String(!state.collapsed), title: state.collapsed ? '펼치기' : '접기', onclick: toggle },
        h('span', { class: 'mark', 'aria-hidden': 'true' }),
        h('span', { class: 'name' }, h('b', {}, 'tubeSumm'), h('small', {}, working && h('span', { class: 'live', 'aria-hidden': 'true' }), sub))),
      state.status === 'done' && iconBtn('note', '메모', toggleNote, { class: 'icon-btn memo', 'aria-expanded': String(state.showNote) }, state.note.trim() && h('span', { class: 'dot', title: '작성한 메모가 있어요' })),
      state.status === 'done' && iconBtn('refresh', '다시 요약', run),
      iconBtn('settings', '설정', () => openSettings()),
      iconBtn(state.collapsed ? 'expand' : 'collapse', state.collapsed ? '펼치기' : '접기', toggle));
  }

  function bodyIdle() {
    return h('div', { class: 'pad' },
      h('button', { class: 'btn cta wide', onclick: run }, '요약하기'));
  }

  // 메모창 열기·닫기 (접힌 상태에서 누르면 펼치고 연다)
  function toggleNote() {
    if (state.status !== 'done') return;
    state.showNote = !state.showNote;
    if (state.showNote) state.collapsed = false;
    render();
    box.querySelector(state.showNote ? '.notepanel textarea' : '.head .memo')?.focus();
  }

  function notePanel() {
    const vid = state.videoId;
    const key = 'note:summ:' + vid;
    // 저장 버튼은 아이콘만: 저장 전 디스크, 저장 뒤 체크. 버튼을 눌렀을 때만 저장한다
    const commit = async () => {
      try {
        const text = field.value.trim();
        if (text) await chrome.storage.local.set({ [key]: text });
        else await chrome.storage.local.remove(key);
        if (vid === state.videoId) { state.noteStatus = '저장됨'; save.replaceChildren(icon('check')); toast('메모를 저장했어요'); }
      } catch {
        toast('메모를 저장하지 못했어요');
      }
    };
    const save = iconBtn(state.noteStatus === '저장됨' ? 'check' : 'save', '메모 저장', commit);
    const field = h('textarea', {
      'aria-label': '영상 메모', maxlength: 20000, rows: 1, placeholder: '이 영상에서 기억할 점을 적어 두세요',
      oninput: (e) => { state.note = e.target.value; state.noteStatus = ''; save.replaceChildren(icon('save')); syncNoteDot(); },
    }, state.note);
    // 찾기 칸과 같은 모양
    return h('div', { class: 'notepanel' }, h('div', { class: 'searchbox' }, field, save));
  }

  // 메모 버튼의 "작성됨" 점을 입력에 맞춰 바로 갱신
  function syncNoteDot() {
    const memo = box.querySelector('.head .memo');
    if (!memo) return;
    const dot = memo.querySelector('.dot');
    if (state.note.trim() && !dot) memo.append(h('span', { class: 'dot', title: '작성한 메모가 있어요' }));
    else if (!state.note.trim() && dot) dot.remove();
  }

  function bodyWorking() {
    const ai = state.aiStartedAt > 0;
    const elapsed = ai ? Math.floor((Date.now() - state.aiStartedAt) / 1000) : 0;
    const status = state.preview ? '핵심 포인트와 나머지 탭을 정리하는 중…' : state.msg;
    const step = (active, done, label) => h('div', { class: 'step' + (done ? ' done' : '') + (active ? ' on' : '') },
      active ? h('span', { class: 'spinner', 'aria-hidden': 'true' }) : h('span', { class: 'dot', 'aria-hidden': 'true' }), label);
    return h('div', { class: 'pad progress' },
      state.preview ? overviewCard(state.preview) : h('div', { class: 'skel', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')),
      h('div', { class: 'steps', role: 'status' },
        step(!ai, ai, ai ? '자막 가져오기 완료' : state.msg),
        step(ai, false, ai ? status : 'AI 요약 대기')),
      ai && h('div', { class: 'elapsed' }, `${elapsed}초 경과`));
  }

  function refreshProgress() {
    box.querySelector('.progress')?.replaceWith(bodyWorking());
  }

  function bodyError() {
    return h('div', { class: 'pad' },
      h('div', { class: 'err' }, icon('alert'), h('span', {}, state.msg)),
      state.noCaptions
        ? [h('p', { class: 'muted', style: 'margin:0 0 12px' }, '대신 제목과 설명란만 보고 간단히 요약할 수 있어요. 실제 영상 내용과 다를 수 있어요.'),
          h('button', { class: 'btn cta', onclick: () => run('description') }, '설명란으로 간단히 요약')]
        : state.needSettings
        ? h('button', { class: 'btn cta', onclick: () => openSettings() }, icon('settings'), '설정 열기')
        : h('button', { class: 'btn cta', onclick: run }, icon('refresh'), '다시 시도'));
  }

  // 긴 전체 요약은 4줄로 접어 두고, 넘칠 때만 "더보기"를 보여 준다
  function overviewCard(text, collapsible) {
    const p = h('p', { class: collapsible ? 'clamp' : '' }, text);
    const card = h('div', { class: 'overview', 'data-find': '' }, h('strong', {}, '전체 요약'), p);
    if (collapsible) {
      const more = h('button', { class: 'more', hidden: true, 'aria-expanded': 'false', onclick: () => {
        const open = p.classList.toggle('open');
        more.textContent = open ? '간략히' : '더보기';
        more.setAttribute('aria-expanded', String(open));
      } }, '더보기');
      card.append(more);
      requestAnimationFrame(() => { if (p.scrollHeight > p.clientHeight + 2) more.hidden = false; });
    }
    return card;
  }

  // 시간이 있는 줄: 시간 버튼 + 제목·설명 (재생 위치 강조·찾기 대상)
  function timedRow(t, title, text) {
    return h('div', { class: 'row', 'data-t': t, 'data-find': '' },
      timeBtn(t),
      h('div', {}, title && h('div', { class: 'title' }, title), h('div', { class: title ? 'tl-sum' : '' }, text)));
  }

  function tabKey(r) {
    const desc = state.rec?.basis === 'description';
    return h('div', { class: 'scroll' },
      desc && h('p', { class: 'notice' }, icon('alert'), '자막이 없어 제목·설명란만 보고 만든 요약이에요. 실제 영상 내용과 다를 수 있어요.'),
      r.overview && overviewCard(r.overview, true),
      h('ol', { class: 'points' }, (r.key_points || []).map((k) => h('li', { 'data-find': '' }, k))),
      !desc && h('p', { class: 'disclaimer' }, 'AI가 자막으로 만든 요약이라 틀린 내용이 있을 수 있어요.'));
  }

  // 2단계 요약에서 아직 만드는 중인 탭
  const pendingView = (what, text) => h('div', { class: 'scroll' },
    h('p', { class: 'muted', style: 'margin:0 0 12px' }, text || `${what}을 만드는 중이에요. 먼저 요약 탭을 읽고 계세요.`),
    [0, 1, 2].map(() => h('div', { class: 'skel', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'))));

  function tabTimeline(r) {
    if (state.rec?.pending && !(r.timeline || []).length) return pendingView('타임라인');
    return h('div', { class: 'scroll' }, (r.timeline || []).map((x) => timedRow(x.t, x.title, x.summary)));
  }

  // 저장된 요약을 연 경우처럼 스크립트가 아직 없으면 불러온다 (AI는 부르지 않는다). 동시에 두 번 불러오지 않는다
  let transcriptJob = null;
  function ensureTranscript() {
    if (state.transcript?.length) return Promise.resolve(state.transcript);
    if (transcriptJob) return transcriptJob;
    const vid = state.videoId;
    const cacheKey = 'tr:summ:' + vid;
    transcriptJob = chrome.storage.local.get(cacheKey)
      .then((data) => data[cacheKey]?.length ? data[cacheKey] : getTranscript(vid))
      .then((tr) => {
        if (vid !== state.videoId) return [];
        if (!tr.length) throw new Error('EMPTY_CAPTIONS');
        state.transcript = tr;
        state.tFail = '';
        // 작업공간에서도 볼 수 있게 저장해 둔다 (이미 요약한 영상만)
        if (state.rec && !state.rec.pending) chrome.storage.local.set({ ['tr:summ:' + vid]: tr.map((s) => ({ start: s.start, text: s.text })) }).catch(() => {});
        return tr;
      })
      .catch((err) => { if (vid === state.videoId) state.tFail = friendly(err); throw err; })
      .finally(() => { transcriptJob = null; });
    return transcriptJob;
  }

  // 스크립트 탭을 열면 바로 불러와서 채운다. 실패했을 때만 다시 불러오기 버튼을 보여 준다
  // 스크립트가 요약 언어와 다른 언어인지 겉으로 가늠한다. 같은 문자를 쓰는 언어끼리는 영어 여부만 본다
  function foreignScript(tr, lang) {
    const text = (tr || []).slice(0, 200).map((x) => x.text).join(' ');
    const letters = (text.match(/\p{L}/gu) || []).length;
    if (letters < 20) return false;
    const share = (re) => (text.match(re) || []).length / letters;
    const words = text.toLowerCase().match(/[a-z']+/g) || [];
    const stops = words.filter((w) => /^(the|and|to|of|is|you|that|it|in|for|this|are|with|on)$/.test(w)).length;
    const english = words.length > 10 && stops / words.length >= 0.12;
    if (lang === 'ko') return share(/[\uAC00-\uD7A3]/g) < 0.3;
    if (lang === 'ja') return share(/[\u3040-\u30FF]/g) < 0.15;
    if (lang === 'zh') return share(/[\u4E00-\u9FFF]/g) < 0.3 || share(/[\u3040-\u30FF]/g) > 0.1;
    if (lang === 'en') return !english;
    return share(/[A-Za-z\u00C0-\u017F]/g) < 0.6 || english;
  }

  // 저장해 둔 번역이 있으면 불러온다 (스크립트 탭을 처음 열 때 한 번)
  function loadTranslation() {
    if (state.tx !== undefined || !state.videoId) return;
    const vid = state.videoId;
    const key = 'trx:summ:' + vid;
    state.tx = false;
    chrome.storage.local.get(['settings', key]).then((got) => {
      if (vid !== state.videoId) return;
      const priorLang = state.txLang;
      state.txLang = got.settings?.lang || 'ko';
      const saved = got[key];
      if (saved?.blocks?.length && saved.lang === state.txLang) state.tx = saved;
      if (state.tab === 'script' && (state.tx || priorLang !== state.txLang)) render();
    }, () => {});
  }

  function startTranslate() {
    const vid = state.videoId;
    if (!state.transcript?.length || state.txRun) return;
    state.txErr = '';
    state.txRun = { done: 0, total: 0 };
    render();
    const port = chrome.runtime.connect({ name: 'translate' });
    state.txPort = port;
    const finish = (err) => { state.txRun = null; state.txPort = null; state.txErr = err || ''; if (state.tab === 'script') render(); };
    port.onMessage.addListener((m) => {
      if (vid !== state.videoId) return;
      if (m.type === 'progress') {
        state.txRun = { done: m.done, total: m.total };
        const label = box.querySelector('.txbar .muted');
        if (label) label.textContent = `번역하는 중… (${m.done}/${m.total})`;
      } else if (m.type === 'done') {
        finish(m.failed ? `일부(${m.failed}묶음)는 번역하지 못해 원문 그대로 두었어요.` : '');
        port.disconnect();
      } else if (m.type === 'cancelled') { finish(''); port.disconnect(); }
      else if (m.type === 'error') { finish(m.message); port.disconnect(); }
    });
    port.onDisconnect.addListener(() => { if (state.txRun && vid === state.videoId) finish('백그라운드와 연결이 끊겼어요. 다시 눌러 주세요.'); });
    port.postMessage({ type: 'start', videoId: vid, transcript: state.transcript.map((x) => ({ start: x.start, text: x.text })) });
  }

  // 지금 스크립트 탭에 보이는 줄들 (번역이 있으면 번역, 원문 보기를 눌렀으면 원문)
  function scriptBlocks() {
    return state.tx?.blocks?.length && !state.showOrig ? state.tx.blocks : TS.blocks(state.transcript || [], 20, 600);
  }

  function txBar() {
    if (state.txRun) {
      const r = state.txRun;
      return h('div', { class: 'txbar' },
        h('span', { class: 'muted' }, r.total ? `번역하는 중… (${r.done}/${r.total})` : '번역을 시작하는 중…'),
        h('button', { class: 'btn', onclick: () => state.txPort?.postMessage({ type: 'cancel', videoId: state.videoId }) }, '취소'));
    }
    if (state.tx?.blocks?.length) {
      return h('div', { class: 'txbar' },
        h('span', { class: 'muted' }, state.showOrig ? '영상 원문이에요.' : `AI 번역이에요 (${state.tx.model || ''}). 어색한 곳은 원문을 보세요.`),
        h('button', { class: 'btn', onclick: () => { state.showOrig = !state.showOrig; render(); } }, state.showOrig ? '번역 보기' : '원문 보기'));
    }
    if (foreignScript(state.transcript, state.txLang)) {
      const name = TS.languages[state.txLang] || '한국어';
      return h('div', { class: 'txbar' },
        h('span', { class: 'muted' }, state.txErr || `영상 원문이에요. 요약 언어(${name})로 번역할 수 있어요.`),
        h('button', { class: 'btn', onclick: startTranslate }, `${name}로 번역`));
    }
    return null;
  }

  function tabScript() {
    const blocks = scriptBlocks();
    if (blocks.length) {
      loadTranslation();
      return h('div', { class: 'scroll' }, txBar(), blocks.map((b) => timedRow(b.start, '', b.text)));
    }
    if (state.tFail) {
      return h('div', { class: 'scroll' },
        h('p', { class: 'muted', style: 'margin:0 0 12px' }, state.tFail),
        h('button', { class: 'btn cta', onclick: () => { state.tFail = ''; if (state.tab === 'script') render(); } }, icon('refresh'), '다시 불러오기'));
    }
    const vid = state.videoId;
    ensureTranscript().then(
      () => { if (vid === state.videoId && state.tab === 'script' && state.status === 'done') render(); },
      () => { if (vid === state.videoId && state.tab === 'script' && state.status === 'done') render(); });
    return pendingView('스크립트', '스크립트를 불러오는 중이에요…');
  }

  // 찾기: 현재 탭에서 맞는 줄만 남기고 글자를 노랗게 칠한다
  let findCount = null;
  function applySearch(view) {
    const q = state.query.trim().toLowerCase();
    CSS.highlights?.delete('tubesumm-find');
    const ranges = [];
    let hits = 0;
    view.querySelectorAll('[data-find]').forEach((el) => {
      const ok = !q || el.textContent.toLowerCase().includes(q);
      el.hidden = !ok;
      if (!ok || !q) return;
      hits++;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent.toLowerCase();
        for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) {
          const range = new Range();
          range.setStart(n, i);
          range.setEnd(n, i + q.length);
          ranges.push(range);
        }
      }
    });
    if (ranges.length && globalThis.Highlight) CSS.highlights.set('tubesumm-find', new Highlight(...ranges));
    if (findCount) findCount.textContent = q ? (hits ? `${hits}개` : '없어요') : '';
  }

  const TABS = [['key', '요약'], ['timeline', '타임라인'], ['script', '스크립트']];
  const TIMED = new Set(['timeline', 'script']);

  function bodyDone() {
    const r = state.rec.result || {};
    const views = { key: tabKey, timeline: tabTimeline, script: tabScript };
    let view = h('div');
    const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': '요약 보기' });
    const input = h('input', { type: 'search', placeholder: '요약에서 찾기', 'aria-label': '요약에서 찾기', oninput: (e) => { state.query = e.target.value; applySearch(view); } });
    input.value = state.query;
    findCount = h('span', { class: 'count', 'aria-live': 'polite' });
    const searchRow = h('div', { class: 'searchrow', hidden: !state.showSearch });
    const openSearch = (open) => {
      state.showSearch = open;
      searchRow.hidden = !open;
      searchBtn.setAttribute('aria-pressed', String(open));
      if (open) input.focus();
      else { state.query = ''; input.value = ''; applySearch(view); }
    };
    searchRow.append(h('div', { class: 'searchbox' }, icon('search'), input, findCount,
      iconBtn('close', '찾기 닫기', () => { openSearch(false); searchBtn.focus(); })));
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { openSearch(false); searchBtn.focus(); } });
    const searchBtn = iconBtn('search', '요약에서 찾기', async () => {
      // 저장된 요약을 연 경우 스크립트가 아직 없으면 먼저 불러와야 그 안에서 찾을 수 있다
      if (state.tab === 'script' && !state.transcript?.length && !state.showSearch) {
        const vid = state.videoId;
        try { await ensureTranscript(); } catch (err) { toast(friendly(err)); return; }
        if (vid !== state.videoId) return;
        state.showSearch = true;
        render();
        box.querySelector('.searchbox input')?.focus();
        return;
      }
      openSearch(!state.showSearch);
    }, { 'aria-pressed': String(state.showSearch) });
    const followBtn = iconBtn('follow', '재생 위치 따라가기', () => {
      state.follow = !state.follow;
      followBtn.setAttribute('aria-pressed', String(state.follow));
      chrome.storage.local.set({ 'ui:follow': state.follow }).catch(() => {});
      toast(state.follow ? '재생 위치를 따라가요' : '재생 위치 따라가기를 껐어요');
      state.activeIdx = -1;
      onTime();
    }, { 'aria-pressed': String(state.follow) });

    // 지금 열린 탭의 내용만 복사한다
    const COPY = {
      key: ['요약', () => [r.overview, (r.key_points || []).map((k) => `- ${k}`).join('\n')].filter(Boolean).join('\n\n')],
      timeline: ['타임라인', () => (r.timeline || []).map((x) => `[${TS.fmt(x.t)}] ${x.title}${x.summary ? ` — ${x.summary}` : ''}`).join('\n')],
      script: ['스크립트', () => scriptBlocks().map((b) => `[${TS.fmt(b.start)}] ${b.text}`).join('\n')],
    };
    // 스크립트 탭이 내용을 읽은 후 버튼을 활성화한다.
    const tabText = () => {
      const text = COPY[state.tab][1]();
      if (!text) toast('내용이 없어요');
      return text || null;
    };
    const copyBtn = iconBtn('copy', '복사', async () => {
      const name = COPY[state.tab][0];
      const text = tabText();
      if (!text) return;
      try { await navigator.clipboard.writeText(text); toast(`${eulReul(name)} 복사했어요`); }
      catch { toast('클립보드에 쓰지 못했어요. 브라우저 권한을 확인해 주세요.'); }
    });
    const downloadBtn = iconBtn('download', '내려받기', () => {
      const name = COPY[state.tab][0];
      const text = tabText();
      if (!text) return;
      const file = `${(state.rec?.title || state.videoId).replace(/[\\/:*?"<>|]/g, '_')}_${name}.txt`;
      const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' })), download: file });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast(`${eulReul(name)} 파일로 내려받았어요`);
    });

    const show = (id) => {
      state.tab = id;
      for (const t of tabs.children) t.setAttribute('aria-selected', String(t.dataset.id === id));
      followBtn.hidden = !TIMED.has(id);
      const copyLabel = `${COPY[id][0]} 복사`;
      copyBtn.title = copyLabel;
      copyBtn.setAttribute('aria-label', copyLabel);
      // 찾기도 열린 탭 안에서만 찾는다
      const findLabel = `${COPY[id][0]}에서 찾기`;
      input.placeholder = findLabel;
      input.setAttribute('aria-label', findLabel);
      searchBtn.title = findLabel;
      searchBtn.setAttribute('aria-label', findLabel);
      const dlLabel = `${COPY[id][0]} 내려받기 (.txt)`;
      downloadBtn.title = dlLabel;
      downloadBtn.setAttribute('aria-label', dlLabel);
      const next = views[id](r);
      copyBtn.disabled = downloadBtn.disabled = id === 'script' && !scriptBlocks().length;
      if (!reduceMotion) next.classList.add('enter');
      view.replaceWith(next);
      view = next;
      state.rowEls = [...view.querySelectorAll('[data-t]')];
      state.activeIdx = -1;
      applySearch(view);
      onTime();
    };
    // 설명란 요약에는 스크립트가 없고, 내용이 빈 탭은 숨긴다
    const desc = state.rec.basis === 'description';
    const shown = TABS.filter(([id]) => !desc || id === 'key' || (id !== 'script' && (r[id] || []).length));
    if (!shown.some(([id]) => id === state.tab)) state.tab = 'key';
    for (const [id, label] of shown) {
      tabs.append(h('button', { class: 'tab', role: 'tab', 'data-id': id, 'aria-selected': 'false', onclick: () => { if (state.tab !== id) show(id); } }, label));
    }
    const out = h('div', {}, h('div', { class: 'tabbar' }, tabs, h('div', { class: 'tools' }, followBtn, searchBtn, copyBtn, downloadBtn)), searchRow, view);
    show(state.tab);
    return out;
  }

  function render() {
    if (stale()) return;
    const noteOpen = state.showNote && state.status === 'done'; // 메모는 요약이 끝난 뒤에만
    box.classList.toggle('noting', noteOpen && !state.collapsed);
    if (state.collapsed) { box.replaceChildren(header()); return; }
    const body = state.status === 'working' ? bodyWorking()
      : state.status === 'error' ? bodyError()
      : state.status === 'done' ? bodyDone() : bodyIdle();
    box.toggleAttribute('data-sized', state.height > 0);
    if (state.height > 0) box.style.setProperty('--sh', state.height + 'px'); else box.style.removeProperty('--sh');
    box.replaceChildren(header(), body, ...(noteOpen ? [notePanel()] : []), ...(state.status === 'done' ? [grip()] : []));
  }

  // 아래 가장자리를 끌어서 목록 높이를 조절 (더블클릭하면 원래대로, 방향키로도 조절)
  const H_MIN = 160;
  function setHeight(px, save) {
    const max = Math.max(H_MIN, window.innerHeight - 140);
    state.height = px ? Math.round(Math.min(max, Math.max(H_MIN, px))) : 0;
    box.toggleAttribute('data-sized', state.height > 0);
    if (state.height > 0) box.style.setProperty('--sh', state.height + 'px'); else box.style.removeProperty('--sh');
    if (save) chrome.storage.local.set({ 'ui:height': state.height }).catch(() => {});
  }
  function grip() {
    const cur = () => box.querySelector('.scroll')?.getBoundingClientRect().height || 320;
    const g = h('div', { class: 'grip', role: 'separator', 'aria-orientation': 'horizontal', tabindex: '0', title: '끌어서 높이 조절 (두 번 누르면 원래대로)', 'aria-label': '목록 높이 조절',
      onpointerdown: (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const y0 = e.clientY, h0 = cur();
        g.setPointerCapture(e.pointerId);
        g.classList.add('drag');
        const move = (ev) => setHeight(h0 + ev.clientY - y0, false);
        const up = () => {
          g.classList.remove('drag');
          g.removeEventListener('pointermove', move);
          g.removeEventListener('pointerup', up);
          g.removeEventListener('pointercancel', up);
          setHeight(state.height, true);
        };
        g.addEventListener('pointermove', move);
        g.addEventListener('pointerup', up);
        g.addEventListener('pointercancel', up);
      },
      ondblclick: () => setHeight(0, true),
      onkeydown: (e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        setHeight(cur() + (e.key === 'ArrowDown' ? 40 : -40), true);
      },
    });
    return g;
  }

  // 재생 위치에 맞는 줄(타임라인·스크립트)을 강조하고, 켜 두면 그 줄로 스크롤
  function onTime() {
    if (state.status !== 'done' || state.collapsed || !TIMED.has(state.tab) || !watchedVideo) return;
    const rows = state.rowEls || [];
    const t = watchedVideo.currentTime;
    let idx = -1;
    rows.forEach((el, i) => { if (Number(el.dataset.t) <= t + 0.5) idx = i; });
    if (idx === state.activeIdx) return;
    state.activeIdx = idx;
    rows.forEach((el, i) => el.classList.toggle('active', i === idx));
    const row = rows[idx];
    const sc = row?.closest('.scroll');
    // 사용자가 목록 위에 마우스를 올려 읽는 중이면 끌고 가지 않는다
    if (state.follow && row && !row.hidden && sc && !sc.matches(':hover')) {
      sc.scrollTo({ top: Math.max(0, row.offsetTop - 12), behavior: reduceMotion ? 'auto' : 'smooth' });
    }
  }

  /* ---------- 페이지에 붙이고 영상이 바뀌면 초기화 ---------- */

  async function resetFor(vid) {
    state.videoId = vid;
    state.transcript = null;
    state.tx = undefined;
    state.txRun = null;
    state.txErr = '';
    state.showOrig = false;
    state.tFail = '';
    transcriptJob = null;
    state.rec = null;
    state.status = 'idle';
    state.tab = 'key';
    state.note = '';
    state.noteStatus = '';
    state.showNote = false;
    state.query = '';
    state.showSearch = false;
    state.rowEls = [];
    render();
    try {
      const key = 'summ:' + vid;
      const noteKey = 'note:' + key;
      const got = await chrome.storage.local.get([key, noteKey]);
      if (state.videoId !== vid) return;
      if (!state.note && got[noteKey]) {
        state.note = got[noteKey];
        if (state.showNote) render();
      }
      if (got[key] && state.status === 'idle') {
        state.rec = got[key];
        state.status = 'done';
        render();
      }
    } catch (e) { /* 확장이 갱신된 경우 등 */ }
  }

  function mount() {
    applyTheme(); // 유튜브가 늦게 테마를 바꾸는 경우도 따라간다
    const vid = getVideoId();
    if (!vid) { host.remove(); state.videoId = null; return; }
    const watch = document.querySelector('ytd-watch-flexy');
    if (!watch) return;
    const side = watch.querySelector('#secondary-inner') || watch.querySelector('#secondary');
    const target = side?.getClientRects().length ? side : watch.querySelector('#below');
    if (!target) return;
    if (host.parentElement !== target) target.prepend(host);
    if (stale()) return; // 연결이 끊긴 옛 패널은 안내만 보여 준다
    if (state.videoId !== vid) resetFor(vid);
    const v = getVideo();
    if (v && v !== watchedVideo) {
      watchedVideo?.removeEventListener('timeupdate', onTime);
      watchedVideo = v;
      v.addEventListener('timeupdate', onTime);
    }
  }

  render();
  // 접기·재생 위치 따라가기 설정은 영상이 바뀌어도 유지한다
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes['ui:theme']) { state.theme = changes['ui:theme'].newValue || 'auto'; applyTheme(); }
    // 번역이 끝나 저장되면 바로 보여 준다
    const tkey = 'trx:summ:' + state.videoId;
    if (area === 'local' && state.videoId && changes[tkey]?.newValue?.blocks?.length) {
      state.tx = changes[tkey].newValue;
      state.showOrig = false;
      if (state.tab === 'script') render();
    }
  });
  chrome.storage.local.get(['ui:collapsed', 'ui:follow', 'ui:height', 'ui:theme']).then((got) => {
    state.theme = ['light', 'dark', 'system'].includes(got['ui:theme']) ? got['ui:theme'] : 'auto';
    applyTheme();
    state.height = Number(got['ui:height']) > 0 ? Number(got['ui:height']) : 0;
    state.collapsed = got['ui:collapsed'] === true;
    state.follow = got['ui:follow'] !== false;
    render();
  }, () => {});
  document.addEventListener('yt-navigate-finish', mount);
  setInterval(mount, 1000);
  mount();
})();
