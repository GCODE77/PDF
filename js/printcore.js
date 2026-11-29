// 인쇄용 사본 생성 엔진 (3단계). 원본 PDF 는 바꾸지 않고, 설정에 맞춘 「인쇄용 PDF」와 「쪽 지도」를 만든다. (© 2026 GLORY KIM)
// 입력 = 문서 바이트 + 설정, 출력 = { bytes, map, identity, generated, stats }
//   openPrintSource(bytes)            원본을 한 번 열어 둔다(쪽 크기·주석 굽기 결과를 미리보기 때마다 다시 만들지 않으려고)
//   planLayout(infos, settings)       PDF 를 만지지 않는 순수 계산: 쪽 지도(용지마다 칸 좌표·배치 행렬·잘림 여부)
//   buildPrintCopy(srcOrBytes, settings, { previewSheets, onProgress })   인쇄용 PDF 생성(부분 생성 지원)
// 설정 모양과 단위는 파일 아래 DEFAULTS 와 보고서(tests/v2/print/REPORT.md)를 본다. 길이는 mm(여백·겹침) 또는 pt(글자 크기·테두리).
import { embedKR, geom, hex, finalizeSave } from './pdfcore.js';

const L = window.PDFLib;
const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFNumber, StandardFonts, rgb, degrees,
  pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject, rectangle, clip, endPath } = L;

const MM = 72 / 25.4;
export const PAPER_SIZES = { a4: [595.276, 841.89], a3: [841.89, 1190.551], letter: [612, 792] };   // 세로 기준 pt
export const NUP_COUNTS = [1, 2, 4, 6, 9, 16];
const EPS = 1e-6;
const todayStr = () => new Date().toLocaleDateString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\s/g, '');   // core2.addHeaderFooter 와 같은 형식
const tick = () => new Promise(r => setTimeout(r, 0));
const r3 = v => Math.round(v * 1000) / 1000;
const r6 = v => Math.round(v * 1e6) / 1e6;

