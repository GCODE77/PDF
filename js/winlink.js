// 새 창 · 탭 분리 + 창 사이 확대·스크롤 동기 (PC 전용, 폰에서는 아무것도 만들지 않는다)
// - Electron: window.electronAPI.openInNewWindow (IPC) 로 메인이 BrowserWindow 를 하나 더 만든다
// - 웹/PWA: window.open + BroadcastChannel 로 같은 origin 새 창에 바이트 전달
// - 동기: BroadcastChannel('pdfg-winsync') 로 확대율·스크롤 위치(비율)를 주고받는다
import { S, $, h, toast, on } from './state.js';
import * as V from './viewer.js';

const api = window.electronAPI;
const enabled = () => !V.isPhone();
const rid = () => Math.random().toString(36).slice(2, 10);
const winId = rid();
const hasBC = typeof BroadcastChannel !== 'undefined';

// CSS 는 css/winlink.css 하나. index.html 링크가 따로 없으면 여기서 붙인다 (이미 있으면 중복하지 않음)
(() => {
  if ([...document.styleSheets].some(s => (s.href || '').includes('winlink.css'))) return;
  if (document.querySelector('link[href$="winlink.css"]')) return;
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'css/winlink.css'; document.head.append(l);
})();

// ---------- 새 창으로 보내기 ----------
// 보내기에 성공하면 true (그때만 호출한 쪽이 원래 탭을 닫는다). 실패·시간 초과·취소는 false (원래 탭 유지)
// opts.cancelled: () => boolean  처리 중 창의 「취소」 상태. 기다리는 동안 0.2초마다 확인한다
const READY_MS = 15000;                                  // 새 창이 뜨기를 기다리는 최대 시간
const gotMs = bytes => 15000 + Math.min(60000, Math.round((bytes?.length || 0) / 1048576 * 300));   // 받는 쪽이 문서를 여는 시간: 15초 + 1MB 당 0.3초 (최대 75초)
export async function sendDoc(name, bytes, dirty, opts = {}) {
  if (!enabled()) return false;
  const isCancelled = () => { try { return !!opts.cancelled?.(); } catch { return false; } };
  const token = rid();
  // 취소 감시: 취소되면 true 로 끝나는 Promise (정리 함수 포함)
  let cancelIv = 0;
  const cancelP = new Promise(res => { cancelIv = setInterval(() => { if (isCancelled()) { clearInterval(cancelIv); res('cancel'); } }, 200); });
  const stopWatch = () => clearInterval(cancelIv);
  try {
    if (api?.openInNewWindow) {
      const call = api.openInNewWindow(name, bytes, !!dirty, token, !!opts.locked).then(r => ({ r }), e => ({ e }));
      const x = await Promise.race([call, cancelP]);
      if (x === 'cancel' || isCancelled()) { try { api.cancelNewWindow?.(token); } catch { /* 무시 */ } toast('취소했습니다. 원래 탭은 그대로 둡니다'); return false; }
      if (x.e) { toast('새 창을 열지 못했습니다: ' + String(x.e.message || x.e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''), 'err'); return false; }
      if (x.r && x.r.ok) return true;
      toast('새 창을 열지 못했습니다', 'err'); return false;
    }
    if (!hasBC) { toast('이 브라우저는 새 창으로 문서를 보낼 수 없습니다', 'err'); return false; }
    const xfer = new BroadcastChannel('pdfg-winxfer');
    let w = null;
    try {
      w = window.open(location.pathname + '?win=' + token, '_blank');
      if (!w) { toast('팝업이 차단되었습니다. 주소창 오른쪽의 팝업 차단 표시를 눌러 이 사이트를 허용한 뒤 다시 시도해 주세요', 'err'); return false; }
      const wait = (type, ms) => new Promise(res => {
        const end = v => { clearTimeout(t); xfer.removeEventListener('message', f); res(v); };
        const t = setTimeout(() => end('timeout'), ms);
        const f = e => { if (e.data?.t === type && e.data.token === token) end('ok'); };
        xfer.addEventListener('message', f);
        cancelP.then(() => end('cancel'));
      });
      const closeNew = () => { try { w.close(); } catch { /* 무시 */ } };
      const r1 = await wait('ready', READY_MS);
      if (r1 === 'cancel' || isCancelled()) { closeNew(); toast('취소했습니다. 원래 탭은 그대로 둡니다'); return false; }
      if (r1 !== 'ok') { closeNew(); toast('새 창이 ' + READY_MS / 1000 + '초 안에 준비되지 않았습니다. 원래 탭은 그대로 둡니다. 잠시 뒤 다시 시도해 주세요', 'err'); return false; }
      const gotP = wait('got', gotMs(bytes));
      xfer.postMessage({ t: 'doc', token, name, bytes, dirty: !!dirty, locked: !!opts.locked });
      const r2 = await gotP;
      // 취소 감시 간격(0.2초) 안에 새 창의 답이 먼저 와도 취소를 지킨다
      if (r2 === 'cancel' || isCancelled()) { toast('취소했습니다. 새 창에 문서가 이미 열렸을 수 있으니 확인해 주세요. 원래 탭은 그대로 둡니다'); return false; }
      if (r2 !== 'ok') { toast('새 창이 문서를 열었는지 확인하지 못했습니다. 원래 탭은 그대로 둡니다 (새 창에 문서가 열려 있으면 그 창을 닫아 주세요)', 'err'); return false; }
      return true;
    } finally { xfer.close(); }
  } finally { stopWatch(); }
}

