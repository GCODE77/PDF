// 뷰어(페이지 표시 · 확대/축소) + 편집 개체(텍스트·메모·서명·이미지·형광펜·펜·가리기)
import { S, $, $$, h, icon, emit, on, toast, uid, pickFiles, modal, busy } from './state.js';
import { FS, whiteToAlpha, pixelate, mosaicTile, MOSAIC_LEVELS, MOSAIC_NOTE, extractPages } from './pdfcore.js';
import { editableLines, sampleRegion } from './layout.js';
import { allFonts, GROUP_ORDER, cssFamily, loadDisplay, isLoaded, hasBold, measure, baseOf, addUserFont } from './textfonts.js';
import * as D from './doc.js';

const GAP = 14, PAD = 16;
// 페이지 표시 방식: 한 페이지 / 스크롤 / 두 페이지 / 두 페이지 스크롤 / 네 페이지(2×2) / 네 열 스크롤
const LAYOUTS = { single: { cols: 1, per: 1, cont: false }, scroll: { cols: 1, cont: true }, two: { cols: 2, per: 2, cont: false }, twoscroll: { cols: 2, cont: true }, four: { cols: 2, per: 4, cont: false }, fourscroll: { cols: 4, cont: true }, book: { cols: 2, per: 2, cont: false, book: true } };
// 책 보기: 폰 세로처럼 화면이 좁고 길면 펼침면 대신 한 장씩 보여 준다
const bookSingle = () => !!viewerEl && matchMedia('(max-width: 820px)').matches && viewerEl.clientWidth < viewerEl.clientHeight;
const LY = () => { const L = LAYOUTS[S.layout?.mode] || LAYOUTS.scroll; return L.book && bookSingle() ? { ...L, cols: 1, per: 1 } : L; };
export const isBook = () => S.layout?.mode === 'book';
const loadLayout = () => { try { const v = JSON.parse(localStorage.getItem('pdfg.layout') || 'null'); if (v && LAYOUTS[v.mode]) return { mode: v.mode, gap: v.gap !== false, cover: !!v.cover, rtl: !!v.rtl }; } catch { /* 기본값 */ } return { mode: 'scroll', gap: true, cover: false, rtl: false }; };
const saveLayout = () => { try { localStorage.setItem('pdfg.layout', JSON.stringify(S.layout)); } catch { /* 저장 불가 */ } };
const FIELD_LABEL = { text: '텍스트', check: '체크', radio: '선택', drop: '목록', sign: '서명' };
const HLT = new Set(['highlight', 'underline', 'strike']);
const PALETTE = ['#111111', '#e1251b', '#1473e6', '#1f9d55', '#f59e0b', '#7c3aed'];
const HL_PALETTE = ['#ffe14d', '#7ee787', '#7cc7ff', '#ff9ec7', '#ffb26b'];
const WO_PALETTE = ['#ffffff', '#f5f5f5', '#fff7d6', '#000000'];

let viewerEl, pagesEl, pdfjsLib, barEl;
let info = [];           // 페이지별 {w,h,el,canvas,textEl,hlEl,ovEl,rendered,rendering,gen,task}
let tops = [];
let gen = 0, pointerDown = false;
const scale = () => S.zoom * FS;
export const isPhone = () => matchMedia('(max-width: 820px)').matches;

// 입력 중인 것을 확정하는 함수들: 저장·flush·currentBytes 앞에서 D.commitEditing() 이 부른다
let textDone = null, fieldDone = null, lineSaving = Promise.resolve();
S.commitEditing = async () => {
  const a = document.activeElement;
  if (a && barEl?.contains(a)) a.blur();        // 서식 막대 입력칸에 치던 값 먼저 반영(change)
  textDone?.();
  fieldDone?.();
  lineFmt?.commit();
  await lineSaving;
};

// ======================== 초기화 ========================
export async function initViewer() {
  viewerEl = $('#viewer'); pagesEl = $('#pages'); barEl = $('#objbar');
  S.layout = loadLayout();
  pdfjsLib = await D.getPdfjs();
  on('doc-loaded', build);
  on('overlays-changed', () => { renderOverlays(); info.forEach((_, i) => buildEditLayer(i)); });
  viewerEl.addEventListener('scroll', () => requestAnimationFrame(kick), { passive: true });
  new ResizeObserver(() => {
    if (lineFmt) { kick(); return; }     // 본문 수정 중 창 크기 변화(폰 키보드 등)로는 다시 배치하지 않는다
    if (isBook() && S.pdf && info.length && bookSingle() !== lastSingle) { relayout(); return; }     // 폰을 돌려 펼침면 <-> 한 장으로 바뀜
    if (S.fit && S.pdf) fit(S.fit, true); else kick();
  }).observe(viewerEl);
  viewerEl.addEventListener('pointerdown', e => {
    pointerDown = true;
    if (!e.target.closest('.obj, #objbar, .hd, .rotx')) deselect();
    if (S.tool === 'hand') startPan(e);
  });
  addEventListener('pointerup', () => { pointerDown = false; });
  initBlankDragSelect();
  viewerEl.addEventListener('wheel', e => {
    if (autoTimer && !e.ctrlKey) toggleAutoScroll(false);
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY);
  }, { passive: false });
  initPinch();
  initHighlightSelection();
  addEventListener('keydown', onKey);
  addEventListener('paste', onPaste);
  initBook();
  on('tool', updateBar);
  on('selection', updateBar);
}

// 글자 드래그 선택 보정: 글자 위가 아니라 빈 곳(여백·글자 사이)에서 시작해도 가장 가까운 글자부터 선택되게 한다.
// 기본 동작은 빈 곳에서 시작하면 선택이 아예 안 되거나 끊긴다.
function initBlankDragSelect() {
  const nearest = (tl, x, y) => {
    let best = null, bd = 1e12;
    for (const s of tl.children) {
      if (s.tagName !== 'SPAN' || !s.firstChild || s.firstChild.nodeType !== 3 || !s.textContent) continue;
      const r = s.getBoundingClientRect(); if (!r.width && !r.height) continue;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const d = dy * dy * 4 + dx * dx;                 // 같은 줄(세로 겹침)을 우선
      if (d < bd) { bd = d; best = { s, r }; }
    }
    if (!best) return null;
    const { s, r } = best, n = s.firstChild, len = n.textContent.length;
    let off;
    if (x <= r.left) off = 0; else if (x >= r.right) off = len;
    else {
      const cp = document.caretPositionFromPoint?.(x, y);
      if (cp && s.contains(cp.offsetNode)) off = cp.offset;
      else { const cr = document.caretRangeFromPoint?.(x, y); off = cr && s.contains(cr.startContainer) ? cr.startOffset : Math.round((x - r.left) / r.width * len); }
    }
    return { node: n, off: Math.max(0, Math.min(len, off)) };
  };
  pagesEl.addEventListener('mousedown', e => {
    if (e.button !== 0 || !e.target.classList?.contains('textLayer')) return;     // 글자 위에서 시작하면 기본 동작
    const tl0 = e.target, a = nearest(tl0, e.clientX, e.clientY);
    if (!a) return;
    e.preventDefault();
    const sel = getSelection(); sel.removeAllRanges();
    let moved = false;
    const mv = ev => {
      if (!(ev.buttons & 1)) { up(); return; }
      const under = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.textLayer') || tl0;
      const f = nearest(under, ev.clientX, ev.clientY) || nearest(tl0, ev.clientX, ev.clientY);
      if (!f) return;
      moved = true;
      sel.setBaseAndExtent(a.node, a.off, f.node, f.off);
    };
    const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); if (!moved) sel.removeAllRanges(); };
    addEventListener('mousemove', mv); addEventListener('mouseup', up);
  });
}

function onPaste(e) {
  if (!S.pdf || e.target.closest?.('input, textarea, select') || e.target.isContentEditable) return;
  if (clip && !clip.stale) return;                              // 앱 안에서 복사한 것은 키 처리에서 붙여넣음
  const dt = e.clipboardData; if (!dt) return;
  e.preventDefault();
  pasteSystem(dt).then(ok => { if (ok === false) toast('붙여넣을 그림이나 글자가 없습니다'); });
}

function onKey(e) {
  if (!S.pdf || e.target.closest('input, textarea, select') || e.target.isContentEditable) return;
  const mod = e.ctrlKey || e.metaKey, kk = e.key.toLowerCase();
  if (mod && (kk === 'c' || kk === 'x') && (S.tool === 'marquee' ? S.marq : S.selected)) { e.preventDefault(); (S.tool === 'marquee' ? copyRegion : copySelected)(kk === 'x'); }
  else if (mod && kk === 'v' && clip && !clip.stale) { e.preventDefault(); pasteClip(); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && S.tool === 'marquee' && S.marq) { e.preventDefault(); copyRegion(true, true); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && S.selected) { e.preventDefault(); removeSelected(); }
  else if (e.key === 'Escape') { clearMarq(); deselect(); setTool('select'); }
}

// ======================== 페이지 구성 ========================
let building = false;
async function build({ keepPage, fresh }) {
  const keep = keepPage ? S.curPage : 1;
  // 다시 그린 뒤에도 같은 쪽의 같은 자리에 머물도록 쪽 안에서의 위치(pt)와 가로 위치를 기억
  const rel = keepPage && LY().cont && tops[keep - 1] >= 0 ? Math.max(0, (viewerEl.scrollTop - tops[keep - 1]) / scale()) : 0;
  const left = keepPage ? viewerEl.scrollLeft : 0;
  building = true;
  setTimeout(() => { building = false; }, 6000);      // 만일의 경우 잠금이 남지 않게
  gen++;
  info.forEach(p => p.task?.cancel?.());
  const old = keepPage ? info : [];      // 깜빡임 방지: 크기가 같은 쪽은 이전 그림을 그대로 두고 새 그림이 완성되면 바꿔치기
  const sizes = await Promise.all(Array.from({ length: S.n }, (_, i) => S.pdf.getPage(i + 1).then(p => { const v = p.getViewport({ scale: 1 }); return [v.width, v.height]; })));
  pagesEl.replaceChildren(); info = [];
  sizes.forEach(([w, hh], i) => {
    const p = { w, h: hh, rendered: false, rendering: false, gen: 0 };
    const o = old[i];
    p.canvas = (o && o.canvas.width > 0 && Math.abs(o.w / o.h - w / hh) < 0.004) ? o.canvas : h('canvas');
    p.textEl = h('div', { class: 'textLayer' });
    p.hlEl = h('div', { class: 'hlLayer' });
    p.linkEl = h('div', { class: 'linkLayer' });
    p.ovEl = h('div', { class: 'ovl' });
    p.editEl = h('div', { class: 'editLayer' });
    p.el = h('div', { class: 'page', 'data-p': i }, p.canvas, p.textEl, p.hlEl, p.linkEl, p.ovEl, p.editEl, h('span', { class: 'pno' }, String(i + 1)));
    bindPage(p, i);
    pagesEl.append(p.el);
    info.push(p);
  });
  tops = [];
  if (fresh) S.fit = 'auto';
  const target = Math.min(keep, S.n);
  S.curPage = target;
  if (S.fit) fit(S.fit, true); else layout();
  if (keepPage && LY().cont && info[target - 1]) {
    const p = info[target - 1];
    viewerEl.scrollTop = Math.max(0, tops[target - 1] - 8 + Math.min(rel * scale(), Math.max(0, p.h * scale() - 60)));
    viewerEl.scrollLeft = left;
    S.curPage = target; emit('page-changed');
  } else { S.curPage = target; scrollToPage(target); }
  building = false;
  renderOverlays();
  emit('pages-built');
}