// ---------- 설정 ----------
// 모두 기본값이면 인쇄용 사본을 만들지 않고 원본 바이트를 그대로 돌려준다(isDefaultSettings).
export const defaultSettings = () => ({
  range: { mode: 'all',            // 'all' | 'current' | 'range' | 'odd' | 'even' | 'reverse'(= 전체 역순)
    current: 0,                    // mode 'current' 일 때 0부터 센 쪽 번호
    text: '',                      // mode 'range' 일 때 「1-3,5,8-」 (1부터, 열린 끝 허용)
    parity: 'all',                 // 'all' | 'odd' | 'even' : 어느 mode 에든 겹쳐서 홀수쪽/짝수쪽만 거른다
    reverse: false,                // 역순
    evenReverse: false },          // 짝수쪽만 찍을 때 자동 역순(수동 양면 둘째 판)
  scale: { mode: 'actual',         // 'actual'(100%) | 'percent' | 'fit'(칸에 맞춤, 확대도 함) | 'shrink'(큰 쪽만 줄임)
    percent: 100 },                // 10~400
  orientation: 'auto',             // 'auto' | 'portrait' | 'landscape' : 용지 방향만 바꾸고 내용은 돌리지 않는다
  paper: 'original',               // 'a4' | 'a3' | 'letter' | 'original'(쪽 크기 그대로) | { w, h }(pt, 세로 기준)
  nup: { count: 1,                 // 1 | 2 | 4 | 6 | 9 | 16
    order: 'rows',                 // 'rows'(가로 먼저) | 'rows-rtl' | 'cols'(세로 먼저) | 'cols-rtl'
    border: false, borderWidth: 0.5, borderColor: '#000000' },
  marginMm: 0,                     // 용지 바깥 여백
  gutterMm: 0,                     // 모아찍기 칸 사이 간격
  binding: { mm: 0,                // 제본 여백(안쪽 여백)
    edge: 'left',                  // 'left' | 'right' | 'top'
    alternate: true },             // 양면(duplex.on)일 때 좌우 교대(홀수쪽 = 제본 쪽이 왼쪽)
  duplex: { on: false,
    flip: 'long',                  // 'long' | 'short' : short 이면 뒷면(짝수쪽·뒷장)을 180도 돌려 만든다
    padBlank: false },             // 용지 수가 홀수면 끝에 빈 용지를 하나 보충
  booklet: { on: false,            // 소책자(중철). 켜면 모아찍기 2·가로 용지로 고정하고 쪽 수를 4의 배수로 보충
    flip: 'long',                  // 'short' 이면 뒷면 용지를 180도 돌려 만든다
    rtl: false },                  // 오른쪽 철
  tile: { on: false,               // 배율이 용지보다 크면 여러 장으로 나눔(모아찍기 1 에서만)
    overlapMm: 0, marks: false },  // 겹침 mm, 맞춤 표시선·타일 번호
  watermark: { on: false, text: '', size: 60, opacity: 0.2, angle: 45,
    position: 'center',            // 'center' | 'tl' | 'tr' | 'bl' | 'br' | 'tile'
    color: '#888888', under: false },
  headerFooter: { header: { l: '', c: '', r: '' }, footer: { l: '', c: '', r: '' },
    size: 10, color: '#000000', margin: 28, start: 1, name: '',   // 글자: {n} 용지 번호 {N} 용지 수 {date} {name}
    reserve: false },              // true 면 머리글·바닥글 자리를 비우고 내용을 그 안에 맞춘다
  annots: 'print',                 // 외부 주석: 'print'(인쇄 표시된 것) | 'all' | 'none'. 양식 칸 값은 항상 굽는다
  name: '',                        // 출력 PDF 제목
});
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
function merge(base, add) {
  if (!isObj(add)) return base;
  for (const k of Object.keys(base)) {
    if (!(k in add) || add[k] === undefined) continue;
    base[k] = isObj(base[k]) && isObj(add[k]) ? merge(base[k], add[k]) : add[k];
  }
  return base;
}
const num = (v, d) => (Number.isFinite(+v) ? +v : d);
export function normalizeSettings(s) {
  const o = merge(defaultSettings(), s || {});
  const oneOf = (v, list, what) => { if (!list.includes(v)) throw new Error(`${what} 값이 올바르지 않습니다: ${v}`); return v; };
  oneOf(o.range.mode, ['all', 'current', 'range', 'odd', 'even', 'reverse'], '쪽 범위');
  oneOf(o.range.parity, ['all', 'odd', 'even'], '홀짝');
  oneOf(o.scale.mode, ['actual', 'percent', 'fit', 'shrink'], '배율 방식');
  oneOf(o.orientation, ['auto', 'portrait', 'landscape'], '방향');
  if (!(o.paper in PAPER_SIZES) && o.paper !== 'original' && !(isObj(o.paper) && o.paper.w > 0 && o.paper.h > 0)) throw new Error('용지 값이 올바르지 않습니다');
  o.nup.count = +o.nup.count;
  oneOf(o.nup.count, NUP_COUNTS, '모아찍기');
  oneOf(o.nup.order, ['rows', 'rows-rtl', 'cols', 'cols-rtl'], '모아찍기 순서');
  oneOf(o.binding.edge, ['left', 'right', 'top'], '제본 위치');
  oneOf(o.duplex.flip, ['long', 'short'], '양면 뒤집기');
  oneOf(o.booklet.flip, ['long', 'short'], '소책자 뒤집기');
  oneOf(o.watermark.position, ['center', 'tl', 'tr', 'bl', 'br', 'tile'], '워터마크 위치');
  oneOf(o.annots, ['print', 'all', 'none'], '주석 처리');
  o.scale.percent = Math.min(400, Math.max(10, num(o.scale.percent, 100)));
  if (o.scale.mode === 'actual') o.scale.percent = 100;
  o.marginMm = Math.max(0, num(o.marginMm, 0)); o.gutterMm = Math.max(0, num(o.gutterMm, 0));
  o.binding.mm = Math.max(0, num(o.binding.mm, 0)); o.tile.overlapMm = Math.max(0, num(o.tile.overlapMm, 0));
  o.nup.borderWidth = Math.max(0.1, num(o.nup.borderWidth, 0.5));
  o.watermark.opacity = Math.min(1, Math.max(0, num(o.watermark.opacity, 0.2)));
  o.watermark.size = Math.max(4, num(o.watermark.size, 60)); o.watermark.angle = num(o.watermark.angle, 45);
  o.headerFooter.size = Math.max(4, num(o.headerFooter.size, 10)); o.headerFooter.margin = Math.max(0, num(o.headerFooter.margin, 28));
  o.headerFooter.start = Math.round(num(o.headerFooter.start, 1));
  if (o.tile.on && o.nup.count !== 1) throw new Error('나눠 찍기(타일)는 모아찍기 1 에서만 쓸 수 있습니다');
  if (o.tile.on && o.booklet.on) throw new Error('나눠 찍기(타일)와 소책자는 함께 쓸 수 없습니다');
  return o;
}
const hfSlots = hf => ['header', 'footer'].flatMap(kind => ['l', 'c', 'r'].map(a => ({ kind, a, tpl: String(hf[kind]?.[a] || '') }))).filter(x => x.tpl);
export function isDefaultSettings(s) {
  const o = normalizeSettings(s);
  return o.range.mode === 'all' && o.range.parity === 'all' && !o.range.reverse && !o.range.evenReverse
    && o.scale.mode === 'actual' && o.orientation === 'auto' && o.paper === 'original' && o.nup.count === 1 && !o.nup.border
    && o.marginMm === 0 && o.binding.mm === 0 && !o.duplex.padBlank && !(o.duplex.on && o.duplex.flip === 'short')
    && !o.booklet.on && !o.tile.on && o.annots === 'print' && !(o.watermark.on && o.watermark.text) && hfSlots(o.headerFooter).length === 0;
}