// 새 창으로 열린 웹 창이 문서를 받는다 (?win=토큰)
function receiveWeb(openDoc) {
  const token = new URLSearchParams(location.search).get('win');
  if (!token || !hasBC) return;
  const xfer = new BroadcastChannel('pdfg-winxfer');
  let done = false;
  const ping = () => { if (!done) xfer.postMessage({ t: 'ready', token }); };
  xfer.onmessage = async e => {
    const m = e.data;
    if (!m || m.t !== 'doc' || m.token !== token || done) return;
    done = true;
    const ok = await openDoc(m.name, m.bytes instanceof Uint8Array ? m.bytes : new Uint8Array(m.bytes), m.dirty, m.locked);
    if (ok) xfer.postMessage({ t: 'got', token });
    xfer.close();
  };
  ping(); const iv = setInterval(() => { if (done) clearInterval(iv); else ping(); }, 300);
  setTimeout(() => clearInterval(iv), 30000);
  try { history.replaceState(null, '', location.pathname); } catch { /* 무시 */ }
}

// ---------- 탭 요소에 끌어내기 · 우클릭 메뉴 붙이기 ----------
let menuEl = null;
function closeMenu() { menuEl?.remove(); menuEl = null; }
function showMenu(x, y, items) {
  closeMenu();
  menuEl = h('div', { class: 'wl-menu', role: 'menu' }, items.map(it => h('button', { role: 'menuitem', class: 'wl-mi', onclick: () => { closeMenu(); it.run(); } }, it.label)));
  document.body.append(menuEl);
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px';
  menuEl.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
  menuEl.querySelector('button')?.focus();
}
addEventListener('click', closeMenu); addEventListener('blur', closeMenu); addEventListener('resize', closeMenu);
addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); }, true);

// 창 밖에 놓였는지: 화면 좌표를 창 사각형과 비교 (좌표가 전부 0 이면 알 수 없으므로 옮기지 않는다)
export function droppedOutside(e) {
  if (!e.screenX && !e.screenY && !e.clientX && !e.clientY) return false;
  const l = window.screenX, t = window.screenY;
  return e.screenX < l || e.screenX > l + window.outerWidth || e.screenY < t || e.screenY > t + window.outerHeight;
}
export function attachTab(el, id, hooks) {
  if (!enabled()) return;
  el.addEventListener('dragend', e => { if (e.dataTransfer?.dropEffect === 'none' && droppedOutside(e)) hooks.move(id); });
  el.addEventListener('contextmenu', e => {
    e.preventDefault(); e.stopPropagation();
    showMenu(e.clientX, e.clientY, [{ label: '새 창에서 열기', run: () => hooks.move(id) }, { label: '탭 닫기', run: () => hooks.close(id) }]);
  });
}