function applyGrid() {
  const L = LY(), st = pagesEl.style, gapPx = S.layout.gap ? GAP : 0;
  st.gap = gapPx + 'px';
  if (L.cols > 1) { st.display = 'grid'; st.gridTemplateColumns = `repeat(${L.cols}, max-content)`; st.justifyContent = 'center'; st.alignItems = 'start'; }
  else { st.display = ''; st.gridTemplateColumns = ''; st.justifyContent = ''; st.alignItems = ''; }
  info.forEach(p => { p.el.style.gridColumnStart = ''; p.el.style.gridRowStart = ''; });
  if (L.book && L.cols === 2) {
    bookCols();
    // 펼침면에서 각 쪽의 칸을 직접 정한다(왼쪽 철: 앞 쪽이 왼쪽 칸, 오른쪽 철: 앞 쪽이 오른쪽 칸). 홀로 남은 쪽도 짝이 있었을 자리에 둔다
    const rtl = !!S.layout.rtl, cv = !!S.layout.cover;
    info.forEach((p, i) => {
      const n = i + 1, first = cv ? (n === 1 || n % 2 === 0) : (n % 2 === 1);   // 펼침면의 앞 쪽인가
      p.el.style.gridColumnStart = String(rtl ? (first ? 2 : 1) : (first ? 1 : 2));
      p.el.style.gridRowStart = '1';                                              // 같은 펼침면의 두 쪽은 항상 같은 줄(뒤 쪽이 앞 칸으로 가도 다음 줄로 밀리지 않게)
      if (cv && n === 1) p.el.style.gridColumnStart = rtl ? '1' : '2';           // 표지 단독: 왼쪽 철은 오른쪽 칸, 오른쪽 철은 왼쪽 칸
    });
  } else if (L.cols === 2 && S.layout.cover && info[0]) info[0].el.style.gridColumnStart = '2';
}
// 책 보기: 열 폭을 보이는 쪽 폭으로 고정(안 보이는 짝의 칸 폭이 0 이 되어 홀로 남은 쪽이 가운데로 가는 것을 막는다)
function bookCols() {
  if (!isBook() || LY().cols !== 2 || !info.length) return;
  const w = Math.max(...groupOf(S.curPage).map(n => (info[n - 1]?.w || 0) * scale()));
  if (w > 0) pagesEl.style.gridTemplateColumns = `repeat(2, ${w}px)`;
}
function groupOf(n) {
  const per = LY().per || 1;
  if (per === 1) return [n];
  if (per === 2 && S.layout.cover) { if (n === 1) return [1]; const s = 2 + Math.floor((n - 2) / 2) * 2; return [s, s + 1].filter(x => x <= S.n); }
  const s = Math.floor((n - 1) / per) * per + 1;
  return Array.from({ length: per }, (_, i) => s + i).filter(x => x <= S.n);
}
function applyVisibility() {
  const grp = LY().cont ? null : groupOf(S.curPage);
  info.forEach((p, i) => { p.el.style.display = (!grp || grp.includes(i + 1)) ? '' : 'none'; });
}
const measureTops = () => { tops = info.map(p => (p.el.style.display === 'none' ? -1 : p.el.offsetTop)); };
function layout() {
  if (lineFmt && lineEl?.isConnected) lineFmt.commit();     // 다시 배치하면 입력칸이 사라지므로 먼저 확정
  const k = scale();
  applyGrid(); applyVisibility();
  info.forEach(p => { p.el.style.width = p.w * k + 'px'; p.el.style.height = p.h * k + 'px'; });
  measureTops();
  $$('.obj', pagesEl).forEach(el => { const f = findObj(el.dataset.id); if (f) styleObj(el, f.o); });
  placeMarq();
  info.forEach(p => { p.gen++; p.task?.cancel?.(); p.rendered = false; p.rendering = false; p.textEl.replaceChildren(); p.linkEl.replaceChildren(); });
  kick();
  emit('zoom');
}

export function fit(mode, soft) {
  if (!info.length) return;
  S.fit = mode;
  const p = info[Math.max(0, S.curPage - 1)] || info[0];
  const aw = viewerEl.clientWidth - (isPhone() ? 12 : 56), ah = viewerEl.clientHeight - 32;
  if (aw <= 0) return;
  const L = LY(), gapPx = S.layout.gap ? GAP : 0;
  let z = (aw - (L.cols - 1) * gapPx) / (L.cols * p.w) / FS;
  if (mode === 'page') { const rows = L.cont ? 1 : Math.ceil((L.per || 1) / L.cols); z = Math.min(z, (ah - (rows - 1) * gapPx) / (rows * p.h) / FS); }
  if (mode === 'auto' && !isPhone()) z = Math.min(z, 1.15);
  z = Math.max(0.2, Math.min(5, z));
  if (soft && Math.abs(z - S.zoom) < 0.002 && tops.length) { kick(); return; }
  S.zoom = z;
  layout();
}

export function setZoom(z, cx, cy) {
  z = Math.max(0.2, Math.min(5, z));
  if (Math.abs(z - S.zoom) < 0.001) return;
  const r = viewerEl.getBoundingClientRect();
  cx = cx == null ? r.width / 2 : cx - r.left; cy = cy == null ? r.height / 2 : cy - r.top;
  const ratio = z / S.zoom;
  const px = viewerEl.scrollLeft + cx, py = viewerEl.scrollTop + cy;
  S.fit = null; S.zoom = z;
  layout();
  viewerEl.scrollLeft = px * ratio - cx; viewerEl.scrollTop = py * ratio - cy;
}
export const zoomBy = (f, cx, cy) => setZoom(S.zoom * f, cx, cy);

export function stepPage(dir) {
  if (LY().cont) { scrollToPage(S.curPage + dir, true); return; }
  const g = groupOf(S.curPage);
  scrollToPage(dir > 0 ? g[g.length - 1] + 1 : g[0] - 1);
}
export const layoutState = () => ({ ...S.layout, ...LY() });
function relayout() { if (!info.length) return; lastSingle = bookSingle(); layout(); fit(LY().cont ? (S.fit || 'auto') : 'page'); scrollToPage(S.curPage); }
export function setLayout(mode) { if (!LAYOUTS[mode]) return; S.layout.mode = mode; saveLayout(); relayout(); }
export function setLayoutOpt(key, val) { S.layout[key] = val; saveLayout(); relayout(); }
let lastSingle = false;
// ---- 책 보기: 가로 이동 전환 ----
function bookAnim(dir) {
  const vis = (S.layout.rtl ? -dir : dir) * 36;          // 다음 쪽은 읽는 방향 쪽에서 들어온다
  info.forEach(p => {
    if (p.el.style.display === 'none') return;
    p.el.style.setProperty('--bk-from', vis + 'px');
    p.el.classList.remove('bk-in'); void p.el.offsetWidth; p.el.classList.add('bk-in');
    setTimeout(() => p.el.classList.remove('bk-in'), 400);
  });
}
// 책 보기에서 보이는 왼쪽(-1)/오른쪽(+1) 이동이 읽는 순서로 앞(-1)/뒤(+1)인지
const bookDir = side => (S.layout.rtl ? -side : side);
function initBook() {
  const free = () => (S.tool === 'select' || S.tool === 'hand') && !S.selected && !$('#modal-root')?.children.length;
  addEventListener('keydown', e => {
    if (!isBook() || !S.pdf || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;     // PageUp/PageDown 은 main.js 가 stepPage 로 처리
    if (e.target.closest?.('input, textarea, select, [contenteditable]') || e.target.isContentEditable || !free()) return;
    e.preventDefault();
    stepPage(bookDir(e.key === 'ArrowRight' ? 1 : -1));
  });
  // 화면 가장자리 클릭
  let down = null;
  viewerEl.addEventListener('pointerdown', e => { down = e.pointerType === 'mouse' && e.button !== 0 ? null : { x: e.clientX, y: e.clientY, t: Date.now() }; });
  viewerEl.addEventListener('click', e => {
    if (!isBook() || !S.pdf || !down || !free()) return;
    const d = down; down = null;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || Date.now() - d.t > 600) return;
    if (e.target.closest('.obj, #objbar, .hd, .rotx, .lk, a, button, input, textarea, select') || !getSelection().isCollapsed) return;
    const r = viewerEl.getBoundingClientRect(), zone = Math.min(120, r.width * 0.15), x = e.clientX - r.left;
    if (x < zone) stepPage(bookDir(-1)); else if (x > r.width - zone) stepPage(bookDir(1));
  });
  // 한 손가락 가로 스와이프(확대 중에는 가장자리에 이미 닿은 채로 더 밀 때만)
  let sw = null;
  viewerEl.addEventListener('touchstart', e => { sw = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, sl: viewerEl.scrollLeft, tg: e.target } : null; }, { passive: true });
  viewerEl.addEventListener('touchmove', e => { if (e.touches.length > 1) sw = null; }, { passive: true });
  viewerEl.addEventListener('touchend', e => {
    const s = sw; sw = null;
    if (!s || !isBook() || !S.pdf || !free() || e.changedTouches.length !== 1) return;
    if (s.tg.closest?.('.obj, #objbar, .hd, .rotx, .lk')) return;
    const dx = e.changedTouches[0].clientX - s.x, dy = e.changedTouches[0].clientY - s.y;
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const max = viewerEl.scrollWidth - viewerEl.clientWidth, sl = viewerEl.scrollLeft;
    if (max > 2) {                                    // 확대되어 가로로 밀리는 상태
      if (Math.abs(sl - s.sl) > 1) return;            // 이번 동작에서 화면이 움직였으면 가장자리 도달일 뿐
      if (dx < 0 && sl < max - 2) return;             // 왼쪽으로 밀기 = 오른쪽 가장자리에 닿아 있어야 함
      if (dx > 0 && sl > 2) return;
    }
    stepPage(bookDir(dx < 0 ? 1 : -1));               // 왼쪽으로 밀면 보이는 오른쪽 쪽이 나옴
  });
}
let autoTimer = null;
export function toggleAutoScroll(on) {
  const want = on ?? !autoTimer;
  clearInterval(autoTimer); autoTimer = null;
  if (want) { autoTimer = setInterval(() => { viewerEl.scrollTop += 1; }, 24); toast('자동 스크롤을 시작했습니다. 멈추려면 다시 선택하거나 휠을 움직이세요'); }
  emit('autoscroll');
  return !!autoTimer;
}
export function scrollToPage(n, smooth = false) {
  n = Math.max(1, Math.min(S.n, n));
  if (!LY().cont) {
    const was = groupOf(S.curPage)[0], book = isBook();
    S.curPage = n; bookCols(); applyVisibility(); measureTops();
    let left = 0;
    if (book) {                                           // 책 보기는 읽기 시작하는 쪽 가장자리에서 시작(조금만 넘치면 가운데)
      const max = Math.max(0, viewerEl.scrollWidth - viewerEl.clientWidth);
      left = max <= 40 ? max / 2 : (S.layout.rtl ? max : 0);
    }
    viewerEl.scrollTo({ top: 0, left });
    const now = groupOf(n)[0];
    if (book && now !== was) bookAnim(now > was ? 1 : -1);
    kick(); emit('page-changed'); return;
  }
  viewerEl.scrollTo({ top: Math.max(0, tops[n - 1] - 8), behavior: smooth ? 'smooth' : 'instant' });
  S.curPage = n; emit('page-changed');
}

// 보이는 페이지만 그리고 멀리 있는 페이지는 메모리에서 비움
function kick() {
  if (!tops.length || !S.pdf) return;
  const top = viewerEl.scrollTop, vh = viewerEl.clientHeight;
  if (LY().cont && !building) {
    let cur = 0;
    for (let i = 0; i < tops.length; i++) {
      if (tops[i] <= top + vh * 0.35) cur = i; else break;
    }
    if (S.curPage !== cur + 1) { S.curPage = cur + 1; emit('page-changed'); }
  }
  const lo = top - vh * 1.2, hi = top + vh * 2.2;
  info.forEach((p, i) => {
    if (tops[i] < 0) { if (p.rendered) release(p); return; }
    const t = tops[i], b = t + p.h * scale();
    if (b > lo && t < hi) { if (!p.rendered && !p.rendering) renderPage(i); }
    else if (p.rendered && (b < top - vh * 4 || t > top + vh * 5)) release(p);
  });
}
function release(p) { p.rendered = false; p.canvas.width = 0; p.canvas.height = 0; p.textEl.replaceChildren(); p.linkEl.replaceChildren(); }

async function renderPage(i) {
  const p = info[i], g = p.gen, sc = scale();
  p.rendering = true;
  try {
    const page = await S.pdf.getPage(i + 1);
    if (g !== p.gen) return;
    const vp = page.getViewport({ scale: sc });
    let ratio = Math.min(devicePixelRatio || 1, 2);
    while (vp.width * vp.height * ratio * ratio > 14e6 && ratio > 0.5) ratio -= 0.25;
    const cv = p.canvas;
    // 보이는 캔버스를 먼저 비우면 깜빡이므로 따로 그린 뒤 한 번에 바꿔치기
    const tmp = document.createElement('canvas');
    tmp.width = Math.floor(vp.width * ratio); tmp.height = Math.floor(vp.height * ratio);
    const ctx = tmp.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, tmp.width, tmp.height);
    const task = page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: sc * ratio }) });
    p.task = task;
    await task.promise;
    if (g !== p.gen) { tmp.width = 0; return; }
    cv.width = tmp.width; cv.height = tmp.height;
    cv.getContext('2d').drawImage(tmp, 0, 0);
    tmp.width = 0;
    drawLinks(i, page, vp, g);
    p.textEl.style.setProperty('--total-scale-factor', sc);
    p.textEl.style.setProperty('--scale-factor', sc);
    p.textEl.replaceChildren();
    const tl = new pdfjsLib.TextLayer({ textContentSource: page.streamTextContent(), container: p.textEl, viewport: vp });
    await tl.render();
    if (g !== p.gen) return;
    p.rendered = true;
    drawHighlights(i);
    for (const o of S.overlays[i] || []) if (o.type === 'redact' && o.mosaic) { const el = objEl(o.id); if (el) mosaicPreview(el, o); }
    if (S.tool === 'edittext') buildEditLayer(i);
  } catch (e) {
    if (e?.name !== 'RenderingCancelledException') console.warn('렌더링 실패', e);
  } finally {
    if (g === p.gen) p.rendering = false;
  }
}