// ---------- 쪽 범위 ----------
export function parsePageRange(text, n) {
  const out = new Set();
  const toks = String(text || '').split(/[\s,;]+/).filter(Boolean);
  if (!toks.length) throw new Error('쪽 범위를 입력해 주세요');
  for (const t of toks) {
    const m = /^(\d*)\s*(-)?\s*(\d*)$/.exec(t);
    if (!m || (!m[1] && !m[3])) throw new Error(`쪽 범위를 읽을 수 없습니다: ${t}`);
    let a = m[1] ? +m[1] : 1, b = m[2] ? (m[3] ? +m[3] : n) : a;
    if (a < 1 || b < 1 || a > n || b > n) throw new Error(`쪽 범위가 문서 밖입니다 (전체 ${n}쪽): ${t}`);
    if (a > b) [a, b] = [b, a];
    for (let i = a; i <= b; i++) out.add(i - 1);
  }
  return [...out].sort((x, y) => x - y);
}
// 설정에서 인쇄할 쪽(0부터)을 순서대로 뽑는다
export function resolveRange(n, range) {
  const r = { ...defaultSettings().range, ...range };
  let idx;
  if (r.mode === 'current') { if (!(r.current >= 0 && r.current < n)) throw new Error('현재 쪽이 문서 밖입니다'); idx = [r.current]; }
  else if (r.mode === 'range') idx = parsePageRange(r.text, n);
  else idx = Array.from({ length: n }, (_, i) => i);
  let parity = r.parity;
  if (r.mode === 'odd') parity = 'odd'; else if (r.mode === 'even') parity = 'even';
  if (parity === 'odd') idx = idx.filter(i => i % 2 === 0);          // 쪽 번호가 홀수 = 0부터 센 번호가 짝수
  else if (parity === 'even') idx = idx.filter(i => i % 2 === 1);
  if (!idx.length) throw new Error('인쇄할 쪽이 없습니다');
  if (r.mode === 'reverse' || r.reverse || (parity === 'even' && r.evenReverse)) idx.reverse();
  return idx;
}
// 소책자(중철) 순서: 쪽 목록(없는 쪽은 null 로 보충)을 용지 면 목록으로. 면 하나 = [왼쪽 칸, 오른쪽 칸]
export function bookletOrder(pages, rtl = false) {
  const seq = pages.slice();
  while (seq.length % 4) seq.push(null);
  const m = seq.length, faces = [];
  for (let s = 0; s < m / 4; s++) {
    let front = [seq[m - 1 - 2 * s], seq[2 * s]], back = [seq[2 * s + 1], seq[m - 2 - 2 * s]];
    if (rtl) { front = front.reverse(); back = back.reverse(); }
    faces.push({ pages: front, face: 'front' }, { pages: back, face: 'back' });
  }
  return faces;
}
export const gridFor = (count, landscape) => ({ 1: [1, 1], 2: landscape ? [2, 1] : [1, 2], 4: [2, 2], 6: landscape ? [3, 2] : [2, 3], 9: [3, 3], 16: [4, 4] })[count];
// 타일 수. sW,sH = 배율을 곱한 쪽 크기, pw,ph = 한 장에 찍히는 영역, ov = 겹침(모두 pt)
export function tileCount(sW, sH, pw, ph, ov = 0) {
  const c = (s, p) => Math.max(1, Math.ceil((s - ov) / (p - ov) - EPS));
  return { cols: c(sW, pw), rows: c(sH, ph) };
}

// ---------- 배치 계산(순수) ----------
const mulM = (A, B) => [B[0] * A[0] + B[2] * A[1], B[1] * A[0] + B[3] * A[1], B[0] * A[2] + B[2] * A[3], B[1] * A[2] + B[3] * A[3], B[0] * A[4] + B[2] * A[5] + B[4], B[1] * A[4] + B[3] * A[5] + B[5]];   // 먼저 A, 다음 B 를 적용한 합성 행렬 [a b c d e f] (x' = a x + c y + e)
// 자르기 상자 원점 기준(0..W, 0..H, y 위쪽)의 원본 좌표 → 회전을 반영한 보이는 쪽(y 위쪽) 좌표
export function rotMatrix(r, W, H) {
  return r === 90 ? [0, -1, 1, 0, 0, W] : r === 180 ? [-1, 0, 0, -1, W, H] : r === 270 ? [0, 1, -1, 0, H, 0] : [1, 0, 0, 1, 0, 0];
}
// 보이는 쪽 크기 dw×dh 를 용지 위(왼쪽 위 원점, y 아래쪽) 의 사각형 box 에 s 배로 놓는 PDF 행렬(원본 좌표 → 용지 좌표, y 위쪽)
function placeMatrix(info, s, box, sheetH) {
  const R = rotMatrix(info.r, info.W, info.H);
  return mulM(R, [s, 0, 0, s, box.x, sheetH - box.y - box.h]).map(r6);
}

function cellOrder(order, cols, rows, t) {
  if (order === 'rows') return [t % cols, Math.floor(t / cols)];
  if (order === 'rows-rtl') return [cols - 1 - (t % cols), Math.floor(t / cols)];
  if (order === 'cols') return [Math.floor(t / rows), t % rows];
  return [cols - 1 - Math.floor(t / rows), t % rows];
}