// ---------- 창 사이 확대·스크롤 동기 ----------
const state = { on: false, peers: new Map() };
let sc = null, btn = null, suppress = 0, raf = 0;
const now = () => performance.now();
function peerCount() { const t = Date.now(); for (const [k, v] of state.peers) if (t - v > 12000) state.peers.delete(k); return state.peers.size; }
function paintBtn() {
  if (!btn) return;
  btn.hidden = peerCount() < 1;
  btn.setAttribute('aria-pressed', String(state.on));
  btn.textContent = state.on ? '창 동기 켜짐' : '창 동기 꺼짐';
  btn.title = '다른 PDF 공작소 창과 확대·스크롤 위치를 함께 움직입니다';
}
function initSync() {
  if (!enabled() || !hasBC) return;
  const ch = new BroadcastChannel('pdfg-winsync');
  const send = m => { try { ch.postMessage({ ...m, from: winId }); } catch { /* 무시 */ } };
  const frac = (pos, size, view) => (size - view) > 0 ? pos / (size - view) : 0;
  const pushView = () => {
    if (!state.on || !S.pdf || now() < suppress) return;
    clearTimeout(raf);       // rAF 는 가려진 창에서 멈추므로 타이머를 쓴다
    raf = setTimeout(() => send({ t: 'view', zoom: S.zoom, fx: frac(sc.scrollLeft, sc.scrollWidth, sc.clientWidth), fy: frac(sc.scrollTop, sc.scrollHeight, sc.clientHeight) }), 40);
  };
  ch.onmessage = e => {
    const m = e.data; if (!m || m.from === winId) return;
    if (m.t === 'hi') { state.peers.set(m.from, Date.now()); send({ t: 'here', sync: state.on }); paintBtn(); }
    else if (m.t === 'here') { state.peers.set(m.from, Date.now()); if (m.sync && !state.on) state.on = true; paintBtn(); }
    else if (m.t === 'bye') { state.peers.delete(m.from); paintBtn(); }
    else if (m.t === 'mode') { state.on = !!m.on; paintBtn(); }
    else if (m.t === 'view' && state.on && S.pdf && !$('#editor').hidden) {
      suppress = now() + 250;
      if (Math.abs(m.zoom - S.zoom) / S.zoom > 0.005) V.setZoom(m.zoom);
      const apply = () => { sc.scrollLeft = m.fx * (sc.scrollWidth - sc.clientWidth); sc.scrollTop = m.fy * (sc.scrollHeight - sc.clientHeight); suppress = now() + 250; };
      apply(); setTimeout(apply, 80);
    }
  };
  const bar = $('.tabs');
  btn = h('button', { class: 'wl-sync', type: 'button', hidden: true, 'aria-pressed': 'false', onclick: () => { state.on = !state.on; send({ t: 'mode', on: state.on }); paintBtn(); if (state.on) { suppress = 0; pushView(); } } });
  bar?.append(btn);
  sc = $('#viewer');
  sc?.addEventListener('scroll', pushView, { passive: true });
  on('zoom', pushView);
  addEventListener('pagehide', () => send({ t: 'bye' }));
  send({ t: 'hi' });
  setInterval(() => { send({ t: 'hi' }); paintBtn(); }, 5000);
  window.__winlink = { state, winId, paintBtn };
}

// openDoc(name, bytes, dirty) => Promise<boolean>  (main.js 가 S.openBytes 로 연결)
export function initWinLink(openDoc) {
  if (!enabled()) return;
  receiveWeb(openDoc);
  initSync();
}
