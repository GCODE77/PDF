// 공용 상태 · 유틸리티
import { isNative, nativeSave } from './native.js';   // 안드로이드 앱(Capacitor)에서만 동작, 웹·Electron 은 영향 없음
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export const S = {
  bytes: null,          // 현재 문서(Uint8Array)
  name: 'document.pdf',
  pdf: null,            // pdf.js 문서
  n: 0,
  overlays: {},         // pageIndex -> [obj]
  imgs: {},             // imgId -> dataURL
  hist: [], fut: [],
  tool: 'select',
  zoom: 1,              // 1 = 100% (96dpi)
  fit: 'width',
  dirty: false,
  uid: 1,
  selected: null,
  curPage: 1,
  style: { color: '#111111', size: 16, bold: false, ink: '#e1251b', inkW: 3, hl: '#ffe14d', wo: '#ffffff', note: '#fff3a0' },
};

const bus = new EventTarget();
export const emit = (t, d) => bus.dispatchEvent(new CustomEvent(t, { detail: d }));
export const on = (t, f) => bus.addEventListener(t, e => f(e.detail));

export const icon = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

export function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}

export function toast(msg, kind = '') {
  const t = h('div', { class: 'toast ' + kind, role: 'status' }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.classList.add('out'), 3200);
  setTimeout(() => t.remove(), 3700);
}

// 처리 중 오버레이 (진행률 + 취소)
export function busy(msg = '처리 중…', opts = {}) {
  const root = $('#busy');
  const bar = h('div', { class: 'bar ind' }, h('i'));
  const txt = h('div', { class: 'bt' }, msg);
  const info = h('div', { class: 'binfo' });
  const cnt = h('div', { class: 'bcount', hidden: true });
  const stopBtn = opts.stoppable ? h('button', { class: 'btn primary small', title: '지금까지 처리한 것까지만 결과로 씁니다', onclick: () => { api.stopped = true; stopBtn.disabled = true; txt.textContent = '중지하는 중… 지금까지 한 것을 정리합니다'; } }, '중지 · 지금까지 것 적용') : null;
  // 취소 버튼은 실제로 취소를 처리하는 호출(cancellable·stoppable·onCancel)에만 보인다
  const cancel = h('button', { class: 'btn ghost', hidden: !(opts.cancellable || opts.stoppable || opts.onCancel), onclick: () => { api.cancelled = true; opts.onCancel?.(); cancel.disabled = true; if (stopBtn) stopBtn.disabled = true; txt.textContent = '취소하는 중…'; } }, opts.stoppable ? '취소 (결과 버림)' : '취소');
  const box = h('div', { class: 'busybox', role: 'status', 'aria-live': 'polite' }, h('div', { class: 'spin' }), txt, cnt, bar, info, h('div', { class: 'btnrow center' }, stopBtn, cancel));
  root.replaceChildren(box);
  root.hidden = false;
  const t0 = Date.now();
  let pct = null;
  const fmt = sec => (sec < 60 ? `${Math.max(1, Math.round(sec))}초` : sec < 3600 ? `${Math.floor(sec / 60)}분 ${Math.round(sec % 60)}초` : `${Math.floor(sec / 3600)}시간 ${Math.round((sec % 3600) / 60)}분`);
  const render = () => {
    const el = (Date.now() - t0) / 1000;
    if (pct != null && pct >= 0.995) info.textContent = '마무리하는 중…';
    else if (pct != null && pct > 0.03) info.textContent = `${Math.round(pct * 100)}% · 남은 시간 약 ${fmt(el * (1 - pct) / pct)} · 경과 ${fmt(el)}`;
    else if (pct != null) info.textContent = `${Math.round(pct * 100)}% · 경과 ${fmt(el)}`;
    else info.textContent = `처리 중입니다. 경과 ${fmt(el)} (오래 걸릴 수 있어요)`;
  };
  const timer = setInterval(render, 500);
  render();
  const api = {
    cancelled: false, stopped: false,
    set(m, p) {
      if (m) {
        txt.textContent = m;
        const mm = /(\d+)\s*\/\s*(\d+)\s*(?:장|쪽|페이지|개)?/.exec(m);
        if (mm && +mm[2] > 1) { cnt.hidden = false; cnt.textContent = `${mm[1]} / ${mm[2]}장`; }
      }
      if (p != null) { pct = Math.max(0, Math.min(1, p)); bar.classList.remove('ind'); bar.firstChild.style.width = Math.round(pct * 100) + '%'; render(); }
    },
    close() { clearInterval(timer); root.hidden = true; root.replaceChildren(); },
  };
  return api;
}