export function planLayout(infos, settings) {
  const o = normalizeSettings(settings);
  const warnings = [];
  const cnt = o.booklet.on ? 2 : o.nup.count;
  // 모아찍기 2 이상·소책자에서는 홀짝(수동 양면 1·2단계)을 원본 쪽이 아니라 용지(면) 번호로 거른다: 1단계 = 1·3·5…번째 용지(앞면), 2단계 = 짝수번째 용지(뒷면)
  const sheetParityMode = cnt > 1;
  const effParity = o.range.mode === 'odd' ? 'odd' : o.range.mode === 'even' ? 'even' : o.range.parity;
  const sheetParity = sheetParityMode ? effParity : 'all';
  const sheetReverse = sheetParity === 'even' && o.range.evenReverse;
  const sel = resolveRange(infos.length, sheetParity === 'all' ? o.range : { ...o.range, mode: (o.range.mode === 'odd' || o.range.mode === 'even') ? 'all' : o.range.mode, parity: 'all', evenReverse: false });
  if (o.booklet.on && sel.length < 2) throw new Error('소책자는 2쪽 이상을 골라야 합니다');
  const duplex = o.duplex.on || o.booklet.on;
  if (o.booklet.on && o.orientation === 'portrait') warnings.push('소책자는 가로 용지로 고정됩니다');
  if (o.booklet.on && o.binding.mm > 0) warnings.push('소책자에서는 제본 여백을 쓰지 않습니다');
  if (o.booklet.on && o.nup.count !== 1) warnings.push('소책자에서는 모아찍기 설정을 쓰지 않습니다');
  if (o.booklet.on && o.tile.on) warnings.push('소책자에서는 나눠 찍기를 쓰지 않습니다');
  const units = o.booklet.on ? bookletOrder(sel, o.booklet.rtl)
    : Array.from({ length: Math.ceil(sel.length / cnt) }, (_, u) => ({ pages: sel.slice(u * cnt, u * cnt + cnt), face: null }));
  const m = o.marginMm * MM, g = o.gutterMm * MM, bind = o.booklet.on ? 0 : o.binding.mm * MM, ovl = o.tile.overlapMm * MM;
  const hf = o.headerFooter, hasHF = hfSlots(hf).length > 0;
  const hasHdr = hasHF && ['l', 'c', 'r'].some(a => hf.header[a]), hasFtr = hasHF && ['l', 'c', 'r'].some(a => hf.footer[a]);
  const resTop = o.headerFooter.reserve && hasHdr ? hf.margin + hf.size * 1.3 : 0, resBot = o.headerFooter.reserve && hasFtr ? hf.margin + hf.size * 0.5 : 0;
  let overflowCells = 0;
  const sheets = [];

  units.forEach((unit, ui) => {
    const real = unit.pages.filter(p => p != null);
    const first = infos[real.length ? real[0] : sel[0]];
    const pageLandscape = first.dw > first.dh;
    // 제본 쪽: 홀수 쪽(책에서 오른쪽 면) = 제본이 왼쪽
    let recto = true;
    if (duplex) recto = o.booklet.on ? unit.face === 'front' : cnt === 1 ? unit.pages[0] % 2 === 0 : ui % 2 === 0;
    const alt = (o.duplex.on && o.binding.alternate !== false) && !recto;
    const baseDims = () => {
      let d = o.paper === 'original' ? [first.dw, first.dh] : isObj(o.paper) ? [o.paper.w, o.paper.h] : PAPER_SIZES[o.paper];
      if (o.booklet.on) d = o.paper === 'original' ? [2 * first.dw, first.dh] : [d[1], d[0]];
      return d;
    };
    const scaleOf = (info, cw, ch) => {
      const fit = Math.min(cw / info.dw, ch / info.dh);
      return o.scale.mode === 'fit' ? fit : o.scale.mode === 'shrink' ? Math.min(1, fit) : o.scale.percent / 100;
    };
    const evalOrient = orient => {
      const b = baseDims(), W = orient === 'landscape' ? Math.max(...b) : Math.min(...b), H = orient === 'landscape' ? Math.min(...b) : Math.max(...b);
      const grid = o.booklet.on ? [2, 1] : gridFor(cnt, orient === 'landscape');
      const u = { x: m, y: m + resTop, w: W - 2 * m, h: H - 2 * m - resTop - resBot };
      if (!o.tile.on && bind) {
        const edge = o.binding.edge === 'top' ? 'top' : (o.binding.edge === 'left') !== alt ? 'left' : 'right';
        if (edge === 'left') { u.x += bind; u.w -= bind; } else if (edge === 'right') u.w -= bind; else { u.y += bind; u.h -= bind; }
      }
      if (u.w < 20 || u.h < 20) throw new Error('여백이 너무 커서 내용을 놓을 자리가 없습니다');
      const cw = (u.w - (grid[0] - 1) * g) / grid[0], ch = (u.h - (grid[1] - 1) * g) / grid[1];
      if (cw < 10 || ch < 10) throw new Error('간격이 너무 커서 칸이 남지 않습니다');
      let metric = Math.min(...real.map(p => Math.min(cw / infos[p].dw, ch / infos[p].dh)));
      let tiles = null;
      if (o.tile.on) {
        const s = scaleOf(first, u.w, u.h), pw = W - 2 * m, ph = H - 2 * m;
        if (ovl >= Math.min(pw, ph) / 2) throw new Error('겹침 여백이 용지보다 너무 큽니다');
        tiles = tileCount(first.dw * s, first.dh * s, pw, ph, ovl);
        metric = -tiles.cols * tiles.rows + metric * 1e-3;
      }
      return { orient, W, H, grid, u, cw, ch, metric, tiles };
    };
    const cands = o.booklet.on ? ['landscape'] : o.orientation === 'auto' ? (pageLandscape ? ['landscape', 'portrait'] : ['portrait', 'landscape']) : [o.orientation];
    let best = null;
    for (const c of cands) { const e = evalOrient(c); if (!best || e.metric > best.metric + 1e-9) best = e; }
    const { W, H, grid, u, cw, ch } = best;
    const rot180 = duplex && !recto && (o.booklet.on ? o.booklet.flip : o.duplex.flip) === 'short' && !o.tile.on;
    const base = { W: r3(W), H: r3(H), orientation: best.orient, recto, rot180, usable: { x: r3(u.x), y: r3(u.y), w: r3(u.w), h: r3(u.h) } };

    if (o.tile.on) {            // ----- 타일: 쪽 하나를 배율대로 키워 용지 여러 장에 나눈다
      const info = first, s = scaleOf(info, u.w, u.h), sW = info.dw * s, sH = info.dh * s;
      const pw = W - 2 * m, ph = H - 2 * m, stx = pw - ovl, sty = ph - ovl;
      const { cols, rows } = best.tiles;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const px = cols === 1 ? m + (pw - sW) / 2 : m - c * stx, py = rows === 1 ? m + (ph - sH) / 2 : m - r * sty;
        const placed = { x: px, y: py, w: sW, h: sH };
        const vis = { x: m, y: m, w: pw, h: ph };
        sheets.push({ ...base, rot180: false, tile: { col: c, row: r, cols, rows, step: [r3(stx), r3(sty)], rect: vis },
          cells: [{ t: 0, src: unit.pages[0], blank: false, cell: vis, placed: { x: r3(px), y: r3(py), w: r3(sW), h: r3(sH) }, scale: r6(s), overflow: sW > pw + 0.01 || sH > ph + 0.01, matrix: placeMatrix(info, s, placed, H), border: null }] });
      }
      return;
    }
    const cells = [];
    for (let t = 0; t < cnt; t++) {
      const [col, row] = cellOrder(o.booklet.on ? 'rows' : o.nup.order, grid[0], grid[1], t);
      const cell = { x: u.x + col * (cw + g), y: u.y + row * (ch + g), w: cw, h: ch };
      const p = unit.pages[t];
      if (p == null) { cells.push({ t, src: null, blank: true, cell: roundRect(cell), placed: null, scale: null, overflow: false, matrix: null, border: null }); continue; }
      const info = infos[p], s = scaleOf(info, cw, ch), sw = info.dw * s, sh = info.dh * s;
      const placed = { x: cell.x + (cw - sw) / 2, y: cell.y + (ch - sh) / 2, w: sw, h: sh };
      const over = cnt === 1 ? (placed.x < -0.01 || placed.y < -0.01 || placed.x + sw > W + 0.01 || placed.y + sh > H + 0.01)
        : (sw > cw + 0.01 || sh > ch + 0.01);
      if (over) overflowCells++;
      const ix = Math.max(placed.x, cell.x), iy = Math.max(placed.y, cell.y);
      const bx = { x: ix, y: iy, w: Math.min(placed.x + sw, cell.x + cw) - ix, h: Math.min(placed.y + sh, cell.y + ch) - iy };
      cells.push({ t, src: p, blank: false, cell: roundRect(cell), placed: roundRect(placed), scale: r6(s), overflow: over, matrix: placeMatrix(info, s, placed, H), border: o.nup.border ? roundRect(bx) : null });
    }
    sheets.push({ ...base, tile: null, cells, blank: !real.length });
  });

  if (o.duplex.padBlank && sheets.length % 2 === 1) {
    const last = sheets[sheets.length - 1];
    sheets.push({ W: last.W, H: last.H, orientation: last.orientation, recto: false, rot180: false, usable: last.usable, tile: null, cells: [], blank: true });
  }
  if (sheetParity !== 'all') {
    const keep = sheets.filter((_, i) => (sheetParity === 'odd') === (i % 2 === 0));
    if (!keep.length) throw new Error('인쇄할 용지가 없습니다 (용지가 1장뿐이면 짝수번째 용지가 없습니다)');
    if (sheetReverse) keep.reverse();
    sheets.splice(0, sheets.length, ...keep);
  }
  sheets.forEach((s, i) => { s.index = i; s.blank = !!s.blank; });
  if (overflowCells) warnings.push(`용지(칸) 밖으로 잘리는 쪽 ${overflowCells}건`);
  return { total: sheets.length, selected: sel, sheets, warnings, settings: o };
}
const roundRect = r => ({ x: r3(r.x), y: r3(r.y), w: r3(r.w), h: r3(r.h) });

