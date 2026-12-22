// PDF 나누기 확장: 6가지 방식 + 가위 미리보기 + 파일 이름 규칙 (© 2026 GLORY KIM)
// 위쪽 「계산 함수」는 화면과 상관없는 순수 함수라 node 로 시험한다. 아래쪽 splitDialog 가 새 대화상자(진입점).
// 계획은 항상 groups = [[쪽 번호(0부터)...], ...] 형태. 쪽 번호는 D.currentBytes() 를 다시 연 문서 기준이다.

export const MAX_TRIES = 8;          // 용량 분할: 묶음 하나당 저장 시도 상한

export const ONE_FILE = '파일이 1개뿐이라 나눌 것이 없습니다';
const fail = error => ({ ok: false, error });
const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);

// ======================== 계산 함수 (순수) ========================

// 한 쪽씩
export function planOne(n) {
  if (!(n >= 1)) return fail('쪽이 없습니다');
  return { ok: true, groups: range(0, n).map(i => [i]), notes: [] };
}

// 고정 쪽수: k쪽마다 (마지막 묶음은 남는 쪽)
export function planFixed(n, k) {
  if (!Number.isInteger(k)) return fail('쪽 수는 정수로 입력해 주세요');
  if (k < 1) return fail('쪽 수는 1 이상이어야 합니다');
  const groups = [];
  for (let i = 0; i < n; i += k) groups.push(range(i, Math.min(n, i + k)));
  const notes = [];
  if (k >= n) notes.push(ONE_FILE);
  return { ok: true, groups, notes };
}

// 균등 분할: 파일 K개, 남는 쪽은 앞 파일부터 1쪽씩
export function planEven(n, k) {
  if (!Number.isInteger(k)) return fail('파일 개수는 정수로 입력해 주세요');
  if (k < 1) return fail('파일 개수는 1 이상이어야 합니다');
  if (k > n) return fail(`파일 개수(${k})가 문서 쪽 수(${n})보다 많습니다. ${n} 이하로 입력해 주세요`);
  const base = Math.floor(n / k), extra = n % k, groups = [];
  let at = 0;
  for (let i = 0; i < k; i++) { const len = base + (i < extra ? 1 : 0); groups.push(range(at, at + len)); at += len; }
  return { ok: true, groups, notes: [] };
}

// 범위 지정: "1-3, 4-6, 7-" → 묶음마다 연속한 쪽. 겹치면 막는다. 어느 범위에도 없는 쪽은 skip(저장하지 않음)
export function planRange(n, text) {
  const s = String(text ?? '').trim();
  if (!s) return fail('나눌 범위를 입력해 주세요 (예: 1-3, 4-6, 7-)');
  const parts = s.split(/[,;\n，]+/).map(x => x.trim()).filter(Boolean);
  if (!parts.length) return fail('나눌 범위를 입력해 주세요 (예: 1-3, 4-6, 7-)');
  const items = [];
  for (const part of parts) {
    const m = part.match(/^(\d*)\s*[-~–]\s*(\d*)$/);
    let a, b;
    if (m) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : n; }
    else if (/^\d+$/.test(part)) { a = b = +part; }
    else return fail(`범위를 확인해 주세요: ${part} (한 묶음은 연속한 쪽이며 쉼표로 구분합니다)`);
    if (a > b) [a, b] = [b, a];
    if (a < 1 || b > n) return fail(`범위가 문서 쪽 수(1~${n})를 벗어났습니다: ${part}`);
    items.push({ a, b, part });
  }
  const sorted = [...items].sort((x, y) => x.a - y.a || x.b - y.b);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].a <= sorted[i - 1].b) return fail(`범위가 겹칩니다: ${sorted[i - 1].part} 와 ${sorted[i].part}. 한 쪽은 한 파일에만 넣을 수 있습니다`);
  }
  const covered = new Set();
  items.forEach(it => { for (let p = it.a; p <= it.b; p++) covered.add(p - 1); });
  const skip = range(0, n).filter(p => !covered.has(p));
  const notes = skip.length ? [`범위에 없는 ${skip.length}쪽은 저장하지 않습니다 (회색으로 표시)`] : [];
  // 파일 번호가 화면에 보이는 위치 순서와 같도록 쪽 순서로 정렬해 돌려준다
  return { ok: true, groups: sorted.map(it => range(it.a - 1, it.b)), skip, notes };
}