export const fmtSize = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(0) + ' KB' : (b / 1048576).toFixed(2) + ' MB';

// 저장 결과를 약속으로 돌려준다: 'completed' | 'cancelled' | 'interrupted' | 'unknown'(저장 창이 없는 브라우저: 내려받기 결과를 알 수 없음)
const pendingDl = new Map();      // 설치 앱: blob 주소 -> resolve
export function downloadDone(d) { // 설치 앱: main 프로세스가 알려 주는 저장 결과
  const res = pendingDl.get(d.url); pendingDl.delete(d.url);
  const state = d.state || 'completed';
  if (state === 'completed') savedDialog(d);
  else if (state === 'interrupted') toast(`저장이 중단되었습니다: ${d.name || ''}. 다시 저장해 주세요`, 'err');
  res?.(state);
}
export function download(data, name, mime = 'application/octet-stream') {
  if (isNative) {                                  // 안드로이드 앱: blob 앵커 다운로드가 안 되므로 앱 캐시에 쓰고 「공유/저장」 시트를 연다
    const b = busy('저장 파일을 준비하는 중…');
    return nativeSave(data, name, mime, () => b.close()).then(ok => (ok ? 'completed' : 'cancelled'))
      .catch(e => { b.close(); console.error(e); toast('저장하지 못했습니다: ' + (e?.message || e), 'err'); return 'interrupted'; });
  }
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  // 일반 웹의 Chrome·Edge: 저장 창을 쓰면 취소와 실패를 알 수 있다 (설치 앱·안드로이드는 제외)
  if (!window.electronAPI && window.showSaveFilePicker && !/Android/i.test(navigator.userAgent)) return pickerSave(blob, name);
  return anchorSave(blob, name);
}
async function pickerSave(blob, name) {
  const ext = /\.[A-Za-z0-9]{1,15}$/.exec(name)?.[0];
  const type = (blob.type || '').split(';')[0] || 'application/octet-stream';
  let file;
  try {
    file = await window.showSaveFilePicker({ suggestedName: name, ...(ext ? { types: [{ accept: { [type]: [ext] } }] } : {}) });
  } catch (e) {
    if (e?.name === 'AbortError') return 'cancelled';
    return anchorSave(blob, name);                 // 사용자 동작 직후가 아니어서 거부되는 등: 기존 다운로드로
  }
  let out;
  try {
    out = await file.createWritable();
    await out.write(blob);
    await out.close();
  } catch (e) {
    console.error(e);
    out?.abort().catch(() => {});
    toast(`저장하지 못했습니다: ${file.name}. 다시 저장해 주세요`, 'err');
    return 'interrupted';
  }
  savedDialog({ name: file.name, size: blob.size });
  return 'completed';
}
function anchorSave(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  const result = window.electronAPI ? new Promise(res => pendingDl.set(a.href, res)) : Promise.resolve('unknown');
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  if (!window.electronAPI) savedDialog(null);      // 웹·폰: 저장 경로를 알 수 없으니 요청 직후 안내 (설치 앱은 저장이 끝난 뒤 main 프로세스가 알림)
  return result;
}

// 저장한 뒤의 안내: 저장이 끝났을 때만 okMsg 를 띄운다(취소하면 취소 안내, 중단은 download 쪽에서 이미 안내). 끝났으면 true
export async function downloadNotify(data, name, mime, okMsg) {
  const how = await download(data, name, mime);
  if (how === 'cancelled') toast('저장을 취소했습니다');
  else if (how !== 'interrupted' && okMsg) toast(how === 'unknown' ? okMsg.replace('저장했습니다', '내려받기 시작했습니다') : okMsg, 'ok');   // unknown: 저장됐는지 알 수 없다
  return how !== 'cancelled' && how !== 'interrupted';
}