// ---------- 원본 열기 + 주석·양식 굽기 ----------
// embedPage 는 주석(양식 칸·메모·형광펜 등)을 가져오지 않는다. 그래서 사본을 만들기 전에 외형(AP)을 쪽 내용으로 굽는다.
// (앱 안에서 만든 메모·형광펜·글자는 D.currentBytes() 가 이미 쪽 내용으로 구워 둔 상태이므로 여기 대상이 아니다. 양식 칸·외부 프로그램이 넣은 주석이 대상)
const srcCache = new WeakMap();
export function openPrintSource(bytes, { annots = 'print' } = {}) {
  if (bytes && typeof bytes === 'object' && bytes.__printSource) return bytes;
  const hit = srcCache.get(bytes);
  if (hit && hit.annots === annots) return hit;
  const src = { __printSource: true, annots, bytes, doc: null, pages: null, infos: null, n: 0, baked: null, stats: null,
    ready: null, dispose() { src.doc = null; src.pages = null; src.baked = null; srcCache.delete(bytes); } };
  src.ready = (async () => {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    src.doc = doc; src.pages = doc.getPages(); src.n = src.pages.length;
    src.infos = src.pages.map(p => { const b = p.getCropBox(), g = geom(p); return { x0: b.x, y0: b.y, W: b.width, H: b.height, r: g.r, dw: g.dw, dh: g.dh }; });
    return src;
  })();
  srcCache.set(bytes, src);
  return src;
}
export const closePrintSource = src => { try { src.dispose(); } catch { /* 이미 닫힘 */ } };