// 책갈피 기준. entries = [{title, depth(1부터), page(0부터|null), order}] (문서 순서)
// 처리 규칙: ①이름 목적지·②배열 목적지는 resolveOutline 이 쪽 번호로 바꿔 넘긴다 ③목적지 없음(쪽 null·범위 밖)은 건너뛰고 건수 안내
//  ④같은 쪽 책갈피 여럿은 자르는 자리 하나, 파일 제목은 문서 순서상 첫 책갈피 ⑤순서가 뒤바뀐 책갈피는 쪽 순서로 정렬하고 건수 안내
//  ⑥첫 책갈피 앞 쪽은 「앞부분」 파일
export function planBookmarks(n, entries, depth) {
  if (!Array.isArray(entries) || !entries.length) return fail('이 문서에는 책갈피(목차)가 없습니다');
  if (!Number.isInteger(depth) || depth < 1) return fail('책갈피 깊이를 골라 주세요');
  const pick = entries.filter(e => e.depth <= depth);
  if (!pick.length) return fail('이 깊이에는 책갈피가 없습니다');
  const valid = pick.filter(e => Number.isInteger(e.page) && e.page >= 0 && e.page < n);
  const noDest = pick.length - valid.length;
  if (!valid.length) return fail('쓸 수 있는 책갈피가 없습니다 (모두 이동할 쪽이 없습니다)');
  let reversed = 0;
  for (let i = 1; i < valid.length; i++) if (valid[i].page < valid[i - 1].page) reversed++;
  const sorted = valid.map((e, i) => ({ e, i })).sort((x, y) => x.e.page - y.e.page || x.i - y.i).map(x => x.e);
  const starts = [], titles = [];
  for (const e of sorted) {
    if (starts.length && starts[starts.length - 1] === e.page) continue;      // 같은 쪽: 첫 책갈피 제목만 쓴다
    starts.push(e.page); titles.push(e.title);
  }
  const sameCount = sorted.length - starts.length;
  const groups = [], gt = [];
  if (starts[0] > 0) { groups.push(range(0, starts[0])); gt.push('앞부분'); }
  starts.forEach((s, i) => { groups.push(range(s, i + 1 < starts.length ? starts[i + 1] : n)); gt.push(titles[i]); });
  const notes = [];
  if (starts[0] > 0) notes.push(`첫 책갈피(${starts[0] + 1}쪽) 앞의 ${starts[0]}쪽은 「앞부분」 파일로 만듭니다`);
  if (noDest) notes.push(`이동할 쪽이 없는 책갈피 ${noDest}개는 건너뜁니다`);
  if (sameCount) notes.push(`같은 쪽에 있는 책갈피 ${sameCount}개는 자르는 자리를 하나로 합쳤습니다 (파일 제목은 먼저 나온 책갈피)`);
  if (reversed) notes.push(`쪽 순서가 뒤바뀐 책갈피 ${reversed}곳은 쪽 순서대로 정렬했습니다`);
  return { ok: true, groups, titles: gt, starts, notes, counts: { noDest, sameCount, reversed } };
}