// ---------- 저장 완료 창 ----------
let savedModal = null;
export function savedDialog(info) {
  savedModal?.close();                              // 연속 저장 때 창이 쌓이지 않게 이전 것은 닫는다
  const api = window.electronAPI;
  let body, actions;
  if (info && api?.openPath) {
    const fail = m => toast(m, 'err');
    body = h('div', { class: 'saved-info' },
      h('p', {}, h('b', {}, '저장했습니다.')),
      h('p', { class: 'saved-row' }, h('span', { class: 'muted' }, '이름 '), info.name),
      h('p', { class: 'saved-row' }, h('span', { class: 'muted' }, '크기 '), fmtSize(info.size || 0)),
      h('p', { class: 'saved-row saved-path' }, h('span', { class: 'muted' }, '위치 '), info.path));
    actions = [
      { label: '파일 열기', kind: 'primary', keep: true, run: async () => { const r = await api.openPath(info.path); if (r) { fail('파일을 열지 못했습니다: ' + r); return false; } } },
      { label: '폴더 열기', keep: true, run: async () => { if (!(await api.showInFolder(info.path))) { fail('폴더를 열지 못했습니다'); return false; } } },
      { label: '닫기' }];
  } else if (info) {                                // 웹의 저장 창으로 저장을 마친 경우 (경로는 브라우저가 알려 주지 않는다)
    body = h('p', {}, h('b', {}, '저장했습니다. '), `${info.name} (${fmtSize(info.size || 0)})`);
    actions = [{ label: '닫기', kind: 'primary' }];
  } else {
    body = h('p', {}, '다운로드를 시작했습니다. 브라우저의 다운로드 폴더를 확인하세요.');
    actions = [{ label: '닫기', kind: 'primary' }];
  }
  const m = modal({ title: info ? '저장 완료' : '다운로드', body, actions, onClose: () => { if (savedModal === m) savedModal = null; } });
  savedModal = m;
  return m;
}

export const baseName = n => n.replace(/\.[^.]+$/, '');

// "1-3, 5, 8-" -> [0,1,2,4,7,...]  (0부터 시작, 중복 제거, 입력 순서 유지)
export function parseRange(str, max) {
  const out = [], seen = new Set();
  const s = String(str || '').trim();
  if (!s) return null;
  for (const part of s.split(/[,\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*[-~]\s*(\d*)$/);
    let a, b;
    if (m) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : max; }
    else if (/^\d+$/.test(part)) { a = b = +part; }
    else return null;
    if (a > b) [a, b] = [b, a];
    if (a < 1 || b > max) return null;
    for (let i = a; i <= b; i++) if (!seen.has(i)) { seen.add(i); out.push(i - 1); }
  }
  return out.length ? out : null;
}

export function pickFiles(accept, multiple = false, capture = false) {
  return new Promise(res => {
    const i = h('input', { type: 'file', accept, multiple, style: { display: 'none' } });
    if (capture) i.setAttribute('capture', 'environment');
    i.addEventListener('change', () => { res([...i.files]); i.remove(); });
    i.addEventListener('cancel', () => { res([]); i.remove(); });
    document.body.append(i);
    i.click();
  });
}

export const readBytes = async f => new Uint8Array(await f.arrayBuffer());
export const uid = () => 'o' + (S.uid++);
export const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 모달 ----------
let modalCount = 0;
const modalStack = [];
// 가장 위 창을 올바르게 닫는다(DOM만 지우면 투명 막이 남아 클릭이 막힌다)
export function closeTopModal() { const t = modalStack[modalStack.length - 1]; if (t) t.close(); }
export function modal({ title, body, actions = [], wide = false, onClose }) {
  const root = $('#modal-root');
  let closed = false;
  const onKey = e => {
    if (e.key === 'Escape' && modalStack[modalStack.length - 1] === api && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); close(); }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    const i = modalStack.indexOf(api); if (i >= 0) modalStack.splice(i, 1);
    wrap.remove(); modalCount--; if (!modalCount) root.hidden = true; onClose && onClose();
  };
  const foot = h('div', { class: 'm-foot' });
  const api = { close, body: null, foot, buttons: {} };
  for (const a of actions) {
    const b = h('button', {
      class: 'btn ' + (a.kind || 'ghost'),
      onclick: async () => {
        if (a.run) {
          b.disabled = true;
          try { const r = await a.run(api); if (r === false) { b.disabled = false; return; } }
          catch (e) { console.error(e); toast(e.message || '오류가 발생했습니다', 'err'); b.disabled = false; return; }
        }
        if (!a.keep) close();
        else b.disabled = false;
      },
    }, a.icon ? [h('span', { html: icon(a.icon) }), a.label] : a.label);
    api.buttons[a.id || a.label] = b;
    foot.append(b);
  }
  const b = h('div', { class: 'm-body' }, body);
  api.body = b;
  const wrap = h('div', { class: 'm-wrap', onmousedown: e => { if (e.target === wrap && !actions.some(a => a.kind === 'primary' && a.noDismiss)) close(); } },
    h('div', { class: 'm-box' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'm-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', 'aria-label': '닫기', onclick: close, html: icon('x') })),
      b, foot));
  root.append(wrap);
  root.hidden = false;
  modalCount++;
  modalStack.push(api);
  document.addEventListener('keydown', onKey, true);
  setTimeout(() => (wrap.querySelector('[autofocus], input, select, textarea') || wrap.querySelector('.btn.primary'))?.focus(), 30);
  return api;
}