async function bakeSource(src) {
  const { doc, pages } = src, ctx = doc.context;
  const st = { fields: 0, widgetsBaked: 0, annotsBaked: 0, skippedNoPrint: 0, skippedHidden: 0, skippedNoAp: 0, byType: {}, errors: [] };
  try {
    if (doc.catalog.lookup(PDFName.of('AcroForm')) instanceof PDFDict) {
      const form = doc.getForm(), fields = form.getFields();
      st.fields = fields.length;
      const txt = [];
      for (const f of fields) {
        try {
          if (typeof f.getText === 'function') txt.push(f.getText() || '');
          else if (typeof f.getSelected === 'function') txt.push([].concat(f.getSelected() || []).join(''));
        } catch { /* 값 읽기 불가 */ }
      }
      if (fields.length) form.updateFieldAppearances(await embedKR(doc, false, txt.join('') + '✓'));   // 외형이 없거나 고친 칸만 다시 그린다(core2 와 같은 방식)
    }
  } catch (e) { st.errors.push('양식 외형 갱신 실패: ' + e.message); }
  const flagsOf = d => { const f = d.lookup(PDFName.of('F')); return f instanceof PDFNumber ? f.asNumber() : 0; };
  const nums = a => a.asArray().map(x => ctx.lookup(x).asNumber());
  let key = 0;
  pages.forEach((page, pi) => {
    const annots = page.node.Annots();
    if (!annots) return;
    let wrapped = false;
    for (let i = 0; i < annots.size(); i++) {
      try {
        const d = annots.lookup(i, PDFDict);
        const sub = d.lookup(PDFName.of('Subtype')), type = sub instanceof PDFName ? sub.decodeText() : '';
        if (type === 'Link' || type === 'Popup') continue;
        const F = flagsOf(d);
        if (F & 2 || F & 32) { st.skippedHidden++; continue; }           // Hidden, NoView
        const widget = type === 'Widget';
        if (widget && !(F & 4)) { st.widgetsNoPrint = (st.widgetsNoPrint || 0) + 1; continue; }   // 화면 전용 칸(Print 깃발 없음)은 종이에 나오지 않는다
        if (!widget) {
          if (src.annots === 'none') continue;
          if (src.annots === 'print' && !(F & 4)) { st.skippedNoPrint++; continue; }   // 인쇄 표시(Print) 없는 주석은 인쇄하지 않는 것이 PDF 규칙
        }
        const ap = d.lookup(PDFName.of('AP'));
        let nRaw = ap instanceof PDFDict ? ap.get(PDFName.of('N')) : null, obj = nRaw ? ctx.lookup(nRaw) : null;
        if (obj && !(obj instanceof PDFStream) && obj instanceof PDFDict) {      // 상태별 외형(체크 칸·라디오): /AS 로 고른다
          const as = d.lookup(PDFName.of('AS'));
          nRaw = as instanceof PDFName ? obj.get(as) : null; obj = nRaw ? ctx.lookup(nRaw) : null;
        }
        if (!(obj instanceof PDFStream) || !(nRaw instanceof PDFRef)) { st.skippedNoAp++; continue; }
        const bb = obj.dict.lookup(PDFName.of('BBox')), rc = d.lookup(PDFName.of('Rect')), mx = obj.dict.lookup(PDFName.of('Matrix'));
        if (!(bb instanceof PDFArray) || !(rc instanceof PDFArray)) { st.skippedNoAp++; continue; }
        const B = nums(bb), R = nums(rc), M = mx instanceof PDFArray ? nums(mx) : [1, 0, 0, 1, 0, 0];
        const xs = [], ys = [];
        for (const [x, y] of [[B[0], B[1]], [B[2], B[1]], [B[0], B[3]], [B[2], B[3]]]) { xs.push(M[0] * x + M[2] * y + M[4]); ys.push(M[1] * x + M[3] * y + M[5]); }
        const tx0 = Math.min(...xs), tw = Math.max(...xs) - tx0, ty0 = Math.min(...ys), th = Math.max(...ys) - ty0;
        const rx0 = Math.min(R[0], R[2]), ry0 = Math.min(R[1], R[3]), rw = Math.abs(R[2] - R[0]), rh = Math.abs(R[3] - R[1]);
        if (tw < 1e-6 || th < 1e-6) { st.skippedNoAp++; continue; }
        const sx = rw / tw, sy = rh / th;       // PDF 32000-1 12.5.5: 변환한 BBox 가 Rect 에 꼭 맞도록 (Matrix 는 Do 가 따로 적용)
        if (!wrapped) { page.node.wrapContentStreams(ctx.register(ctx.stream('q')), ctx.register(ctx.stream('Q'))); wrapped = true; }
        const nm = PDFName.of('PrtAnn' + (key++));
        page.node.setXObject(nm, nRaw);
        page.pushOperators(pushGraphicsState(), concatTransformationMatrix(sx, 0, 0, sy, rx0 - tx0 * sx, ry0 - ty0 * sy), drawObject(nm), popGraphicsState());
        if (widget) st.widgetsBaked++; else { st.annotsBaked++; st.byType[type] = (st.byType[type] || 0) + 1; }
      } catch (e) { st.errors.push(`쪽 ${pi + 1} 주석 ${i}: ${e.message}`); }
    }
    page.node.delete(PDFName.of('Annots'));      // 사본으로 복사될 때 링크·양식 칸이 다른 쪽을 끌고 오지 않게
  });
  return st;
}