// 최대 용량 기준: 쪽을 이어 붙이다 한도를 넘기 직전에서 끊는다.
//  est[i] = 쪽 i 의 추정 바이트, measure(group) = 실제로 저장해 본 바이트 수(async).
//  추정으로 묶음 크기를 정하고 실측해서 넘으면 쪽 수를 줄여 다시 저장한다(묶음당 최대 MAX_TRIES회, 마지막 시도는 한 쪽).
//  쪽 하나가 한도를 넘으면 단독 파일로 두고 oversize 에 담는다.
export async function planBySize(n, maxBytes, est, measure, opts = {}) {
  const { maxTries = MAX_TRIES, overhead = 0, onProgress, onAccept } = opts;
  if (!(maxBytes > 0) || !Number.isFinite(maxBytes)) return fail('최대 용량(MB)을 0보다 크게 입력해 주세요');
  if (!(n >= 1)) return fail('쪽이 없습니다');
  const groups = [], sizes = [], oversize = [], tries = [];
  let start = 0, saves = 0;
  while (start < n) {
    let c = 1, acc = overhead + (est[start] || 0);
    while (start + c < n && acc + (est[start + c] || 0) <= maxBytes) { acc += est[start + c] || 0; c++; }
    let t = 0, size;
    for (;;) {
      size = await measure(range(start, start + c));
      t++; saves++;
      if (size <= maxBytes || c === 1) break;
      c = t >= maxTries - 1 ? 1 : Math.max(1, Math.min(c - 1, Math.floor(c * maxBytes / size)));
    }
    const g = range(start, start + c);
    groups.push(g); sizes.push(size); tries.push(t);
    if (size > maxBytes) oversize.push(groups.length - 1);
    onAccept?.(g, size);
    start += c;
    onProgress?.(start, n, saves);
  }
  const notes = [];
  if (oversize.length) notes.push(`쪽 하나가 한도를 넘는 ${oversize.length}개 파일은 단독 파일로 두었습니다 (${oversize.map(i => rangeText(groups[i])).join(', ')})`);
  return { ok: true, groups, sizes, oversize, saves, tries, notes };
}

// 쪽 무게(weights) → 추정 바이트(합이 파일 크기와 같도록 보정)
export function scaleWeights(weights, total) {
  const n = weights.length, sum = weights.reduce((a, b) => a + b, 0);
  if (!n) return [];
  return weights.map(w => (sum > 0 ? Math.max(1, w * total / sum) : total / n));
}
export const estimateGroup = (est, g) => g.reduce((a, p) => a + (est[p] || 0), 0);

// 틈(자르는 자리) 계산. 자르는 자리 i = 쪽 i-1 과 쪽 i 사이(1 ≤ i ≤ n-1)
export function cutsFromGroups(groups, n) {
  const owner = new Int32Array(n).fill(-1);
  groups.forEach((g, gi) => g.forEach(p => { owner[p] = gi; }));
  const cuts = new Set();
  for (let i = 1; i < n; i++) if (owner[i - 1] !== owner[i]) cuts.add(i);
  return cuts;
}
export function groupsFromCuts(cuts, n, skip = new Set()) {
  const groups = [];
  let cur = [];
  for (let p = 0; p < n; p++) {
    if (p > 0 && cuts.has(p)) { if (cur.length) groups.push(cur); cur = []; }
    if (!skip.has(p)) cur.push(p);
  }
  if (cur.length) groups.push(cur);
  return groups;
}
export function toggleCut(groups, n, at, skip = new Set()) {
  if (!(at >= 1 && at <= n - 1)) return groups;
  const cuts = cutsFromGroups(groups, n);
  if (cuts.has(at)) cuts.delete(at); else cuts.add(at);
  return groupsFromCuts(cuts, n, skip);
}

// 계획 검증: 쪽 중복·누락·범위 밖·빈 묶음. skip 은 저장하지 않기로 한 쪽.
export function validateGroups(groups, n, { skip = [] } = {}) {
  const sk = new Set(skip), seen = new Uint8Array(n);
  let dup = 0, bad = 0, empty = 0;
  for (const g of groups) {
    if (!g.length) empty++;
    for (const p of g) { if (!Number.isInteger(p) || p < 0 || p >= n) bad++; else if (seen[p]) dup++; else seen[p] = 1; }
  }
  let missing = 0;
  for (let p = 0; p < n; p++) if (!seen[p] && !sk.has(p)) missing++;
  const total = groups.reduce((a, g) => a + g.length, 0);
  const ok = !dup && !bad && !empty && !missing && groups.length > 0;
  return { ok, total, dup, bad, empty, missing, error: ok ? '' : `쪽 구성이 맞지 않습니다 (중복 ${dup}, 누락 ${missing}, 범위 밖 ${bad}, 빈 묶음 ${empty})` };
}

export function rangeText(g) {
  if (!g.length) return '';
  let contiguous = true;
  for (let i = 1; i < g.length; i++) if (g[i] !== g[i - 1] + 1) { contiguous = false; break; }
  return contiguous ? (g.length === 1 ? `${g[0] + 1}쪽` : `${g[0] + 1}-${g[g.length - 1] + 1}쪽`) : g.map(p => p + 1).join(', ') + '쪽';
}