// ======================== 검색 강조 ========================
export function drawHighlights(i) {
  const p = info[i]; if (!p) return;
  p.hlEl.replaceChildren();
  const s = S.search; if (!s) return;
  const k = scale();
  s.results.forEach((r, idx) => {
    if (r.page !== i) return;
    for (const [x, y, w, hh] of r.rects || []) {
      p.hlEl.append(h('i', { class: idx === s.cur ? 'cur' : '', style: { left: x * k + 'px', top: y * k + 'px', width: w * k + 'px', height: hh * k + 'px' } }));
    }
  });
}
export function redrawAllHighlights() { info.forEach((_, i) => drawHighlights(i)); }
export function pagePtOffset(i) { return tops[i]; }
export function scrollToRect(i, rect) {
  if (!LY().cont && info[i]?.el.style.display === 'none') scrollToPage(i + 1);
  const k = scale();
  viewerEl.scrollTo({ top: Math.max(0, tops[i] + rect[1] * k - viewerEl.clientHeight * 0.3), behavior: 'smooth' });
}


// ======================== PDF 안 링크 ========================
// 쪽을 그린 뒤 그 쪽의 링크 주석을 읽어 투명 클릭 영역을 올린다(쪽당 getAnnotations 한 번, 문서 객체별 캐시).
// 선택·손 도구에서만 눌린다(css/links.css). 해석은 열려 있는 S.pdf 기준이다.
const linkCache = new WeakMap(), destCache = new WeakMap();
const LINK_OK = ['http:', 'https:', 'mailto:'];
function getLinks(pdf, pi) {
  let m = linkCache.get(pdf); if (!m) linkCache.set(pdf, m = new Map());
  if (!m.has(pi)) m.set(pi, pdf.getPage(pi + 1).then(pg => pg.getAnnotations()).then(l => l.filter(a => a.subtype === 'Link' && Array.isArray(a.rect))).catch(() => []));
  return m.get(pi);
}
// 이름·배열 목적지 -> 쪽 번호(0 시작), 못 풀면 -1
function destPageIndex(pdf, dest) {
  let m = destCache.get(pdf); if (!m) destCache.set(pdf, m = new Map());
  const key = typeof dest === 'string' ? 'n:' + dest : null;
  if (key && m.has(key)) return m.get(key);
  const pr = (async () => {
    try {
      const d = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
      const r = Array.isArray(d) ? d[0] : null;
      if (!r || typeof r !== 'object') return -1;
      const idx = await pdf.getPageIndex(r);
      return Number.isInteger(idx) && idx >= 0 && idx < pdf.numPages ? idx : -1;
    } catch { return -1; }
  })();
  if (key) m.set(key, pr);
  return pr;
}
// 바깥 주소 판정: {ok, url} 또는 {ok:false, why}
export function checkLinkUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return { ok: false, why: 'none' };
  let u; try { u = new URL(s); } catch { return { ok: false, why: 'rel' }; }       // 접속 방식이 없는 주소(다른 파일 경로 등)
  if (!LINK_OK.includes(u.protocol)) return { ok: false, why: 'scheme', scheme: u.protocol };
  return { ok: true, url: u.href };
}
function confirmOpenUrl(url) {
  if ($('#modal-root')?.children.length) return;
  modal({
    title: '링크 열기',
    body: [h('p', {}, '이 문서의 링크가 아래 주소를 열려고 합니다. 믿을 수 있는 주소인지 확인하세요.'), h('p', { class: 'linkurl', style: { wordBreak: 'break-all', fontFamily: 'monospace', background: '#f3f4f6', padding: '8px 10px', borderRadius: '8px', userSelect: 'text' } }, url)],
    actions: [{ label: '취소', kind: 'ghost' }, { label: '열기', kind: 'primary', run: () => { window.open(url, '_blank', 'noopener,noreferrer'); } }],
  });
}
export async function followLink(a, pdf = S.pdf) {
  if (pdf !== S.pdf) return;
  const raw = a.url || a.unsafeUrl;
  if (raw) {
    const c = checkLinkUrl(raw);
    if (c.ok) confirmOpenUrl(c.url);
    else if (c.why === 'scheme') toast(`보안을 위해 ${c.scheme.replace(':', '')} 주소는 열지 않습니다. http, https, mailto 주소만 열 수 있습니다`, 'err');
    else toast('이 링크는 지원하지 않습니다');
    return;
  }
  if (a.dest) {
    const idx = await destPageIndex(pdf, a.dest);
    if (pdf !== S.pdf) return;
    if (idx < 0) toast('이 링크는 지원하지 않습니다'); else scrollToPage(idx + 1);
    return;
  }
  toast('이 링크는 지원하지 않습니다');
}
function drawLinks(i, page, vp, g) {
  const p = info[i], pdf = S.pdf; if (!p || !pdf) return;
  getLinks(pdf, i).then(list => {
    if (g !== p.gen || pdf !== S.pdf || !p.rendered && !p.rendering) return;
    const frag = document.createDocumentFragment();
    for (const a of list) {
      const t = vp.transform, X = (x, y) => t[0] * x + t[2] * y + t[4], Y = (x, y) => t[1] * x + t[3] * y + t[5];   // pdf.js 6 에는 convertToViewportRectangle 이 없어 뷰포트 행렬(회전·CropBox 반영)로 직접 변환
      const x1 = X(a.rect[0], a.rect[1]), y1 = Y(a.rect[0], a.rect[1]), x2 = X(a.rect[2], a.rect[3]), y2 = Y(a.rect[2], a.rect[3]);
      const l = Math.min(x1, x2), tp = Math.min(y1, y2), w = Math.abs(x2 - x1), hh = Math.abs(y2 - y1);
      if (!(w >= 1 && hh >= 1)) continue;
      const raw = a.url || a.unsafeUrl;
      if (!raw && !a.dest) continue;                             // 동작이 없는 링크는 영역을 만들지 않는다
      const el = h('a', { class: 'lk', role: 'link', tabindex: linkTabIdx(), style: { left: l + 'px', top: tp + 'px', width: w + 'px', height: hh + 'px' } });
      if (raw) el.title = checkLinkUrl(raw).url || String(raw).trim();
      else { el.title = '이동'; destPageIndex(pdf, a.dest).then(n => { if (n >= 0) el.title = `${n + 1}쪽으로 이동`; }); }
      el.addEventListener('pointerdown', e => e.stopPropagation());   // 손 도구 끌기·쪽 넘김이 가로채지 않게
      el.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); followLink(a, pdf); });
      el.addEventListener('keydown', e => { if (e.key === 'Enter' && (S.tool === 'select' || S.tool === 'hand')) { e.preventDefault(); followLink(a, pdf); } });
      frag.append(el);
    }
    p.linkEl.replaceChildren(frag);
  }).catch(e => console.warn('링크 영역 만들기 실패', e));
}

// ======================== 도구 ========================
const linkTabIdx = () => (S.tool === 'select' || S.tool === 'hand') ? '0' : '-1';   // 편집 도구 중에는 링크가 Tab 순서에 끼지 않게
export function setTool(t) {
  if (lineFmt) lineFmt.cancel?.();
  if (t !== 'edittext') { S.sim = null; simPick = false; }
  if (t !== 'marquee') clearMarq();
  S.tool = t;
  viewerEl.className = 'tool-' + t;
  viewerEl.querySelectorAll('.linkLayer .lk').forEach(el => el.setAttribute('tabindex', linkTabIdx()));
  if (t !== 'select') deselect();
  info.forEach((_, i) => buildEditLayer(i));
  emit('tool');
}

function startPan(e) {
  const sx = e.clientX, sy = e.clientY, l = viewerEl.scrollLeft, t = viewerEl.scrollTop;
  viewerEl.setPointerCapture(e.pointerId);
  const mv = ev => { viewerEl.scrollLeft = l - (ev.clientX - sx); viewerEl.scrollTop = t - (ev.clientY - sy); };
  const up = () => { viewerEl.removeEventListener('pointermove', mv); viewerEl.removeEventListener('pointerup', up); };
  viewerEl.addEventListener('pointermove', mv); viewerEl.addEventListener('pointerup', up);
}

// 두 손가락 확대/축소
function initPinch() {
  let d0 = 0, z0 = 1, cx = 0, cy = 0, ratio = 1, on_ = false;
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  viewerEl.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      on_ = true; d0 = dist(e.touches); z0 = S.zoom; ratio = 1;
      const r = viewerEl.getBoundingClientRect();
      cx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left; cy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
      pagesEl.style.transformOrigin = `${viewerEl.scrollLeft + cx}px ${viewerEl.scrollTop + cy}px`;
    }
  }, { passive: true });
  viewerEl.addEventListener('touchmove', e => {
    if (!on_ || e.touches.length !== 2) return;
    e.preventDefault();
    ratio = Math.max(0.2 / z0, Math.min(5 / z0, dist(e.touches) / d0));
    pagesEl.style.transform = `scale(${ratio})`;
  }, { passive: false });
  const end = () => {
    if (!on_) return;
    on_ = false;
    pagesEl.style.transform = ''; pagesEl.style.transformOrigin = '';
    const px = viewerEl.scrollLeft + cx, py = viewerEl.scrollTop + cy;
    S.fit = null; S.zoom = z0 * ratio;
    layout();
    viewerEl.scrollLeft = px * ratio - cx; viewerEl.scrollTop = py * ratio - cy;
  };
  viewerEl.addEventListener('touchend', e => { if (e.touches.length < 2) end(); });
  viewerEl.addEventListener('touchcancel', end);
}

// ======================== 개체 관리 ========================
export function findObj(id) {
  for (const [pi, list] of Object.entries(S.overlays)) { const o = list.find(x => x.id === id); if (o) return { o, pi: +pi, list }; }
  return null;
}
const objEl = id => pagesEl.querySelector(`.obj[data-id="${id}"]`);

function renderOverlays() {
  if (!info.length) return;
  info.forEach((p, i) => {
    p.ovEl.replaceChildren();
    (S.overlays[i] || []).forEach(o => mountObj(i, o));
  });
  placeMarq();
  if (S.selected) { const el = objEl(S.selected.id); if (el) el.classList.add('sel'); else S.selected = null; }
  rotEl = null; syncRotHandle();
  updateBar();
}

function addObj(pi, o) {
  (S.overlays[pi] ||= []).push(o);
  return mountObj(pi, o);
}

function mountObj(pi, o) {
  let el;
  if (o.type === 'text') { el = h('div', { class: 'obj otext' + (o.bg ? ' note' : '') }); el.textContent = o.text; }
  else if (o.type === 'image') el = h('div', { class: 'obj oimg' }, h('img', { src: S.imgs[o.img], draggable: 'false', alt: '' }));
  else if (o.type === 'ink') el = h('div', { class: 'obj oink' });
  else el = h('div', { class: 'obj o' + o.type });
  el.dataset.id = o.id; el.dataset.page = pi;
  if (['image', 'whiteout', 'highlight', 'redact', 'field', 'shape'].includes(o.type))
    ['nw', 'ne', 'sw', 'se'].forEach(c => el.append(h('b', { class: 'hd ' + c, 'data-c': c })));
  if (o.type === 'image') el.append(h('b', { class: 'hd rot', title: '끌어서 회전 (Shift: 15° 단위)' }));
  info[pi].ovEl.append(el);
  styleObj(el, o);
  bindObj(el, o, pi);
  return el;
}