// ---------- 사본 생성 ----------
const fillTpl = (t, k, total, o) => String(t || '').replace(/\{n\}/g, String(k + o.headerFooter.start)).replace(/\{N\}/g, String(total)).replace(/\{date\}/g, todayStr()).replace(/\{name\}/g, o.headerFooter.name || '');
const WM_POS = { center: [0.5, 0.5], tl: [0.22, 0.12], tr: [0.78, 0.12], bl: [0.22, 0.88], br: [0.78, 0.88] };

export const isPrintCancelled = e => e?.name === 'PrintCancelled';
export async function buildPrintCopy(srcOrBytes, settings, { previewSheets = null, onProgress = null, isCancelled = null } = {}) {
  const chk = () => { if (isCancelled?.()) { const e = new Error('인쇄 사본 만들기를 취소했습니다'); e.name = 'PrintCancelled'; throw e; } };
  const o = normalizeSettings(settings);
  const src = openPrintSource(srcOrBytes, { annots: o.annots });
  await src.ready;
  const report = (phase, done = 0, total = 0) => { try { onProgress?.({ phase, done, total }); } catch { /* 진행 표시 오류는 무시 */ } };
  const map = planLayout(src.infos, o);
  if (isDefaultSettings(o)) return { bytes: src.bytes, map, identity: true, generated: map.sheets.map(s => s.index), stats: null };   // 모두 기본값: 원본 그대로
  if (!src.baked) { report('주석·양식 굽기'); await tick(); src.baked = bakeSource(src); }
  const stats = await src.baked;
  chk();
  const gen = previewSheets ? [...new Set(previewSheets)].filter(i => Number.isInteger(i) && i >= 0 && i < map.total) : map.sheets.map(s => s.index);
  const partial = !!previewSheets;
  const out = await PDFDocument.create({ updateMetadata: false });
  // 필요한 원본 쪽만 한 번에 가져온다(글꼴·그림은 한 벌만 복사됨)
  const need = [...new Set(gen.flatMap(i => map.sheets[i].cells.filter(c => c.src != null).map(c => c.src)))].sort((a, b) => a - b);
  report('원본 쪽 가져오기', 0, need.length); await tick();
  const bbs = need.map(i => { const f = src.infos[i]; return { left: f.x0, bottom: f.y0, right: f.x0 + f.W, top: f.y0 + f.H }; });
  chk();
  const emb = need.length ? await out.embedPages(need.map(i => src.pages[i]), bbs) : [];
  const embOf = new Map(need.map((i, k) => [i, emb[k]]));
  // 글꼴: 머리글·바닥글 글자, 워터마크 글자
  const slots = hfSlots(o.headerFooter);
  let hfFont = null, wmFont = null, stdFont = null;
  if (slots.length) {
    let all = '';
    for (const i of gen) { const sh = map.sheets[i]; if (sh.blank) continue; for (const s of slots) all += fillTpl(s.tpl, i, map.total, o); }
    hfFont = await embedKR(out, false, all || ' ');
  }
  if (o.watermark.on && o.watermark.text) wmFont = await embedKR(out, true, o.watermark.text);
  if (o.tile.on && o.tile.marks) stdFont = await out.embedFont(StandardFonts.Helvetica);
  const bw = hex(o.nup.borderColor), wcol = hex(o.watermark.color), hcol = hex(o.headerFooter.color);
  let done = 0;
  for (const i of gen) {
    chk();
    const sh = map.sheets[i], page = out.addPage([sh.W, sh.H]);
    if (sh.rot180) page.pushOperators(pushGraphicsState(), concatTransformationMatrix(-1, 0, 0, -1, sh.W, sh.H));
    const drawWm = () => {
      const w = o.watermark; if (!wmFont) return;
      const tw = wmFont.widthOfTextAtSize(w.text, w.size), th = w.angle * Math.PI / 180, c = Math.cos(th), s = Math.sin(th);
      const centers = [];
      if (w.position === 'tile') {
        const sx = tw * 1.5 + 30, sy = w.size * 3 + 40; let row = 0;
        for (let y = sy / 2; y < sh.H + sy; y += sy, row++) for (let x = row % 2 ? sx / 2 : 0; x < sh.W + sx; x += sx) centers.push([x - sx / 4, sh.H - (y - sy / 4)]);
      } else { const [fx, fy] = WM_POS[w.position]; centers.push([sh.W * fx, sh.H * (1 - fy)]); }
      for (const [cx, cy] of centers) page.drawText(w.text, { x: cx - (tw / 2) * c + (w.size * 0.35) * s, y: cy - (tw / 2) * s - (w.size * 0.35) * c, size: w.size, font: wmFont, color: wcol, opacity: w.opacity, rotate: degrees(w.angle) });
    };
    if (!sh.blank && o.watermark.under) drawWm();
    for (const c of sh.cells) {
      if (c.src == null) continue;
      const e = embOf.get(c.src), key = PDFName.of('PrtPg' + c.src + '_' + c.t);
      page.node.setXObject(key, e.ref);
      const r = c.cell, yUp = sh.H - r.y - r.h;
      page.pushOperators(pushGraphicsState(), rectangle(r.x, yUp, r.w, r.h), clip(), endPath(),    // 칸(타일은 인쇄 영역) 밖으로 나간 부분은 잘림
        concatTransformationMatrix(...c.matrix), drawObject(key), popGraphicsState());
      if (c.border) page.drawRectangle({ x: c.border.x, y: sh.H - c.border.y - c.border.h, width: c.border.w, height: c.border.h, borderWidth: o.nup.borderWidth, borderColor: bw });
    }
    if (!sh.blank && !o.watermark.under) drawWm();
    if (hfFont && !sh.blank) {
      const hf = o.headerFooter;
      for (const s of slots) {
        const text = fillTpl(s.tpl, i, map.total, o), w = hfFont.widthOfTextAtSize(text, hf.size);
        const dx = s.a === 'l' ? hf.margin : s.a === 'c' ? (sh.W - w) / 2 : sh.W - hf.margin - w;
        const dy = s.kind === 'header' ? hf.margin + hf.size * 0.8 : sh.H - hf.margin;      // core2.addHeaderFooter 와 같은 자리(왼쪽 위 원점 기준)
        page.drawText(text, { x: dx, y: sh.H - dy, size: hf.size, font: hfFont, color: hcol });
      }
    }
    if (sh.tile && o.tile.marks && stdFont) {
      const t = sh.tile.rect, len = 8, col = rgb(0.35, 0.35, 0.35), top = sh.H - t.y, bot = sh.H - t.y - t.h, lx = t.x, rx = t.x + t.w;
      for (const [x, y] of [[lx, top], [rx, top], [lx, bot], [rx, bot]]) {
        page.drawLine({ start: { x: x - len, y }, end: { x: x + len, y }, thickness: 0.4, color: col });
        page.drawLine({ start: { x, y: y - len }, end: { x, y: y + len }, thickness: 0.4, color: col });
      }
      page.drawText(`${sh.tile.row + 1}-${sh.tile.col + 1} / ${sh.tile.rows}x${sh.tile.cols}`, { x: lx + 10, y: top - 11, size: 7, font: stdFont, color: col });
    }
    if (sh.rot180) page.pushOperators(popGraphicsState());
    if (++done % 25 === 0) { report('용지 만들기', done, gen.length); await tick(); }
  }
  out.setTitle(((o.name || '') + ' (인쇄용)').trim()); out.setProducer('PDF 공작소 인쇄 사본'); out.setCreator('PDF 공작소');
  chk();
  report('저장', gen.length, gen.length); await tick();
  chk();
  const bytes = partial ? await out.save({ updateFieldAppearances: false }) : await finalizeSave(out);
  map.generated = gen;
  return { bytes, map, identity: false, generated: gen, stats };
}