// 파일 이름: 금지 문자 치환, 끝의 점·공백 제거, 윈도 예약어 피하기, 길이 제한
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export function sanitizeName(s, max = 80) {
  let t = String(s ?? '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/\s+/g, ' ').trim();
  t = [...t].slice(0, max).join('').replace(/[. ]+$/g, '').trim();
  if (RESERVED.test(t)) t = '_' + t;
  return t;
}
// rule: 'default' = {원본}_{01}(1-3쪽).pdf (현행) · 'seq' = {원본}_{01}.pdf · 'title' = {원본}_{책갈피 제목}.pdf (제목이 없으면 연번)
// 같은 이름(대소문자 무시)이 나오면 뒤에 _2, _3 을 붙인다.
export function makeFileNames(base, groups, { rule = 'default', titles = [] } = {}) {
  const b = sanitizeName(base, 100) || '문서';
  const used = new Set();
  return groups.map((g, i) => {
    const nn = String(i + 1).padStart(2, '0');
    let stem;
    if (rule === 'title' && sanitizeName(titles[i], 60)) stem = `${b}_${sanitizeName(titles[i], 60)}`;
    else if (rule === 'default') stem = `${b}_${nn}(${g.length === 1 ? `${g[0] + 1}쪽` : `${g[0] + 1}-${g[g.length - 1] + 1}쪽`})`;
    else stem = `${b}_${nn}`;
    let name = stem + '.pdf', k = 2;
    while (used.has(name.toLowerCase())) name = `${stem}_${k++}.pdf`;
    used.add(name.toLowerCase());
    return name;
  });
}

// pdf.js 책갈피 → [{title, depth, page|null, order}] (문서 순서). 이름 목적지·배열 목적지를 쪽 번호로 바꾼다
export async function resolveOutline(pdf) {
  const out = await pdf.getOutline();
  if (!out?.length) return [];
  const entries = [];
  let order = 0;
  const toPage = async dest => {
    try {
      let d = dest;
      if (typeof d === 'string') d = await pdf.getDestination(d);
      if (!Array.isArray(d) || !d.length) return null;
      return Number.isInteger(d[0]) ? d[0] : await pdf.getPageIndex(d[0]);
    } catch { return null; }
  };
  const walk = async (items, depth) => {
    for (const it of items) {
      const e = { title: String(it.title ?? '').trim() || '(제목 없음)', depth, page: await toPage(it.dest), order: order++ };
      entries.push(e);
      if (it.items?.length) await walk(it.items, depth + 1);
    }
  };
  await walk(out, 1);
  return entries;
}

// ======================== 대화상자 ========================
const SCISSORS = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12"/></svg>';

function ensureCss() {
  if (document.querySelector('link[href$="css/split.css"]')) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = new URL('css/split.css', document.baseURI).href;
  document.head.append(l);
}

// 진입점: await splitDialog() → {close, state(), groups(), names()} (연결 쪽은 반환값을 안 써도 된다)
export async function splitDialog() {
  const ST = await import('./state.js');
  const { S, h, toast, busy, modal, download, baseName, fmtSize } = ST;
  const T = await import('./tools.js');
  const D = await import('./doc.js');
  const core = await import('./pdfcore.js');
  const c2 = await import('./core2.js');
  if (!await T.needDoc()) return null;
  ensureCss();

  let bytes, pdf;
  const b0 = busy('문서를 여는 중…');
  try { bytes = await D.currentBytes(); pdf = await D.openPdfjs(bytes); }
  catch (e) { T.err(e); return null; }
  finally { b0.close(); }
  const n = pdf.numPages;
  const base = baseName(S.name);

  let est = null;
  try { const wt = await c2.pageWeights(bytes); est = scaleWeights(wt.weights, wt.total); } catch (e) { console.warn('쪽 무게 추정 실패', e); }
  let splitter = null;
  const getSplitter = async () => splitter || (splitter = await c2.openSplitter(bytes));

  // ----- 상태 -----
  const st = {
    mode: 'fixed', groups: [range(0, n)], skip: new Set(), titleByStart: new Map(), notes: [], error: '', pending: false,
    limit: 0, sizeStats: null, outline: null, manual: false,
  };
  const actual = new Map();         // 묶음 → 실측 바이트 수(용량 분할 결과)
  const keep = new Map();           // 묶음 → 실측 때 만든 파일(저장 때 재사용)
  const key = g => g.join(',');

  // ----- 설정 위젯 -----
  const MODES = [['fixed', 'N쪽마다 (고정 쪽수)'], ['range', '범위로 (예: 1-3, 4-6, 7-)'], ['even', '균등하게 (파일 K개)'], ['bookmark', '책갈피 기준'], ['size', '최대 용량 기준'], ['one', '한 쪽씩']];
  const modeSel = h('select', { class: 'inp', 'aria-label': '나누는 방식' }, MODES.map(([v, t]) => h('option', { value: v }, t)));
  const manualOpt = h('option', { value: 'manual', hidden: true }, '직접 자르기 (가위로 편집함)');
  modeSel.append(manualOpt);
  const fixedIn = h('input', { class: 'inp', type: 'number', min: 1, step: 1, value: Math.max(1, Math.ceil(n / 2)), 'aria-label': '쪽 수' });
  const rangeIn = h('input', { class: 'inp', placeholder: '1-3, 4-6, 7-', 'aria-label': '범위' });
  const evenIn = h('input', { class: 'inp', type: 'number', min: 1, max: n, step: 1, value: Math.min(2, n), 'aria-label': '파일 개수' });
  const depthSel = h('select', { class: 'inp', 'aria-label': '책갈피 깊이' });
  const mbDefault = Math.max(0.1, +(bytes.length / 1048576 / 3).toFixed(1));
  const sizeIn = h('input', { class: 'inp', type: 'number', min: 0.01, step: 0.1, value: mbDefault, 'aria-label': '최대 용량(MB)' });
  const sizeBtn = h('button', { class: 'btn small', type: 'button', onclick: () => runSize() }, '나누기 계산');
  const ruleSel = h('select', { class: 'inp', 'aria-label': '파일 이름 규칙' },
    h('option', { value: 'default' }, `기본: ${base}_01(1-3쪽)`), h('option', { value: 'seq' }, `연번만: ${base}_01`), h('option', { value: 'title' }, `책갈피 제목: ${base}_제목`));
  const lab = (t, ...c) => h('div', { class: 'sp-row' }, h('label', { class: 'sp-lab' }, t), h('div', { class: 'sp-in' }, c));
  const rows = {
    fixed: lab('한 파일에 들어갈 쪽 수', fixedIn),
    range: lab('범위 (쉼표로 구분)', rangeIn),
    even: lab('만들 파일 개수', evenIn),
    bookmark: lab('책갈피 깊이', depthSel, h('span', { class: 'muted small' }, '고른 깊이까지의 책갈피 자리에서 자릅니다')),
    size: lab('파일 하나의 최대 용량 (MB)', sizeIn, sizeBtn),
  };
  const msg = h('div', { class: 'sp-msg', role: 'status', 'aria-live': 'polite' });
  const sum = h('div', { class: 'sp-sum' });
  const view = h('div', { class: 'sp-view', tabindex: 0, 'aria-label': '쪽 미리보기' });
  const root = h('div', { class: 'sp-root' },
    h('p', { class: 'muted sp-intro' }, `전체 ${n}쪽을 여러 파일로 나눠 ZIP 하나로 저장합니다. 쪽 사이의 틈(가위)을 누르면 자르는 자리를 넣거나 뺄 수 있습니다.`),
    lab('나누는 방식', modeSel), ...Object.values(rows), lab('파일 이름', ruleSel), msg, sum, view);

  // ----- 쪽 칸 · 틈 (한 번 만들고 옮겨 쓴다: 썸네일 유지) -----
  const cells = [], gaps = [];
  for (let p = 0; p < n; p++) {
    cells.push(h('div', { class: 'sp-pg', 'data-p': p }, h('div', { class: 'sp-th' }), h('span', { class: 'sp-n' }, String(p + 1))));
    if (p > 0) gaps[p] = h('button', { class: 'sp-gap', type: 'button', 'data-at': p, title: `${p}쪽과 ${p + 1}쪽 사이를 자릅니다`, 'aria-label': `${p}쪽과 ${p + 1}쪽 사이 자르기`, onclick: () => toggle(p), html: SCISSORS });
  }
  let alive = true;
  const obs = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { obs.unobserve(e.target); thumbQueue(e.target); } }), { root: view, rootMargin: '200px' });
  cells.forEach(c => obs.observe(c));
  let chain = Promise.resolve();
  const thumbQueue = cell => { chain = chain.then(async () => {
    if (!alive) return;
    try {
      const p = +cell.dataset.p, page = await pdf.getPage(p + 1), w = page.getViewport({ scale: 1 }).width;
      const cv = await core.renderCanvas(pdf, p + 1, 120 / w);
      if (alive) cell.querySelector('.sp-th').replaceChildren(cv);
    } catch { /* 닫히는 중이거나 그리기 실패: 번호만 둔다 */ }
  }); };

  const sizeLabel = g => {
    const a = actual.get(key(g));
    if (a != null) return { text: fmtSize(a), bytes: a, real: true };
    if (est) { const e = estimateGroup(est, g); return { text: '약 ' + fmtSize(Math.round(e)), bytes: e, real: false }; }
    return { text: '', bytes: 0, real: false };
  };
  const rule = () => (ruleSel.value === 'title' && !st.titleByStart.size ? 'seq' : ruleSel.value);
  const names = () => makeFileNames(base, st.groups, { rule: rule(), titles: st.groups.map(g => st.titleByStart.get(g[0])) });

  function render() {
    const ok = !st.error && !st.pending;
    const nm = ok ? names() : [];
    const owner = new Int32Array(n).fill(-1);
    st.groups.forEach((g, gi) => g.forEach(p => { owner[p] = gi; }));
    const frag = document.createDocumentFragment();
    let bundle = null, pagesBox = null, prevOwner = null;
    const flags = [];
    for (let p = 0; p < n; p++) {
      const o = owner[p];
      if (!bundle || o !== prevOwner) {
        const isSkip = o < 0 || !ok;
        const g = o >= 0 ? st.groups[o] : null;
        if (bundle && ok && p > 0 && o >= 0 && prevOwner >= 0) { gaps[p].className = 'sp-cut'; gaps[p].replaceChildren(); gaps[p].innerHTML = SCISSORS + '<span>여기서 나뉩니다 · 누르면 합칩니다</span>'; gaps[p].title = `${p}쪽과 ${p + 1}쪽 사이의 자르는 자리를 뺍니다`; gaps[p].disabled = false; frag.append(gaps[p]); }
        else if (bundle) frag.append(h('div', { class: 'sp-div' }));
        const head = h('div', { class: 'sp-bh' });
        if (!isSkip) {
          const sl = sizeLabel(g);
          const over = st.limit && sl.bytes > st.limit;
          head.append(h('span', { class: 'sp-no' }, String(o + 1)), h('b', { class: 'sp-name', title: nm[o] }, nm[o]), h('span', { class: 'sp-cnt' }, `${g.length}쪽 (${rangeText(g)})`), h('span', { class: 'sp-size' + (over ? ' over' : ''), title: over ? '최대 용량을 넘습니다' : '' }, sl.text + (over ? ' · 한도 초과' : '')));
        } else head.append(h('span', { class: 'sp-skiptxt' }, ok ? '저장하지 않는 쪽 (범위에 없음)' : '나누기 계획이 아직 없습니다'));
        pagesBox = h('div', { class: 'sp-pages' });
        bundle = h('section', { class: 'sp-bundle' + (isSkip ? ' skip' : ''), 'data-g': isSkip ? '' : o }, head, pagesBox);
        frag.append(bundle);
        prevOwner = o;
      } else if (ok && o >= 0) {
        gaps[p].className = 'sp-gap'; gaps[p].innerHTML = SCISSORS; gaps[p].title = `${p}쪽과 ${p + 1}쪽 사이를 자릅니다`; gaps[p].disabled = false;
        pagesBox.append(gaps[p]);
      }
      pagesBox.append(cells[p]);
    }
    view.replaceChildren(frag);
    view.dataset.groups = JSON.stringify(st.groups.map(g => [g[0], g[g.length - 1], g.length]));
    view.dataset.state = st.error ? 'error' : st.pending ? 'pending' : 'ok';
    const skipN = [...st.skip].length;
    sum.textContent = ok ? `전체 ${n}쪽 → ${st.groups.length}개 파일${skipN ? ` (저장하지 않는 쪽 ${skipN}개)` : ''}` : '';
    const notes1 = ok && st.groups.length < 2 && !skipN && !st.notes.includes(ONE_FILE) ? [...st.notes, ONE_FILE] : st.notes;
    msg.replaceChildren(...(st.error ? [h('div', { class: 'sp-err' }, st.error)] : []), ...notes1.map(t => h('div', { class: 'sp-note' }, t)));
    ruleSel.querySelector('option[value="title"]').disabled = !st.titleByStart.size;
    if (ruleSel.value === 'title' && !st.titleByStart.size) ruleSel.value = 'default';
    manualOpt.hidden = !st.manual;
    modeSel.value = st.manual ? 'manual' : st.mode;
    for (const [k, r] of Object.entries(rows)) r.hidden = st.manual || k !== st.mode;
    const sb = m?.buttons?.['나누어 저장'];
    if (sb) sb.disabled = !ok || (st.groups.length < 2 && !skipN);
  }

  function apply(r) {
    st.manual = false;
    actual.clear(); keep.clear(); st.limit = 0; st.sizeStats = null;
    if (!r.ok) { st.error = r.error; st.pending = false; st.groups = [range(0, n)]; st.skip = new Set(); st.titleByStart = new Map(); st.notes = []; return; }
    st.error = ''; st.pending = false; st.groups = r.groups; st.skip = new Set(r.skip || []); st.notes = r.notes || [];
    st.titleByStart = new Map();
    if (r.titles) r.groups.forEach((g, i) => { if (r.titles[i]) st.titleByStart.set(g[0], r.titles[i]); });
  }
  const pend = text => { st.error = ''; st.pending = true; st.groups = [range(0, n)]; st.skip = new Set(); st.titleByStart = new Map(); st.notes = [text]; st.manual = false; };

  async function recompute() {
    const mode = modeSel.value === 'manual' ? st.mode : modeSel.value;
    st.mode = mode;
    if (mode === 'fixed') apply(planFixed(n, fixedIn.value.trim() === '' ? NaN : Number(fixedIn.value)));
    else if (mode === 'range') apply(planRange(n, rangeIn.value));
    else if (mode === 'even') apply(planEven(n, evenIn.value.trim() === '' ? NaN : Number(evenIn.value)));
    else if (mode === 'one') apply(planOne(n));
    else if (mode === 'bookmark') {
      if (!st.outline) {
        const bz = busy('책갈피를 읽는 중…');
        try { st.outline = await resolveOutline(pdf); } catch (e) { console.warn(e); st.outline = []; } finally { bz.close(); }
        const maxD = st.outline.reduce((a, e) => Math.max(a, e.depth), 0);
        depthSel.replaceChildren(...range(1, maxD + 1).map(d => h('option', { value: d }, d === 1 ? '1단계 (최상위)' : `${d}단계까지`)));
      }
      apply(planBookmarks(n, st.outline, +depthSel.value || 1));
    } else if (mode === 'size') {
      const mb = Number(sizeIn.value);
      if (!(mb > 0)) apply(fail('최대 용량(MB)을 0보다 크게 입력해 주세요'));
      else { apply({ ok: true, groups: [range(0, n)] }); pend('「나누기 계산」을 누르면 한도에 맞춰 나눕니다. 용량은 실제로 저장해 보고 확인하므로 몇 초 걸릴 수 있습니다.'); }
    }
    render();
  }
  let timer = 0;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(recompute, 150); };

  async function runSize() {
    const mb = Number(sizeIn.value);
    if (!(mb > 0)) { apply(fail('최대 용량(MB)을 0보다 크게 입력해 주세요')); render(); return; }
    const limit = Math.round(mb * 1048576);
    const bz = busy('용량에 맞춰 나누는 중…', { cancellable: true });
    let last = null;
    try {
      const sp = await getSplitter();
      const t0 = performance.now();
      const nk = new Map(), na = new Map();
      const r = await planBySize(n, limit, est || new Array(n).fill(limit / 4), async g => {
        if (bz.cancelled) throw new Error('__cancel__');
        const u = await sp.save(g);
        last = { k: key(g), u };
        return u.length;
      }, {
        onAccept: (g, size) => { nk.set(last.k, last.u); na.set(last.k, size); },
        onProgress: (done, tot, saves) => bz.set(`${done} / ${tot}쪽 확인 · 저장 시도 ${saves}회`, done / tot),
      });
      if (bz.cancelled) throw new Error('__cancel__');
      const ms = performance.now() - t0;
      apply(r);
      nk.forEach((v, k) => keep.set(k, v)); na.forEach((v, k) => actual.set(k, v));
      st.limit = limit; st.sizeStats = { saves: r.saves, ms, oversize: r.oversize.length, tries: r.tries };
      console.info(`[PDF 나누기] 용량 분할 저장 시도 ${r.saves}회 · ${(ms / 1000).toFixed(1)}초`);
      st.notes = [`한도에 맞춰 ${r.groups.length}개로 나눴습니다`, ...r.notes];
      render();
    } catch (e) {
      if (e.message === '__cancel__') toast('계산을 취소했습니다');
      else T.err(e);
    } finally { bz.close(); }
  }

  function toggle(p) {
    if (st.error || st.pending) return;
    st.groups = toggleCut(st.groups, n, p, st.skip);
    st.manual = true; st.notes = [];
    render();
  }

  // 입력 연결
  modeSel.onchange = () => { st.manual = false; recompute(); };
  [fixedIn, rangeIn, evenIn].forEach(i => i.addEventListener('input', () => { if (st.manual) st.manual = false; schedule(); }));
  depthSel.onchange = () => recompute();
  sizeIn.addEventListener('input', () => { st.manual = false; schedule(); });
  ruleSel.onchange = () => render();

  const m = modal({
    title: 'PDF 나누기', wide: true, body: root,
    onClose: () => { alive = false; clearTimeout(timer); obs.disconnect(); try { D.killPdf(pdf); } catch { /* 이미 닫힘 */ } keep.clear(); actual.clear(); splitter = null; },
    actions: [{ label: '취소' }, {
      label: '나누어 저장', kind: 'primary', icon: 'save', run: async () => {
        if (st.error || st.pending) { toast(st.error || '먼저 「나누기 계산」을 눌러 주세요', 'err'); return false; }
        const v = validateGroups(st.groups, n, { skip: [...st.skip] });
        if (!v.ok) { toast(v.error, 'err'); return false; }
        const nm = names(), total = st.groups.length;
        const bz = busy('나누는 중…', { cancellable: true });
        try {
          const sp = await getSplitter();
          const z = new window.JSZip();
          for (let i = 0; i < total; i++) {
            await new Promise(r => setTimeout(r));     // 「취소」를 누를 틈
            if (bz.cancelled) { toast('저장을 취소했습니다'); return false; }
            bz.set(`${i + 1} / ${total}개 파일을 만드는 중…`, i / total);
            const g = st.groups[i];
            z.file(nm[i], keep.get(key(g)) || await sp.save(g));
          }
          bz.set('ZIP으로 묶는 중…', 0.99);
          const zip = await z.generateAsync({ type: 'blob', compression: 'STORE' });
          if (bz.cancelled) { toast('저장을 취소했습니다'); return false; }
          download(zip, base + '_나눔.zip');
          toast(`${total}개 파일로 나눴습니다`, 'ok');
        } catch (e) { T.err(e); return false; } finally { bz.close(); }
      },
    }],
  });
  m.body.closest('.m-box')?.classList.add('sp-wide');
  await recompute();
  return { close: m.close, state: () => st, groups: () => st.groups.map(g => g.slice()), names, runSize, toggle, recompute, size: () => ({ actual, keep }) };
}
