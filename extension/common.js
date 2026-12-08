/* 공통 함수: 화면(content)·백그라운드·팝업이 같이 쓴다 */
globalThis.TS = {
  windowsUpdates() {
    return chrome.runtime.getManifest().version_name?.endsWith(' (Windows)') === true;
  },
  checkKeyTransport(cfg) {
    if (!cfg.apiKey || !cfg.baseUrl) return;
    const url = new URL(cfg.baseUrl);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
      throw new Error('API 키를 전송할 외부 서버는 HTTPS 주소를 사용해 주세요.');
    }
  },
  languages: { ko: '한국어', en: 'English', ja: '日本語', zh: '简体中文', es: 'Español', fr: 'Français', de: 'Deutsch' },

  ollamaPreset: {
    provider: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKey: '',
    model: 'qwen3.5:4b',
    chunkChars: 8000,
  },

  // 이 PC 로컬 AI(Ollama) 기본 주소와 추천 모델 (설치 스크립트 setup/install-local-ai.ps1 과 같은 목록)
  ollamaHost: 'http://127.0.0.1:11434',
  localModels: [
    { id: 'qwen3.5:2b', label: '가벼움', size: '약 2.7GB', fit: '그래픽카드 없는 보통 PC·메모리 8GB, 빠르지만 요약이 짧아요' },
    { id: 'qwen3.5:4b', label: '기본', size: '약 3.3GB', fit: '그래픽카드 3GB 이상 또는 8코어·메모리 16GB PC, 속도와 품질의 균형' },
    { id: 'qwen3.5:9b', label: '고품질', size: '약 6.6GB', fit: '그래픽카드 메모리 8GB 이상 PC' },
  ],

  updateFiles: 'https://raw.githubusercontent.com/ncreative7/tubeSumm/',
  updateReleaseUrl: 'https://api.github.com/repos/ncreative7/tubeSumm/releases/latest',
  // 두 버전 비교 (1.10.0 > 1.9.0). a 가 더 새로우면 1, 같으면 0, 더 낮으면 -1, 읽을 수 없으면 null
  cmpVersion(a, b) {
    const parse = (v) => (/^\d+(\.\d+){0,3}$/.test(String(v).trim()) ? String(v).trim().split('.').map(Number) : null);
    const x = parse(a), y = parse(b);
    if (!x || !y) return null;
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] || 0) - (y[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  },

  // 초 -> "1:02" 또는 "1:02:03"
  fmt(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
  },

  // "1:02:03" -> 초 (못 읽으면 null)
  parse(str) {
    const a = String(str || '').trim().split(':').map(Number);
    if (!a.length || a.some((n) => Number.isNaN(n))) return null;
    if (a.length === 3) return a[0] * 3600 + a[1] * 60 + a[2];
    if (a.length === 2) return a[0] * 60 + a[1];
    return a[0];
  },

  // 자막에 실제 말이 얼마나 있는지 센다. [음악]·♪ 같은 표시와 괄호 안 소리 설명은 말이 아니다.
  // 말이 거의 없는 연주·음악 영상은 요약할 내용이 없어, AI가 없는 말을 지어내지 않도록 미리 걸러낸다
  speech(tr) {
    const text = (tr || []).map((s) => String(s.text || '')).join(' ').replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】|[♪♫♬♩]/g, ' ');
    const chars = (text.match(/[\p{L}\p{N}]/gu) || []).length;
    const minutes = Math.max(0.2, ((tr || []).at(-1)?.start || 0) / 60);
    return { chars, none: chars < 400 && chars / minutes < 30 };
  },

  // 자막 짧은 줄들을 약 span초 단위로 묶는다 (AI에 보낼 양을 줄이고 화면도 읽기 쉽게)
  blocks(tr, span = 20, maxChars = 600) {
    const out = [];
    let cur = null;
    for (const s of tr || []) {
      const txt = String(s.text || '').replace(/\s+/g, ' ').trim();
      if (!txt) continue;
      if (cur && s.start - cur.start < span && cur.text.length + txt.length < maxChars) {
        cur.text += ' ' + txt;
      } else {
        cur = { start: s.start, text: txt };
        out.push(cur);
      }
    }
    return out;
  },

  videoUrl(id, t) {
    return `https://www.youtube.com/watch?v=${encodeURIComponent(id)}` + (t ? `&t=${Math.floor(t)}s` : '');
  },

  videoIdFromUrl(input) {
    try {
      const url = new URL(input);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return null;
      let id;
      if (url.hostname === 'youtu.be') id = url.pathname.split('/')[1];
      else if (['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)) {
        id = url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(?:shorts|live|embed)\/([^/]+)\/?$/.exec(url.pathname)?.[1];
      }
      return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : null;
    } catch {
      return null;
    }
  },

  recordKey(rec) {
    return `summ:${rec.videoId}`;
  },

  // 요약 한 건 -> 마크다운
  toMarkdown(rec, note = '') {
    const r = rec.result || {};
    const L = [];
    L.push(`# ${rec.title || rec.videoId || ''}`);
    L.push('');
    L.push(TS.videoUrl(rec.videoId), '');
    if (rec.basis === 'description') L.push('> 자막이 없어 제목·설명란만 보고 만든 요약이에요.', '');
    if (r.overview) { L.push(r.overview); L.push(''); }
    if ((r.key_points || []).length) {
      L.push('## 핵심 요약');
      r.key_points.forEach((k) => L.push(`- ${k}`));
      L.push('');
    }
    for (const [items, label] of [[r.timeline, '타임라인']]) {
      if (!items?.length) continue;
      L.push(`## ${label}`);
      for (const x of items) {
        const ref = `[${TS.fmt(x.t)}](${TS.videoUrl(rec.videoId, x.t)})`;
        L.push(`- ${ref} **${x.title}** — ${x.summary}`);
      }
      L.push('');
    }
    if (note.trim()) L.push('## 메모', note.trim(), '');
    return L.join('\n');
  },
};