function styleObj(el, o) {
  const k = scale(), st = el.style;
  st.left = o.x * k + 'px'; st.top = o.y * k + 'px';
  if (o.type === 'text') {
    st.fontSize = o.size * k + 'px'; st.color = o.color; st.fontWeight = o.bold ? 700 : 400;
    st.fontFamily = cssFamily(o.font, o.bold); st.fontStyle = o.italic ? 'italic' : 'normal';
    st.textDecoration = [o.underline && 'underline', o.strike && 'line-through'].filter(Boolean).join(' ') || 'none';
    if (o.font && o.font !== 'noto' && !isLoaded(o.font, o.bold)) loadDisplay(o.font, o.bold).then(() => styleObj(el, o)).catch(() => {});
    st.padding = (o.bg ? 4 : 2) * k + 'px'; st.background = o.bg ? rgba(o.bg, o.bgA ?? 1) : 'transparent';
    if (o.bg) st.border = Math.max(1, 0.5 * k) + 'px solid ' + rgba('#e0c200', o.bgA ?? 1);
    st.minWidth = o.size * 0.6 * k + 'px';
    if (!el.isContentEditable) { o.w = el.offsetWidth / k; o.h = el.offsetHeight / k; }
    st.transform = o.rot ? `rotate(${o.rot}deg)` : '';
    if (S.selected?.id === o.id) syncRotHandle();
  } else {
    st.width = o.w * k + 'px'; st.height = o.h * k + 'px';
    if (o.type === 'whiteout' || o.type === 'highlight' || o.type === 'redact') st.background = (o.type === 'highlight' && o.ls) ? 'transparent' : o.color;
    if (o.type === 'redact') mosaicPreview(el, o);
    if (o.type === 'highlight' && o.ls === 'underline') st.boxShadow = `inset 0 -${Math.max(1, 1.4 * k)}px 0 ${o.color}`;
    if (o.type === 'highlight' && o.ls === 'strike') st.background = `linear-gradient(to bottom, transparent 47%, ${o.color} 47%, ${o.color} 53%, transparent 53%)`;
    if (o.type === 'field') { st.border = '1.5px dashed #5258e4'; st.background = 'rgba(82,88,228,.10)'; el.dataset.label = (FIELD_LABEL[o.kind] || '칸') + ' · ' + (o.name || '');
      let fv = el.querySelector(':scope > .fval'); if (!fv) { fv = h('span', { class: 'fval' }); el.prepend(fv); }
      fv.textContent = o.kind === 'text' ? (o.value || '') : ''; el.classList.toggle('hasval', !!fv.textContent); fv.style.fontSize = Math.max(8, Math.min(16, o.h * k * 0.5)) + 'px'; }
    if (o.type === 'shape') {
      const sw = o.sw || 2, w = Math.max(1, o.w), hh = Math.max(1, o.h);
      let inner = '';
      const stroke = `fill="none" stroke="${o.color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"`;
      if (o.shape === 'rect') inner = `<rect x="${sw / 2}" y="${sw / 2}" width="${Math.max(0, w - sw)}" height="${Math.max(0, hh - sw)}" ${stroke}/>`;
      else if (o.shape === 'ellipse') inner = `<ellipse cx="${w / 2}" cy="${hh / 2}" rx="${Math.max(0, w / 2 - sw / 2)}" ry="${Math.max(0, hh / 2 - sw / 2)}" ${stroke}/>`;
      else {
        const [x1, y1, x2, y2] = [o.fx ? w : 0, o.fy ? hh : 0, o.fx ? 0 : w, o.fy ? 0 : hh];
        inner = `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${stroke}/>`;
        if (o.shape === 'arrow') { const a = Math.atan2(y2 - y1, x2 - x1), L = Math.max(8, sw * 4); inner += `<path d="M${x2 - L * Math.cos(a - 0.45)} ${y2 - L * Math.sin(a - 0.45)} L${x2} ${y2} L${x2 - L * Math.cos(a + 0.45)} ${y2 - L * Math.sin(a + 0.45)}" ${stroke}/>`; }
      }
      el.innerHTML = `<svg viewBox="0 0 ${w} ${hh}" preserveAspectRatio="none" width="100%" height="100%" style="overflow:visible">${inner}</svg>`;
    }
    if (o.type === 'image') { el.firstChild.style.opacity = o.opacity ?? 1; st.transform = o.rot ? `rotate(${o.rot}deg)` : ''; }
    if (o.type === 'ink') {
      const d = o.pts.map(([x, y], i) => (i ? 'L' : 'M') + (x - o.x).toFixed(2) + ' ' + (y - o.y).toFixed(2)).join(' ') + (o.pts.length === 1 ? ' l0.01 0' : '');
      el.innerHTML = `<svg viewBox="0 0 ${o.w} ${o.h}" preserveAspectRatio="none" width="100%" height="100%"><path d="${d}" fill="none" stroke="${o.color}" stroke-width="${o.sw}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    }
  }
}

function bindObj(el, o, pi) {
  el.addEventListener('pointerdown', e => {
    if (el.isContentEditable) return;
    if (e.target.classList.contains('rot')) { startRotate(e, el, o); return; }
    if (e.target.classList.contains('hd')) { startResize(e, el, o, e.target.dataset.c); return; }
    if (S.tool === 'edittext' && o.type === 'text') {            // 본문 수정 중 이미 고친(또는 넣은) 글자를 다시 눌러 고친다
      if (lineFmt) return;
      e.preventDefault(); e.stopPropagation();
      select(o.id, pi);
      setTimeout(() => editText(el, o), 0);
      return;
    }
    if (S.tool !== 'select' && !(S.tool === 'field' && o.type === 'field')) return;
    e.stopPropagation();
    const wasSel = S.selected?.id === o.id;
    select(o.id, pi);
    startDrag(e, el, o, wasSel);
  });
  if (o.type === 'text') el.addEventListener('dblclick', () => editText(el, o));
  if (o.type === 'field') el.addEventListener('dblclick', e => { if (!e.target.classList.contains('hd') && !e.target.classList.contains('finp')) editField(el, o); });
}

// 양식 칸 글자 편집: 텍스트 칸은 기본 입력값, 나머지는 칸 이름(서명란은 칸에 인쇄되는 글자)
function editField(el, o) {
  if (el.querySelector(':scope > .finp')) return;
  const key = o.kind === 'text' ? 'value' : 'name';
  const inp = h('input', { class: 'finp', value: o[key] || '', placeholder: key === 'value' ? '칸에 미리 적을 글자 (비워도 됨)' : '칸 이름' });
  let closed = false;
  const done = save => {
    if (fieldDone === commit) fieldDone = null;
    if (closed || !inp.isConnected) return;
    closed = true;                         // remove() 가 blur 를 내어 다시 들어오는 것을 막는다
    const v = inp.value; inp.remove();
    if (save && v !== (o[key] || '')) { D.snap(); o[key] = v; S.dirty = true; }
    styleObj(el, o); updateBar();
  };
  inp.addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Enter') done(true); else if (ev.key === 'Escape') done(false); });
  inp.addEventListener('pointerdown', ev => ev.stopPropagation());
  inp.addEventListener('dblclick', ev => ev.stopPropagation());
  inp.addEventListener('blur', () => done(true));
  const commit = () => done(true);
  fieldDone = commit;
  el.append(inp); select(o.id, +el.dataset.page); inp.focus(); inp.select();
}

function startDrag(e, el, o, wasSel) {
  const k = scale(), sx = e.clientX, sy = e.clientY, ox = o.x, oy = o.y;
  const pts0 = o.pts ? o.pts.map(p => [...p]) : null;
  let moved = false;
  el.setPointerCapture(e.pointerId);
  const pg = info[+el.dataset.page];
  const mv = ev => {
    const dx = (ev.clientX - sx) / k, dy = (ev.clientY - sy) / k;
    if (!moved && Math.hypot(dx, dy) * k < 4) return;
    if (!moved) { moved = true; D.snap(); }
    o.x = Math.max(-o.w * 0.8, Math.min(pg.w - o.w * 0.2, ox + dx)); o.y = Math.max(-o.h * 0.8, Math.min(pg.h - o.h * 0.2, oy + dy));
    if (pts0) o.pts = pts0.map(([x, y]) => [x + (o.x - ox), y + (o.y - oy)]);
    styleObj(el, o);
  };
  const up = () => {
    el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up);
    if (!moved && wasSel && o.type === 'text') editText(el, o);
    else if (!moved && wasSel && o.type === 'field') editField(el, o);
  };
  el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up);
}

// 글자 상자는 안에 손잡이를 넣을 수 없어서(편집 중 글자와 섞임) 바깥에 따로 둔다
let rotEl = null;
function syncRotHandle() {
  pagesEl.querySelectorAll('.rotx').forEach(e => e.remove());
  rotEl = null;
  const f = S.selected && findObj(S.selected.id);
  if (!f || f.o.type !== 'text') return;
  const el = objEl(f.o.id), o = f.o;
  if (!el || el.isContentEditable || !info[f.pi]) return;
  const w = el.offsetWidth, hh = el.offsetHeight, th = (o.rot || 0) * Math.PI / 180;
  const cx = el.offsetLeft + w / 2, cy = el.offsetTop + hh / 2, d = hh / 2 + 28;
  rotEl = h('b', { class: 'rotx', title: '끌어서 회전 (Shift: 15° 단위)' });
  rotEl.style.left = (cx + d * Math.sin(th) - 8) + 'px'; rotEl.style.top = (cy - d * Math.cos(th) - 8) + 'px';
  rotEl.addEventListener('pointerdown', e => startRotate(e, el, o));
  info[f.pi].ovEl.append(rotEl);
}

// 마우스(손가락)로 각도 조절: 개체 중심 기준으로 포인터 방향을 따라 회전
function startRotate(e, el, o) {
  e.stopPropagation(); e.preventDefault();
  const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  let began = false;
  el.setPointerCapture(e.pointerId);
  document.body.classList.add('rotating');
  const mv = ev => {
    if (!began) { began = true; D.snap(); }
    let a =Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180 / Math.PI + 90;
    if (ev.shiftKey) a = Math.round(a / 15) * 15;
    a = ((a + 180) % 360 + 360) % 360 - 180;
    if (Math.abs(a) < 1.5) a = 0;               // 0° 바로 근처만 살짝 달라붙게
    o.rot = Math.round(a * 10) / 10;
    styleObj(el, o);
    if (!o._rb && o.rot) { o._rb = 1; updateBar(); }    // 처음 돌릴 때 「똑바로」 버튼 표시
  };
  const up = () => { document.body.classList.remove('rotating'); el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); if (began) updateBar(); };
  el.addEventListener('pointercancel', up);
  el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up);
}

function startResize(e, el, o, c) {
  e.stopPropagation(); e.preventDefault();
  const k = scale(), sx = e.clientX, sy = e.clientY, { x, y, w, hh = o.h } = { x: o.x, y: o.y, w: o.w, hh: o.h };
  const ratio = o.h / o.w, keep = o.type === 'image';
  const th = (o.rot || 0) * Math.PI / 180, cs = Math.cos(th), sn = Math.sin(th);
  let began = false;
  el.setPointerCapture(e.pointerId);
  const mv = ev => {
    if (!began) { began = true; D.snap(); }
    const sdx = (ev.clientX - sx) / k, sdy = (ev.clientY - sy) / k;
    const dx = sdx * cs + sdy * sn, dy = -sdx * sn + sdy * cs;      // 회전된 개체의 자기 축 기준 이동량
    let nw = c.includes('e') ? w + dx : w - dx;
    nw = Math.max(10, nw);
    let nh = keep ? nw * ratio : Math.max(10, c.includes('s') ? hh + dy : hh - dy);
    const lx = (c.includes('e') ? 1 : -1) * (nw - w) / 2, ly = (c.includes('s') ? 1 : -1) * (nh - hh) / 2;   // 반대쪽 모서리 고정
    const ncx = x + w / 2 + lx * cs - ly * sn, ncy = y + hh / 2 + lx * sn + ly * cs;
    o.w = nw; o.h = nh; o.x = ncx - nw / 2; o.y = ncy - nh / 2;
    styleObj(el, o);
  };
  const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); };
  el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up);
}

export function select(id, pi) {
  $$('.obj.sel', pagesEl).forEach(e => e.classList.remove('sel'));
  S.selected = { id, page: pi };
  objEl(id)?.classList.add('sel');
  syncRotHandle();
  emit('selection');
}
export function deselect() {
  if (!S.selected) return;
  $$('.obj.sel', pagesEl).forEach(e => e.classList.remove('sel'));
  S.selected = null;
  syncRotHandle();
  emit('selection');
}
export function removeSelected() {
  const f = S.selected && findObj(S.selected.id);
  if (!f) return;
  D.snap();
  f.list.splice(f.list.indexOf(f.o), 1);
  objEl(f.o.id)?.remove();
  S.selected = null;
  syncRotHandle();
  emit('selection');
}

function editText(el, o) {
  if (el.isContentEditable) return;     // 이미 편집 중 (두 번 누르면 done 이 겹쳐 이력이 두 번 쌓인다)
  select(o.id, +el.dataset.page);
  el.contentEditable = 'true';
  el.classList.add('editing');
  syncRotHandle();
  el.focus();
  const r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  const paste = ev => { ev.preventDefault(); document.execCommand('insertText', false, ev.clipboardData.getData('text/plain')); };
  const done = () => {
    if (textDone === done) textDone = null;
    el.removeEventListener('blur', done); el.removeEventListener('paste', paste); el.removeEventListener('keydown', esc);
    el.contentEditable = 'false'; el.classList.remove('editing');
    const text = el.innerText.replace(/\n+$/, '');
    const f = findObj(o.id);
    if (f?.o !== o) return;               // 편집 중에 실행 취소 등으로 개체가 바뀐 경우
    // 이미 있던 글자는 바뀌었을 때만, 바꾸기 전 상태를 이력에 남긴다 (새 글자는 만들 때 이미 남겼다)
    if (!o._fresh && (!text.trim() || text !== o.text.replace(/\n+$/, ''))) D.snap();
    o.text = text;
    if (!o.text.trim()) {
      f.list.splice(f.list.indexOf(o), 1);
      el.remove();
      if (o._fresh) S.hist.pop();
      S.selected = null; emit('selection'); emit('history');
      return;
    }
    delete o._fresh;
    el.textContent = o.text;
    styleObj(el, o);
    syncRotHandle();
  };
  const esc = ev => { if (ev.key !== 'Escape') return; if (!o._fresh) el.textContent = o.text; el.blur(); };
  el.addEventListener('paste', paste);
  el.addEventListener('blur', done);
  el.addEventListener('keydown', esc);
  textDone = done;
}

// ---------- 페이지에서 직접 만들기 ----------
function bindPage(p, i) {
  const ov = p.ovEl;
  ov.addEventListener('pointerdown', e => {
    if (e.target !== ov || e.button > 0) return;
    const k = scale(), r = ov.getBoundingClientRect();
    const pt = [(e.clientX - r.left) / k, (e.clientY - r.top) / k];
    if (S.tool === 'text' || S.tool === 'note') {
      e.preventDefault();
      D.snap();
      const note = S.tool === 'note';
      const o = { id: uid(), type: 'text', x: Math.max(0, pt[0] - 4), y: Math.max(0, pt[1] - S.style.size * 0.7), size: S.style.size, color: S.style.color, bold: S.style.bold, font: S.style.font, text: '', bg: note ? S.style.note : null, bgA: note ? (S.style.noteA ?? 1) : undefined, w: 20, h: 20, _fresh: true };
      const el = addObj(i, o);
      setTool('select');
      setTimeout(() => editText(el, o), 0);
    } else if (S.tool === 'pen') drawInk(e, i, ov);
    else if (S.tool === 'marquee') drawMarq(e, i, ov);
    else if (['whiteout', 'redact', 'field', 'shape'].includes(S.tool)) drawRect(e, i, ov);
  });
}

function drawInk(e, i, ov) {
  e.preventDefault();
  const k = scale(), r = ov.getBoundingClientRect();
  const pts = [[(e.clientX - r.left) / k, (e.clientY - r.top) / k]];
  const sv = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  sv.setAttribute('class', 'draw'); sv.setAttribute('width', ov.clientWidth); sv.setAttribute('height', ov.clientHeight);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill', 'none'); path.setAttribute('stroke', S.style.ink); path.setAttribute('stroke-width', S.style.inkW * k);
  path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round');
  sv.append(path); ov.append(sv);
  ov.setPointerCapture(e.pointerId);
  const upd = () => path.setAttribute('d', pts.map(([x, y], j) => (j ? 'L' : 'M') + x * k + ' ' + y * k).join(' ') + (pts.length === 1 ? 'l0.1 0' : ''));
  upd();
  const mv = ev => { const a = (ev.getCoalescedEvents?.() || [ev]); for (const q of a) pts.push([(q.clientX - r.left) / k, (q.clientY - r.top) / k]); upd(); };
  const up = () => {
    ov.removeEventListener('pointermove', mv); ov.removeEventListener('pointerup', up); ov.removeEventListener('pointercancel', up);
    sv.remove();
    const pad = S.style.inkW;
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const x = Math.min(...xs) - pad, y = Math.min(...ys) - pad;
    D.snap();
    const o = { id: uid(), type: 'ink', x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y, pts, color: S.style.ink, sw: S.style.inkW };
    addObj(i, o);
  };
  ov.addEventListener('pointermove', mv); ov.addEventListener('pointerup', up); ov.addEventListener('pointercancel', up);
}

function drawRect(e, i, ov) {
  e.preventDefault();
  const k = scale(), r = ov.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
  const tool0 = S.tool;
  const box = h('div', { class: 'obj owhiteout draft', style: { left: sx + 'px', top: sy + 'px', background: tool0 === 'redact' ? (S.style.rmode === 'mosaic' ? 'repeating-conic-gradient(#8888 0 25%, #ccc8 0 50%) 0 0/8px 8px' : '#000000aa') : tool0 === 'whiteout' ? S.style.wo : 'transparent', pointerEvents: 'none' } });
  ov.append(box);
  ov.setPointerCapture(e.pointerId);
  const mv = ev => {
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    Object.assign(box.style, { left: Math.min(sx, x) + 'px', top: Math.min(sy, y) + 'px', width: Math.abs(x - sx) + 'px', height: Math.abs(y - sy) + 'px' });
  };
  const up = ev => {
    ov.removeEventListener('pointermove', mv); ov.removeEventListener('pointerup', up);
    box.remove();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    const w = Math.abs(x - sx) / k, hh = Math.abs(y - sy) / k;
    const isLine = tool0 === 'shape' && (S.style.shape === 'line' || S.style.shape === 'arrow');
    if (isLine ? (w < 4 && hh < 4) : (w < 4 || hh < 4)) return;
    D.snap();
    const base = { id: uid(), x: Math.min(sx, x) / k, y: Math.min(sy, y) / k, w: Math.max(w, isLine ? 1 : w), h: Math.max(hh, isLine ? 1 : hh) };
    let o;
    if (tool0 === 'redact') o = { ...base, type: 'redact', color: '#000000', ...(S.style.rmode === 'mosaic' ? { mosaic: S.style.rlevel || 2 } : {}) };
    else if (tool0 === 'field') {
      const kind = S.style.fieldKind || 'text';
      const n = Object.values(S.overlays).flat().filter(q => q.type === 'field' && q.kind === kind).length + 1;
      o = { ...base, type: 'field', kind, name: kind === 'radio' ? '선택그룹' : (FIELD_LABEL[kind] + n), options: '', multiline: false };
    } else if (tool0 === 'shape') o = { ...base, type: 'shape', shape: S.style.shape || 'rect', color: S.style.ink, sw: S.style.inkW, fx: x < sx, fy: y < sy };
    else o = { ...base, type: 'whiteout', color: S.style.wo };
    addObj(i, o);
    select(o.id, i);
    if (tool0 === 'whiteout' || tool0 === 'shape') setTool('select');
  };
  ov.addEventListener('pointermove', mv); ov.addEventListener('pointerup', up);
}

// ---------- 본문 수정: 원래 PDF의 글자를 그 자리에서 고치기 ----------
async function buildEditLayer(i) {
  const p = info[i]; if (!p) return;
  p.editEl.replaceChildren();
  if (S.tool !== 'edittext' || !p.rendered) return;
  const g = p.gen;
  try {
    const page = await S.pdf.getPage(i + 1);
    const lines = p.lines || (p.lines = await editableLines(page, pdfjsLib));
    if (g !== p.gen || S.tool !== 'edittext') return;
    const k = scale();
    const done = (S.overlays[i] || []).filter(o => o.type === 'whiteout' && o.edit).map(o => o.src);
    p.editEl.replaceChildren();
    for (const ln of lines) {
      const key = Math.round(ln.x) + ',' + Math.round(ln.by);
      if (done.includes(key)) continue;
      const el = h('div', { class: 'eline', title: '눌러서 수정' });
      Object.assign(el.style, { left: (ln.x - 1) * k + 'px', top: ln.top * k + 'px', width: (ln.w + 2) * k + 'px', height: ln.h * k + 'px' });
      if (S.sim?.keys.has(i + ':' + key)) { el.classList.add('match'); if (S.sim.hits[S.sim.idx] && S.sim.hits[S.sim.idx].i === i && S.sim.hits[S.sim.idx].key === key) el.classList.add('cur'); }
      el.addEventListener('pointerdown', e => { e.stopPropagation(); if (el.classList.contains('editing')) return; e.preventDefault(); if (simPick) { simPick = false; pickRef(i, ln); return; } startLineEdit(i, ln, key, el, e); });
      p.editEl.append(el);
    }
  } catch (e) { console.warn('편집 영역 만들기 실패', e); }
}
// ---------- 본문 수정 중 서식 막대 ----------
let lineFmt = null, lineEl = null, simPick = false;
function applyLineStyle(el, f, k) {
  Object.assign(el.style, { fontFamily: cssFamily(f.font, f.bold), fontSize: f.size * k + 'px', color: f.color, fontWeight: f.bold ? 700 : 400, fontStyle: f.italic ? 'italic' : 'normal', textDecoration: [f.underline && 'underline', f.strike && 'line-through'].filter(Boolean).join(' ') || 'none' });
}
const fontKey = f => ((f?.family || f?.raw || '') + (f?.bold ? '|b' : '') + (f?.italic ? '|i' : '')).toLowerCase();
function lineSample(i, ln) {
  const p = info[i], cvk = p.canvas.width / p.w;
  return p.canvas.width ? sampleRegion(p.canvas, (ln.x - 1) * cvk, ln.top * cvk, (ln.w + 2) * cvk, ln.h * cvk) : { bg: '#ffffff', ink: '#000000' };
}
function startLineEdit(i, ln, key, el, ev0) {
  if (lineFmt) return;
  const p = info[i], k = scale();
  const sm = lineSample(i, ln);
  const fid0 = ln.font?.serif ? 'myeongjo' : 'noto';
  const fmt = lineFmt = { type: 'text', font: fid0 === 'noto' ? undefined : fid0, size: Math.round(ln.size * 10) / 10, color: sm.ink, bold: !!ln.bold, italic: !!ln.italic, underline: false, strike: false, changed: false, ln, ref: { fk: fontKey(ln.font), fname: ln.font?.family || ln.font?.raw || '글꼴 정보 없음', size: ln.size, color: sm.ink } };
  lineEl = el;
  el.classList.add('editing');
  el.contentEditable = 'plaintext-only';
  if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true';
  el.textContent = ln.text;
  Object.assign(el.style, { lineHeight: ln.h * k + 'px', background: sm.bg, minWidth: (ln.w + 2) * k + 'px', width: 'auto' });
  applyLineStyle(el, fmt, k);
  el.focus();
  // 누른 자리에 커서(깜빡이는 세로선)를 놓는다. 전체 선택은 Ctrl+A
  const sel = getSelection(); sel.removeAllRanges();
  const r = document.createRange();
  let placed = false;
  if (ev0) {
    const cp = document.caretPositionFromPoint?.(ev0.clientX, ev0.clientY);
    if (cp && el.contains(cp.offsetNode)) { r.setStart(cp.offsetNode, cp.offset); placed = true; }
    else { const cr = document.caretRangeFromPoint?.(ev0.clientX, ev0.clientY); if (cr && el.contains(cr.startContainer)) { r.setStart(cr.startContainer, cr.startOffset); placed = true; } }
  }
  if (!placed) { r.selectNodeContents(el); r.collapse(false); }
  r.collapse(true);
  sel.addRange(r);
  let cancelled = false, confirmed = false, done = false;
  const finish = () => {
    if (done) return; done = true;
    lineSaving = apply().catch(e => { console.error(e); toast('고친 글자를 넣지 못했습니다', 'err'); });
  };
  const apply = async () => {
    document.removeEventListener('pointerdown', outside, true);
    const f = fmt;
    lineFmt = null; lineEl = null; updateBar();
    const txt = el.innerText.replace(/\s*[\r\n]+\s*/g, ' ').trim();
    if (cancelled || (txt === ln.text.trim() && !confirmed && !f.changed)) { buildEditLayer(i); return; }
    const fid = f.font || 'noto';
    try { await loadDisplay(fid, f.bold); await measure(fid, f.bold); } catch { /* 기본 기준선 */ }
    D.snap();
    addObj(i, { id: uid(), type: 'whiteout', edit: true, src: key, x: ln.x - 1, y: ln.top, w: ln.w + 2, h: ln.h, by: ln.by, size: ln.size, color: sm.bg });
    let made = null;
    if (txt) { made = { id: uid(), type: 'text', x: ln.x - 2, y: ln.by - 2 - baseOf(fid, f.bold && hasBold(fid)) * f.size, size: f.size, color: f.color, bold: f.bold, italic: f.italic, underline: f.underline || undefined, strike: f.strike || undefined, font: f.font, text: txt, bg: null, w: 20, h: 20 }; addObj(i, made); }
    buildEditLayer(i);
    if (made) select(made.id, i);
    toast(txt ? '글자를 고쳤습니다. 저장하면 PDF에 반영됩니다' : '글자를 지웠습니다', 'ok');
  };
  // 서식 막대나 이 줄 밖을 누르면 확정한다(막대의 글꼴 목록 등을 눌러도 편집이 끝나지 않게 blur 대신 이 방식)
  const outside = ev => {
    if (el.contains(ev.target) || barEl.contains(ev.target)) return;
    if (ev.target.closest?.('.eline')) { ev.stopPropagation(); ev.preventDefault(); }   // 다른 줄을 누르면 일단 이 줄만 확정
    finish();
  };
  setTimeout(() => { if (!done) document.addEventListener('pointerdown', outside, true); }, 0);
  fmt.confirm = () => { confirmed = true; finish(); };
  fmt.commit = () => finish();     // 바뀐 것이 있을 때만 반영
  fmt.cancel = () => { cancelled = true; finish(); };
  el.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); confirmed = true; finish(); }
    else if (ev.key === 'Escape') { cancelled = true; finish(); }
    ev.stopPropagation();
  });
  updateBar();
}

// ---------- 같은 글꼴·색·크기 찾기 ----------
function colorDist(a, b) {
  const q = c => [1, 3, 5].map(j => parseInt((c || '#000000').slice(j, j + 2), 16) || 0);
  const [x, y] = [q(a), q(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}
function pickRef(i, ln) { const sm = lineSample(i, ln); similarDialog({ fk: fontKey(ln.font), fname: ln.font?.family || ln.font?.raw || '글꼴 정보 없음', size: ln.size, color: sm.ink }); }
function similarDialog(ref) {
  const ck = (label, on_) => h('label', { class: 'ck' }, h('input', { type: 'checkbox', checked: on_ }), ' ' + label);
  const cf = ck('같은 글꼴', true), cs = ck('같은 크기', false), cc = ck('같은 색', true);
  const m = modal({
    title: '같은 서식 찾기',
    body: [h('p', { class: 'muted' }, '고른 글자와 같은 서식을 가진 글자를 문서 전체에서 찾아 표시합니다.'),
      h('div', { class: 'row-opts' }, h('span', {}, '기준: ', h('b', {}, ref.fname), ` · ${Math.round(ref.size * 10) / 10}pt · `), h('span', { class: 'sw', style: { display: 'inline-block', width: '18px', height: '18px', borderRadius: '50%', verticalAlign: 'middle', background: ref.color, boxShadow: '0 0 0 1px #8888' } })),
      h('div', { class: 'row-opts' }, cf, cs, cc)],
    actions: [{ label: '닫기' }, { label: '찾기', kind: 'primary', run: async () => {
      const crit = { font: cf.firstChild.checked, size: cs.firstChild.checked, color: cc.firstChild.checked };
      if (!crit.font && !crit.size && !crit.color) { toast('찾을 조건을 하나 이상 고르세요', 'err'); return false; }
      m.close(); await runSimilar(ref, crit); return false;
    } }],
  });
}
async function runSimilar(ref, crit) {
  const bz = busy('같은 서식을 찾는 중…', { stoppable: true });
  const hits = [];
  try {
    for (let i = 0; i < info.length; i++) {
      if (bz.stopped || bz.cancelled) break;
      bz.set?.(`같은 서식을 찾는 중… ${i + 1}/${info.length}장`);
      const p = info[i], page = await S.pdf.getPage(i + 1);
      const lines = p.lines || (p.lines = await editableLines(page, pdfjsLib));
      const done = (S.overlays[i] || []).filter(o => o.type === 'whiteout' && o.edit).map(o => o.src);
      let cv = null, ck = 1;
      if (crit.color) {
        if (p.rendered && p.canvas.width) { cv = p.canvas; ck = p.canvas.width / p.w; }
        else { const vp = page.getViewport({ scale: 1.5 }); cv = h('canvas'); cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height); await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise; ck = 1.5; }
      }
      for (const ln of lines) {
        const key = Math.round(ln.x) + ',' + Math.round(ln.by);
        if (done.includes(key) || !ln.text.trim()) continue;
        if (crit.font && fontKey(ln.font) !== ref.fk) continue;
        if (crit.size && Math.abs(ln.size - ref.size) > 0.6) continue;
        if (crit.color) { const ink = sampleRegion(cv, (ln.x - 1) * ck, ln.top * ck, (ln.w + 2) * ck, ln.h * ck).ink; if (colorDist(ink, ref.color) > 70) continue; }
        hits.push({ i, key, top: ln.top });
      }
    }
  } catch (e) { console.warn('같은 서식 찾기 실패', e); toast('찾는 중 오류가 났습니다', 'err'); }
  finally { bz.close(); }
  if (bz.cancelled) { toast('같은 서식 찾기를 취소했습니다'); return; }
  if (!hits.length) { S.sim = null; toast('같은 서식의 글자를 찾지 못했습니다'); info.forEach((_, i) => buildEditLayer(i)); updateBar(); return; }
  S.sim = { hits, idx: 0, keys: new Set(hits.map(x => x.i + ':' + x.key)) };
  info.forEach((_, i) => buildEditLayer(i));
  simGo(0);
  toast(`같은 서식 ${hits.length}곳을 찾았습니다`, 'ok');
}
function simGo(d) {
  const s = S.sim; if (!s) return;
  s.idx = (s.idx + d + s.hits.length) % s.hits.length;
  const t = s.hits[s.idx];
  if (!LY().cont && info[t.i]?.el.style.display === 'none') scrollToPage(t.i + 1);     // 한 쪽·책 보기: 그 쪽으로 먼저 넘긴다
  viewerEl.scrollTop = Math.max(0, tops[t.i] + t.top * scale() - viewerEl.clientHeight / 3);
  info.forEach((_, i) => buildEditLayer(i));
  updateBar();
}
function simBar() {
  const out = [h('button', { class: 'btn small', title: '글자 하나를 눌러 기준으로 삼아, 같은 글꼴·색·크기를 모두 찾습니다', onclick: () => { simPick = true; toast('기준이 될 글자를 눌러 주세요'); } }, '같은 서식 찾기')];
  if (S.sim) out.push(h('span', { class: 'hint' }, `${S.sim.idx + 1} / ${S.sim.hits.length}`), h('button', { class: 'btn small', onclick: () => simGo(-1) }, '이전'), h('button', { class: 'btn small', onclick: () => simGo(1) }, '다음'), h('button', { class: 'btn small', onclick: () => { S.sim = null; info.forEach((_, i) => buildEditLayer(i)); updateBar(); } }, '표시 끄기'));
  return out;
}

// ---------- 형광펜: 글자를 드래그해서 선택 ----------
function initHighlightSelection() {
  let timer;
  document.addEventListener('selectionchange', () => {
    if (!HLT.has(S.tool)) return;
    clearTimeout(timer);
    timer = setTimeout(() => { if (!pointerDown) applyHighlight(); }, 450);
  });
  addEventListener('pointerup', () => { if (HLT.has(S.tool)) setTimeout(applyHighlight, 60); });
}
function applyHighlight() {
  const sel = getSelection();
  if (!HLT.has(S.tool) || !sel.rangeCount || sel.isCollapsed) return;
  const rects = [...sel.getRangeAt(0).getClientRects()].filter(r => r.width > 2 && r.height > 2);
  if (!rects.length) return;
  const k = scale();
  const made = [];
  info.forEach((p, i) => {
    const pr = p.el.getBoundingClientRect();
    rects.filter(r => r.bottom > pr.top && r.top < pr.bottom && r.right > pr.left && r.left < pr.right).forEach(r => {
      made.push([i, { id: uid(), type: 'highlight', x: (r.left - pr.left) / k, y: (r.top - pr.top) / k, w: r.width / k, h: r.height / k, color: S.tool === 'highlight' ? S.style.hl : (S.style.ul || '#e1251b'), ls: S.tool === 'highlight' ? undefined : S.tool }]);
    });
  });
  // 같은 줄은 중복 제거
  const uniq = made.filter(([i, a], idx) => !made.some(([j, b], jdx) => jdx < idx && i === j && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.w - b.w) < 1));
  if (!uniq.length) return;
  D.snap();
  uniq.forEach(([i, o]) => addObj(i, o));
  sel.removeAllRanges();
  toast(S.tool === 'highlight' ? '형광펜을 칠했습니다' : S.tool === 'underline' ? '밑줄을 그었습니다' : '취소선을 그었습니다');
}

// ---------- 서명 · 이미지 삽입 ----------
export function currentCenter() {
  const i = Math.max(0, Math.min(info.length - 1, S.curPage - 1));
  const p = info[i], k = scale();
  const vy = viewerEl.scrollTop + viewerEl.clientHeight / 2 - tops[i];
  return { i, p, x: p.w / 2, y: Math.max(0, Math.min(p.h, vy / k)) };
}
export function addImage(dataUrl, nw, nh, opts = {}) {
  const c = currentCenter();
  const w = Math.min(opts.width || 180, c.p.w * 0.6), hh = w * nh / nw;
  const imgId = 'img' + (S.uid++);
  S.imgs[imgId] = dataUrl;
  const o = { id: uid(), type: 'image', img: imgId, x: Math.max(0, c.x - w / 2), y: Math.max(0, Math.min(c.p.h - hh, c.y - hh / 2)), w, h: hh, opacity: 1 };
  D.snap();
  addObj(c.i, o);
  setTool('select');
  select(o.id, c.i);
  S.dirty = true;
}


// ======================== 상자 선택 · 복사 · 잘라내기 · 붙여넣기 (그림판처럼) ========================
let clip = null;          // { kind: 'obj', o, img } | { kind: 'img', dataUrl, nw, nh, w }
const staleClip = () => { if (clip) clip.stale = true; };
addEventListener('blur', staleClip);          // 다른 프로그램에서 복사했을 수 있으니, 창을 떠났다 오면 시스템 클립보드를 우선한다
addEventListener('copy', staleClip); addEventListener('cut', staleClip);     // 글자를 복사·잘라낸 경우도 마찬가지
const loadImg = src => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = src; });
function placeMarq() {
  const m = S.marq, p = m && info[m.page]; if (!p) return;
  let box = p.ovEl.querySelector(':scope > .marq');
  if (!box) p.ovEl.append(box = h('div', { class: 'marq' }));
  const k = scale();
  Object.assign(box.style, { left: m.x * k + 'px', top: m.y * k + 'px', width: m.w * k + 'px', height: m.h * k + 'px' });
}
function clearMarq() { if (S.marq) { S.marq = null; document.querySelectorAll('.marq').forEach(e => e.remove()); } }
function drawMarq(e, i, ov) {
  e.preventDefault();
  clearMarq();
  const k = scale(), r = ov.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
  const box = h('div', { class: 'marq draft', style: { left: sx + 'px', top: sy + 'px' } });
  ov.append(box);
  ov.setPointerCapture(e.pointerId);
  const mv = ev => { const x = ev.clientX - r.left, y = ev.clientY - r.top; Object.assign(box.style, { left: Math.min(sx, x) + 'px', top: Math.min(sy, y) + 'px', width: Math.abs(x - sx) + 'px', height: Math.abs(y - sy) + 'px' }); };
  const up = ev => {
    ov.removeEventListener('pointermove', mv); ov.removeEventListener('pointerup', up); ov.removeEventListener('pointercancel', up);
    const x = ev.clientX - r.left, y = ev.clientY - r.top, w = Math.abs(x - sx) / k, hh = Math.abs(y - sy) / k;
    if (w < 4 || hh < 4) { box.remove(); return; }
    box.classList.remove('draft');
    S.marq = { page: i, x: Math.min(sx, x) / k, y: Math.min(sy, y) / k, w, h: hh };
    updateBar();
  };
  ov.addEventListener('pointermove', mv); ov.addEventListener('pointerup', up); ov.addEventListener('pointercancel', up);
}
// 선택 상자 안을 그림으로 만든다. 편집 개체가 있는 쪽은 저장할 때와 같은 방식(D.flattenAll)으로 그 쪽만 구운 뒤 그린다:
// 화면과 같은 모양이 되고, 교정 상자·모자이크 아래의 원본은 복사본에 남지 않는다
async function captureRegion(i, m) {
  const list = S.overlays[i] || [];
  const tmp = list.length ? await D.openPdfjs(await D.flattenAll(await extractPages(S.bytes, [i]), { 0: list }, S.imgs)) : null;
  try {
    const page = await (tmp || S.pdf).getPage(tmp ? 1 : i + 1);
    const sc = Math.min(4, Math.max(2, 2400 / Math.max(m.w, m.h)));
    const cv = h('canvas'); cv.width = Math.max(1, Math.round(m.w * sc)); cv.height = Math.max(1, Math.round(m.h * sc));
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: sc, offsetX: -m.x * sc, offsetY: -m.y * sc }) }).promise;
    return cv;
  } finally { if (tmp) D.killPdf(tmp); }
}
async function toSystemClipboard(cv) {
  try { const blob = await new Promise(r => cv.toBlob(r, 'image/png')); await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); return true; } catch { return false; }
}
export async function copyRegion(cut, eraseOnly) {
  const m = S.marq; if (!m) { toast('먼저 복사할 영역을 드래그해서 상자를 그리세요'); return; }
  const bz = !eraseOnly && S.overlays[m.page]?.length && S.bytes.length > 2e6 ? busy('영역을 복사하는 중…') : null;
  try {
    if (!eraseOnly) {
      const cv = await captureRegion(m.page, m);
      clip = { kind: 'img', dataUrl: cv.toDataURL('image/png'), nw: cv.width, nh: cv.height, w: m.w, t: Date.now() };
      await toSystemClipboard(cv);
    }
    if (cut) {
      const p = info[m.page], cvk = p.canvas.width / p.w;
      const bg = p.canvas.width ? sampleRegion(p.canvas, m.x * cvk, m.y * cvk, m.w * cvk, m.h * cvk).bg : '#ffffff';
      D.snap();
      addObj(m.page, { id: uid(), type: 'whiteout', x: m.x, y: m.y, w: m.w, h: m.h, color: bg });
      S.dirty = true;
    }
    toast(eraseOnly ? '선택 영역을 지웠습니다' : cut ? '잘라냈습니다. 원하는 곳에 붙여넣으세요' : '복사했습니다. 원하는 곳에 붙여넣으세요', 'ok');
    if (cut || eraseOnly) clearMarq();
    updateBar();
  } catch (e) { console.warn('영역 복사 실패', e); toast('영역을 복사하지 못했습니다', 'err'); }
  finally { bz?.close(); }
}
// 선택한 개체(글자·이미지·도형 등) 복사 / 잘라내기
export function copySelected(cut) {
  const f = S.selected && findObj(S.selected.id);
  if (!f) { if (!cut) copyTextSelection(); return; }     // 고른 개체가 없으면 화면에서 드래그한 글자를 복사
  const o = JSON.parse(JSON.stringify(f.o));
  clip = { kind: 'obj', o, img: o.img ? S.imgs[o.img] : null, t: Date.now() };
  // 시스템 클립보드에 남긴 글을 기억해 둔다. 창을 다녀와도 그대로면 앱에서 복사한 개체를 붙인다. 글·그림이 없는 개체는 보이지 않는 표식을 남긴다
  if (!o.img) {
    clip.sys = o.type === 'text' ? o.text : '\u2063pdfg-' + clip.t;
    try { navigator.clipboard?.writeText?.(clip.sys)?.catch(() => {}); } catch { /* 시스템 클립보드 불가 */ }
  }
  if (o.img && S.imgs[o.img]) loadImg(S.imgs[o.img]).then(im => { const cv = h('canvas'); cv.width = im.naturalWidth; cv.height = im.naturalHeight; cv.getContext('2d').drawImage(im, 0, 0); toSystemClipboard(cv); }).catch(() => {});
  if (cut) removeSelected();
  toast(cut ? '잘라냈습니다. 원하는 곳에 붙여넣으세요' : '복사했습니다. 원하는 곳에 붙여넣으세요', 'ok');
  updateBar();
}
async function copyTextSelection() {
  const t = getSelection().toString();
  if (!t.trim()) { toast('복사할 개체나 글자를 먼저 선택해 주세요'); return; }
  try { await navigator.clipboard.writeText(t); }
  catch { if (!document.execCommand('copy')) { toast('글자를 복사하지 못했습니다', 'err'); return; } }
  staleClip();
  toast('글자를 복사했습니다', 'ok');
}
// 붙여넣기: 지금 보고 있는 쪽의 가운데에 놓는다(그다음 끌어서 옮김). 다른 쪽·다른 문서에서도 된다
export async function pasteClip() {
  if (!S.pdf) return;
  if (clip?.stale && await pasteSystem(null, true)) return;     // 그 사이 다른 것을 복사했을 수 있으면 시스템 클립보드 먼저
  if (clip) {
    const c = currentCenter();
    if (clip.kind === 'img') { addImage(clip.dataUrl, clip.nw, clip.nh, { width: clip.w }); return; }
    const o = JSON.parse(JSON.stringify(clip.o)); o.id = uid();
    if (clip.img) { const id = 'img' + (S.uid++); S.imgs[id] = clip.img; o.img = id; }
    const nx = Math.max(0, Math.min(c.p.w - o.w, c.x - o.w / 2)), ny = Math.max(0, Math.min(c.p.h - o.h, c.y - o.h / 2));
    if (o.pts) { const dx = nx - o.x, dy = ny - o.y; o.pts = o.pts.map(([x, y]) => [x + dx, y + dy]); }
    o.x = nx; o.y = ny;
    D.snap(); addObj(c.i, o); setTool('select'); select(o.id, c.i); S.dirty = true;
    toast('붙여넣었습니다. 끌어서 위치를 옮기세요', 'ok');
    return;
  }
  await pasteSystem();
}
async function pasteSystem(dt, quiet) {
  try {
    if (dt) {
      const f = [...(dt.files || [])].find(x => x.type.startsWith('image/'));
      if (f) { await addImageFile(f); return true; }
      const t = dt.getData('text/plain'); if (isOurs(t)) return pasteOurs(); if (t?.trim()) { addTextAtCenter(t); return true; }
      return false;
    }
    const items = await navigator.clipboard.read();
    for (const it of items) { const ty = it.types.find(x => x.startsWith('image/')); if (ty) { await addImageFile(await it.getType(ty)); return true; } }
    const t = await navigator.clipboard.readText(); if (isOurs(t)) return pasteOurs(); if (t?.trim()) { addTextAtCenter(t); return true; }
  } catch { /* 권한 없음 */ }
  if (!quiet) toast('붙여넣을 내용이 없습니다. 다른 곳에서 먼저 복사해 주세요');
  return false;
}
const isOurs = t => !!clip?.sys && !!t && t.replace(/\r\n/g, '\n') === clip.sys;   // Windows 는 줄바꿈을 CRLF 로 바꿔 돌려준다
async function pasteOurs() { clip.stale = false; await pasteClip(); return true; }
async function addImageFile(blob) {
  const url = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
  const im = await loadImg(url);
  addImage(url, im.naturalWidth, im.naturalHeight, { width: Math.min(300, im.naturalWidth * 0.75) });
}
function addTextAtCenter(text) {
  const c = currentCenter();
  const o = { id: uid(), type: 'text', x: Math.max(0, c.x - 60), y: Math.max(0, c.y - S.style.size), size: S.style.size, color: S.style.color, bold: S.style.bold, font: S.style.font, text: text.replace(/\r/g, '').slice(0, 2000), bg: null, w: 20, h: 20 };
  D.snap(); const el = addObj(c.i, o); setTool('select'); select(o.id, c.i); S.dirty = true;
  styleObj(el, o);
  toast('글자를 붙여넣었습니다. 더블클릭하면 고칠 수 있어요', 'ok');
}
function marqBar() {
  const out = [];
  if (S.marq) out.push(h('button', { class: 'btn small primary', onclick: () => copyRegion(false) }, '복사'), h('button', { class: 'btn small', onclick: () => copyRegion(true) }, '잘라내기'), h('button', { class: 'btn small', title: '선택 영역을 흰색으로 덮어 지웁니다', onclick: () => copyRegion(true, true) }, '지우기'));
  out.push(h('button', { class: 'btn small', onclick: () => pasteClip() }, '붙여넣기'));
  return out;
}

// ======================== 개체 설정 막대 ========================
const HINTS = {
  text: '문서의 원하는 위치를 누르면 글자 상자가 생깁니다',
  note: '메모를 붙일 위치를 눌러 주세요',
  highlight: '형광펜을 칠할 글자를 드래그해서 선택하세요',
  pen: '손가락이나 마우스로 문서 위에 직접 그리세요',
  whiteout: '가릴 영역을 드래그하세요 (지우개: 흰색으로 덮기)',
  marquee: '복사할 영역을 드래그해 상자를 그리세요. 복사·잘라내기 뒤 원하는 곳에 붙여넣을 수 있습니다 (Ctrl+C · Ctrl+X · Ctrl+V)',
  hand: '화면을 끌어서 이동합니다',
  underline: '밑줄 칠 글자를 드래그해서 선택하세요',
  strike: '취소선을 그을 글자를 드래그해서 선택하세요',
  shape: '문서 위에서 드래그해 그립니다 (사각형·원·선·화살표)',
  redact: '지울 영역(개인정보 등)을 드래그해 표시하세요. 표시 후 「교정 적용」을 눌러야 영구 삭제됩니다',
  field: '입력칸이 들어갈 자리를 드래그하세요. 그린 칸을 두 번 누르면 글자를 고칠 수 있습니다',
  edittext: '고칠 글자를 누르세요. 누르면 글꼴·크기·굵게·색을 바꾸는 막대가 바로 나타납니다 (Enter 확인 · Esc 취소 · 모두 지우면 삭제)',
};

// 글꼴 고르기 (내장 글꼴 + 글꼴 파일 불러오기)
function fontPicker(cur, set) {
  const fonts = allFonts();
  const groups = GROUP_ORDER.map(g => [g, fonts.filter(f => (f.group || '불러온 글꼴') === g)]).filter(([, l]) => l.length);
  const sel = h('select', { class: 'inp small', 'aria-label': '글꼴', title: '글꼴 (영문 전용 글꼴은 한글이 기본 글꼴로 표시됩니다)' },
    ...groups.map(([g, l]) => h('optgroup', { label: g }, ...l.map(f => h('option', { value: f.id, selected: f.id === cur }, f.label)))),
    h('option', { value: '__file' }, '+ 글꼴 파일 불러오기…'));
  sel.onchange = async () => {
    if (sel.value !== '__file') { set(sel.value); return; }
    sel.value = cur;
    const [f] = await pickFiles('.ttf,.otf,.woff,.woff2');
    if (!f) return;
    try { const d = await addUserFont(f); set(d.id); } catch { toast('글꼴 파일을 읽을 수 없습니다', 'err'); }
  };
  return sel;
}
// 교정의 가리는 방식(검은 상자 / 모자이크)과 모자이크 세기
const coverBar = (mode, lv, set) => {
  const out = [h('div', { class: 'seg inline', title: '가리는 방식' }, [['box', '검은 상자'], ['mosaic', '모자이크']].map(([k, t]) => h('button', { class: 'btn small' + (k === mode ? ' primary' : ''), title: k === 'mosaic' ? MOSAIC_NOTE : '', 'aria-pressed': String(k === mode), onclick: () => set(k, lv) }, t)))];
  if (mode === 'mosaic') out.push(h('div', { class: 'seg inline', title: '모자이크 세기' }, MOSAIC_LEVELS.slice(1).map((l, j) => h('button', { class: 'btn small' + (j + 1 === lv ? ' primary' : ''), onclick: () => set('mosaic', j + 1) }, l.label))));
  return out;
};
// 모자이크 미리보기: 화면의 쪽 그림에서 그 영역을 떠서 적용 때와 같은 칸 크기로 픽셀화해 보여 준다(화면 전용, 저장 때는 다시 계산)
function mosaicPreview(el, o) {
  let cv = el.querySelector('canvas.mzc');
  el.classList.toggle('mz', !!o.mosaic);
  if (!o.mosaic) { cv?.remove(); return; }
  el.style.background = '';
  const p = info[+el.dataset.page];
  if (!p || !p.canvas.width) { cv?.remove(); return; }
  if (!cv) { cv = h('canvas', { class: 'mzc' }); el.prepend(cv); }
  const k = p.canvas.width / p.w;                         // 쪽 그림의 pt당 픽셀
  const W = Math.max(1, Math.round(o.w * k)), H = Math.max(1, Math.round(o.h * k));
  if (W * H > 16e6) { cv.remove(); return; }
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#9aa0a6'; ctx.fillRect(0, 0, W, H);
  // 쪽 안에 들어오는 부분만 복사하고 픽셀화한다 (쪽 밖은 회색)
  const x0 = Math.max(0, o.x), y0 = Math.max(0, o.y), x1 = Math.min(p.w, o.x + o.w), y1 = Math.min(p.h, o.y + o.h);
  if (x1 <= x0 || y1 <= y0) return;
  const dx = (x0 - o.x) * k, dy = (y0 - o.y) * k, dw = (x1 - x0) * k, dh = (y1 - y0) * k;
  ctx.drawImage(p.canvas, x0 * k, y0 * k, dw, dh, dx, dy, dw, dh);
  pixelate(ctx, dx, dy, dw, dh, mosaicTile(o.w, o.h, o.mosaic) * k);
}
const shapeKinds = (cur, set) => h('div', { class: 'seg inline' }, [['rect', '사각형'], ['ellipse', '원'], ['line', '선'], ['arrow', '화살표']].map(([k, t]) => h('button', { class: 'btn small' + (k === cur ? ' primary' : ''), onclick: () => set(k) }, t)));
function rgba(hex, a) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  return m ? `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})` : hex;
}
function swatches(list, cur, set) {
  return h('div', { class: 'swatches' }, list.map(c => h('button', { class: 'sw' + (c.toLowerCase() === (cur || '').toLowerCase() ? ' on' : ''), style: { background: c }, 'aria-label': '색 ' + c, onclick: () => set(c) })),
    h('label', { class: 'sw custom', title: '다른 색' }, h('input', { type: 'color', value: cur && cur.length === 7 ? cur : '#000000', oninput: e => set(e.target.value) })));
}
const stepper = (label, val, min, max, step, set) => h('div', { class: 'stepper' },
  h('button', { class: 'icon-btn', 'aria-label': label + ' 줄이기', onclick: () => set(Math.max(min, val - step)), html: icon('minus') }),
  h('span', {}, String(Math.round(val))),
  h('button', { class: 'icon-btn', 'aria-label': label + ' 키우기', onclick: () => set(Math.min(max, val + step)), html: icon('plus') }));

function textBar(o, live) {
  const out = [];
  out.push(fontPicker(o.font || 'noto', async id => { try { await loadDisplay(id, o.bold); } catch { toast('글꼴을 불러오지 못했습니다', 'err'); return; } live(v => { o.font = v === 'noto' ? undefined : v; S.style.font = o.font; })(id); }));
  const setSize = live(v => { o.size = Math.max(6, Math.min(200, +v || o.size)); S.style.size = o.size; });
  out.push(h('div', { class: 'stepper' },
    h('button', { class: 'icon-btn', 'aria-label': '글자 크기 줄이기', onclick: () => setSize(Math.max(6, o.size - 1)), html: icon('minus') }),
    h('input', { type: 'number', class: 'inp small sz', min: 6, max: 200, step: 0.5, value: Math.round(o.size * 10) / 10, 'aria-label': '글자 크기', title: '글자 크기(직접 입력)', onchange: e => setSize(e.target.value), onkeydown: e => e.stopPropagation() }),
    h('button', { class: 'icon-btn', 'aria-label': '글자 크기 키우기', onclick: () => setSize(Math.min(200, o.size + 1)), html: icon('plus') })));
  out.push(h('button', { class: 'tg' + (o.bold ? ' on' : ''), title: '굵게', onclick: live(() => { o.bold = !o.bold; S.style.bold = o.bold; }) }, h('b', {}, '가')));
  out.push(h('button', { class: 'tg' + (o.italic ? ' on' : ''), title: '기울임', onclick: live(() => { o.italic = !o.italic; }) }, h('i', {}, '가')));
  out.push(h('button', { class: 'tg' + (o.underline ? ' on' : ''), title: '밑줄', onclick: live(() => { o.underline = !o.underline; }) }, h('u', {}, '가')));
  out.push(h('button', { class: 'tg' + (o.strike ? ' on' : ''), title: '취소선', onclick: live(() => { o.strike = !o.strike; }) }, h('s', {}, '가')));
  out.push(swatches(PALETTE, o.color, live(c => { o.color = c; S.style.color = c; })));
  if (o.bg) {
    out.push(h('span', { class: 'muted small', style: { margin: '0 2px 0 8px' } }, '배경'));
    out.push(swatches(['#fff3a0', '#ffd6e0', '#d4f5dd', '#d6ebff', '#ffffff'], o.bg, live(c => { o.bg = c; S.style.note = c; })));
    const pct = Math.round((o.bgA ?? 1) * 100), lab = h('span', { class: 'small', style: { minWidth: '34px' } }, pct + '%');
    out.push(h('span', { class: 'muted small', style: { margin: '0 2px 0 8px' } }, '투명도'));
    out.push(h('input', { type: 'range', class: 'bgalpha', min: 10, max: 100, step: 5, value: pct, 'aria-label': '메모 배경 불투명도', title: '배경 불투명도(왼쪽일수록 투명)',
      oninput: e => { lab.textContent = e.target.value + '%'; },
      onchange: e => live(() => { o.bgA = +e.target.value / 100; S.style.noteA = o.bgA; })() }));
    out.push(lab);
  }
  return out;
}

function updateBar() {
  if (!barEl) return;
  if (lineFmt && lineEl) {            // 본문 수정 중: 글꼴·크기·굵기·색 막대를 바로 보여 준다
    const k = scale(), liveL = fn => v => { fn(v); lineFmt.changed = true; applyLineStyle(lineEl, lineFmt, k); updateBar(); setTimeout(() => lineEl?.focus(), 0); };
    barEl.replaceChildren(...textBar(lineFmt, liveL), h('button', { class: 'btn small', title: '이 글자와 같은 글꼴·색·크기를 문서 전체에서 찾습니다', onclick: () => similarDialog(lineFmt.ref) }, '같은 서식 찾기'), h('button', { class: 'btn small primary', onclick: () => lineFmt.confirm?.() }, '확인'), h('button', { class: 'btn small', onclick: () => lineFmt.cancel?.() }, '취소'));
    barEl.hidden = false;
    return;
  }
  const f = S.selected && findObj(S.selected.id);
  const o = f?.o, el = o && objEl(o.id);
  const parts = [];
  const live = (fn) => (v) => { D.snap(); fn(v); if (el) styleObj(el, o); updateBar(); };
  if (o) {
    if (o.type === 'text') {
      parts.push(...textBar(o, live));
    } else if (o.type === 'highlight') parts.push(swatches(HL_PALETTE, o.color, live(c => { o.color = c; S.style.hl = c; })));
    else if (o.type === 'whiteout') {
      parts.push(swatches(WO_PALETTE, o.color, live(c => { o.color = c; S.style.wo = c; })));
      parts.push(h('button', { class: 'btn small', onclick: () => applyAllPages(o) }, '모든 페이지에 적용'));
    } else if (o.type === 'redact') {
      parts.push(...coverBar(o.mosaic ? 'mosaic' : 'box', o.mosaic || S.style.rlevel || 2, (m, l) => live(() => { o.mosaic = m === 'mosaic' ? l : undefined; S.style.rmode = m; S.style.rlevel = l; })()));
      parts.push(h('button', { class: 'btn small primary', onclick: () => import('./tools2.js').then(m => m.redactApplyDialog()) }, '교정 적용 (영구 삭제)'));
    } else if (o.type === 'field') {
      parts.push(h('select', { class: 'inp small', 'aria-label': '칸 종류', onchange: e => live(v => { o.kind = v; S.style.fieldKind = v; })(e.target.value) }, ...Object.entries(FIELD_LABEL).map(([k, t]) => h('option', { value: k, selected: k === o.kind }, t))));
      if (o.kind === 'text') parts.push(h('input', { class: 'inp small', value: o.value || '', placeholder: '미리 적을 글자', 'aria-label': '기본 입력값', onchange: e => live(v => { o.value = v; })(e.target.value) }));
      parts.push(h('input', { class: 'inp small', value: o.name || '', placeholder: '칸 이름', 'aria-label': '칸 이름', onchange: e => live(v => { o.name = v; })(e.target.value) }));
      if (o.kind === 'drop') parts.push(h('input', { class: 'inp small', value: o.options || '', placeholder: '항목: 예, 아니오', 'aria-label': '목록 항목', onchange: e => live(v => { o.options = v; })(e.target.value) }));
    } else if (o.type === 'shape') {
      parts.push(shapeKinds(o.shape, live(v => { o.shape = v; S.style.shape = v; })));
      parts.push(swatches(PALETTE, o.color, live(c => { o.color = c; S.style.ink = c; })));
      parts.push(stepper('굵기', o.sw, 1, 12, 1, live(v => { o.sw = v; S.style.inkW = v; })));
    } else if (o.type === 'ink') {
      parts.push(swatches(PALETTE, o.color, live(c => { o.color = c; S.style.ink = c; })));
      parts.push(stepper('굵기', o.sw, 1, 20, 1, live(v => { o.sw = v; S.style.inkW = v; })));
    } else if (o.type === 'image') {
      parts.push(h('label', { class: 'rng' }, '투명도', h('input', { type: 'range', min: 10, max: 100, value: (o.opacity ?? 1) * 100, oninput: e => { o.opacity = e.target.value / 100; styleObj(el, o); }, onchange: () => { S.dirty = true; } })));
      if (o.rot) parts.push(h('button', { class: 'btn small', title: '회전을 풀어 똑바로', onclick: live(() => { o.rot = 0; }) }, '똑바로'));
      parts.push(h('button', { class: 'btn small', onclick: () => removeImgBg(o) }, '흰 배경 지우기'));
      const grow = k => live(() => { const cx = o.x + o.w / 2, cy = o.y + o.h / 2; o.w *= k; o.h *= k; o.x = cx - o.w / 2; o.y = cy - o.h / 2; });
      parts.push(h('button', { class: 'btn small', title: '작게', onclick: grow(0.9) }, '작게'), h('button', { class: 'btn small', title: '크게', onclick: grow(1.1) }, '크게'));
    }
    parts.push(h('button', { class: 'icon-btn', title: '복제', 'aria-label': '복제', onclick: () => duplicate(f), html: icon('copy') }));
    parts.push(h('button', { class: 'btn small', title: '복사 (Ctrl+C)', onclick: () => copySelected(false) }, '복사'), h('button', { class: 'btn small', title: '잘라내기 (Ctrl+X)', onclick: () => copySelected(true) }, '잘라내기'));
    if (clip) parts.push(h('button', { class: 'btn small', title: '붙여넣기 (Ctrl+V)', onclick: () => pasteClip() }, '붙여넣기'));
    parts.push(h('button', { class: 'icon-btn danger', title: '삭제', 'aria-label': '삭제', onclick: removeSelected, html: icon('trash') }));
  } else if (HINTS[S.tool]) {
    parts.push(h('span', { class: 'hint' }, HINTS[S.tool]));
    if (S.tool === 'edittext') parts.push(...simBar());
    else if (S.tool === 'marquee') parts.push(...marqBar());
    if (S.tool === 'text' || S.tool === 'note') {
      parts.push(fontPicker(S.style.font || 'noto', id => { S.style.font = id === 'noto' ? undefined : id; updateBar(); }));
      parts.push(stepper('글자 크기', S.style.size, 6, 200, 1, v => { S.style.size = v; updateBar(); }));
      parts.push(swatches(PALETTE, S.style.color, c => { S.style.color = c; updateBar(); }));
    } else if (S.tool === 'highlight') parts.push(swatches(HL_PALETTE, S.style.hl, c => { S.style.hl = c; updateBar(); }));
    else if (S.tool === 'underline' || S.tool === 'strike') parts.push(swatches(PALETTE, S.style.ul || '#e1251b', c => { S.style.ul = c; updateBar(); }));
    else if (S.tool === 'shape') {
      parts.push(shapeKinds(S.style.shape || 'rect', v => { S.style.shape = v; updateBar(); }));
      parts.push(swatches(PALETTE, S.style.ink, c => { S.style.ink = c; updateBar(); }));
      parts.push(stepper('굵기', S.style.inkW, 1, 12, 1, v => { S.style.inkW = v; updateBar(); }));
    } else if (S.tool === 'redact') parts.push(...coverBar(S.style.rmode || 'box', S.style.rlevel || 2, (m, l) => { S.style.rmode = m; S.style.rlevel = l; updateBar(); }), h('button', { class: 'btn small primary', onclick: () => import('./tools2.js').then(m => m.redactApplyDialog()) }, '교정 적용 (영구 삭제)'), h('button', { class: 'btn small', onclick: () => import('./tools2.js').then(m => m.redactSearchDialog()) }, '검색해서 표시'));
    else if (S.tool === 'pen') {
      parts.push(swatches(PALETTE, S.style.ink, c => { S.style.ink = c; updateBar(); }));
      parts.push(stepper('굵기', S.style.inkW, 1, 20, 1, v => { S.style.inkW = v; updateBar(); }));
    } else if (S.tool === 'whiteout') parts.push(swatches(WO_PALETTE, S.style.wo, c => { S.style.wo = c; updateBar(); }));
  }
  barEl.replaceChildren(...parts);
  barEl.hidden = !parts.length;
}

function duplicate(f) {
  D.snap();
  const o = JSON.parse(JSON.stringify(f.o));
  o.id = uid(); o.x += 14; o.y += 14;
  if (o.pts) o.pts = o.pts.map(([x, y]) => [x + 14, y + 14]);
  addObj(f.pi, o);
  select(o.id, f.pi);
}

function applyAllPages(o) {
  D.snap();
  info.forEach((p, i) => {
    if (S.overlays[i]?.some(x => x.id === o.id)) return;
    addObj(i, { ...o, id: uid(), x: Math.min(o.x, Math.max(0, p.w - o.w)), y: Math.min(o.y, Math.max(0, p.h - o.h)) });
  });
  select(o.id, S.selected.page);
  toast(`모든 ${info.length}페이지에 같은 위치로 적용했습니다`, 'ok');
}

async function removeImgBg(o) {
  const img = new Image();
  img.src = S.imgs[o.img];
  await img.decode();
  const cv = h('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight;
  cv.getContext('2d').drawImage(img, 0, 0);
  whiteToAlpha(cv);
  D.snap();
  const id = 'img' + (S.uid++);
  S.imgs[id] = cv.toDataURL('image/png');
  o.img = id;
  const el = objEl(o.id); el.querySelector('img').src = S.imgs[id];
  toast('흰 배경을 지웠습니다', 'ok');
}
