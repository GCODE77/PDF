// 인쇄 대화상자: 좌측 설정 + 우측 실시간 미리보기 (© 2026 GLORY KIM)
// 인쇄 사본 엔진(printcore.js)의 buildPrintCopy 로 「보이는 용지 한 장」만 만들어 pdf.js 로 그린다. 전체 생성은 인쇄·저장 버튼 때만.
// 진입점: await printDialog() → {close, st, set(path,v), go(i), idle(), perf, info()} (연결 쪽은 반환값을 안 써도 된다)

const KEY = 'pdfg.print';
const MM = 72 / 25.4;
const PAPER_LABEL = { a4: 'A4', a3: 'A3', letter: 'Letter', original: '원래 크기' };

function ensureCss() {
  if (document.querySelector('link[href$="css/printdlg.css"]')) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = new URL('css/printdlg.css', document.baseURI).href;
  document.head.append(l);
}

export async function printDialog() {
  const T0 = performance.now();
  const { S, h, toast, busy, modal, download, baseName } = await import('./state.js');
  const T = await import('./tools.js');
  const D = await import('./doc.js');
  const core = await import('./pdfcore.js');
  const PC = await import('./printcore.js');
  const { buildPrintCopy, openPrintSource, closePrintSource, planLayout, defaultSettings, normalizeSettings, isDefaultSettings, resolveRange, isPrintCancelled, PAPER_SIZES } = PC;
  if (!await T.needDoc()) return null;
  ensureCss();

  // ----- 원본 열기 (한 번만, 닫을 때 closePrintSource) -----
  let bytes, src0;
  const b0 = busy('인쇄 준비 중…');
  try { bytes = await D.currentBytes(); src0 = openPrintSource(bytes, { annots: 'print' }); await src0.ready; }
  catch (e) { console.error(e); T.err(new Error(/[가-힣]/.test(String(e?.message)) ? e.message : '문서를 인쇄용으로 열지 못했습니다')); return null; }
  finally { b0.close(); }
  const n = src0.n;
  const openMs = Math.round(performance.now() - T0);
  const srcs = new Map([['print', src0]]);
  const getSrc = a => srcs.get(a) || (srcs.set(a, openPrintSource(bytes, { annots: a })), srcs.get(a));

  // ----- 설정 상태 -----
  const name0 = baseName(S.name);
  const fresh = () => { const s = defaultSettings(); s.range.current = Math.max(0, Math.min(n - 1, (S.curPage || 1) - 1)); s.headerFooter.name = name0; return s; };
  // 기억하는 것은 환경성 설정(용지·배율·방향·모아찍기·여백·제본·머리글 칸)뿐이다. 쪽 범위·소책자·양면 단계·워터마크·나눠 찍기·주석 굽기는 그때그때 정하는 것이라
  // 저장하지 않고, 예전 버전이 저장해 둔 값이 있어도 불러올 때 무시한다.
  const envPick = s => ({ scale: s.scale, orientation: s.orientation, paper: s.paper, nup: s.nup, marginMm: s.marginMm, gutterMm: s.gutterMm, binding: s.binding, headerFooter: s.headerFooter });
  let loadedFromSaved = false;
  const loadSaved = () => {
    try {
      const j = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (j && typeof j === 'object') {
        const p = envPick(j); for (const k of Object.keys(p)) if (p[k] === undefined) delete p[k];
        const s = normalizeSettings(p); s.range.current = Math.max(0, Math.min(n - 1, (S.curPage || 1) - 1)); s.headerFooter.name = name0;
        if (s.headerFooter.header == null || s.headerFooter.footer == null) throw new Error('머리글 저장값이 깨짐');
        loadedFromSaved = true; return s;
      }
    } catch { /* 저장값이 없거나 깨짐: 기본값 */ }
    return fresh();
  };
  const st = loadSaved();
  // 열 때 저장값 때문에 기본값이 아닌 상태면 무엇이 바뀌어 있는지 맨 위에 알린다
  const describeNonDefault = s => {
    const o = normalizeSettings(s), d = [];
    if (o.paper !== 'original') d.push('용지 ' + (PAPER_LABEL[o.paper] || '사용자 지정'));
    if (o.scale.mode !== 'actual') d.push('배율 ' + ({ percent: o.scale.percent + '%', fit: '용지에 맞춤', shrink: '큰 쪽만 축소' }[o.scale.mode]));
    if (o.orientation !== 'auto') d.push('방향 ' + (o.orientation === 'portrait' ? '세로' : '가로'));
    if (o.nup.count > 1) d.push(`한 장에 ${o.nup.count}쪽`);
    if (o.nup.border) d.push('칸 테두리');
    if (o.marginMm > 0) d.push(`용지 여백 ${o.marginMm}mm`);
    if (o.binding.mm > 0) d.push(`제본 여백 ${o.binding.mm}mm`);
    if (['header', 'footer'].some(k => ['l', 'c', 'r'].some(a => o.headerFooter[k][a]))) d.push('머리글·바닥글');
    return d;
  };
  const savedNote = loadedFromSaved && !isDefaultSettings(st) ? describeNonDefault(st) : [];
  const get = p => p.split('.').reduce((o, k) => o[k], st);
  const put = (p, v) => { const ks = p.split('.'); const l = ks.pop(); ks.reduce((o, k) => o[k], st)[l] = v; };

  let closed = false, norm = null, plan = null, errMsg = '', warns = [], sheetIdx = 0;
  const perf = { open: openMs, firstSheet: null, previews: [], discarded: 0, count: 0 };
  const syncs = [];
  const syncAll = () => syncs.forEach(f => f());

  // ----- 위젯 도우미 -----
  const reg = (el, fn) => { syncs.push(fn); fn(); return el; };
  // 모아찍기 2 이상·소책자를 켜면 배율을 「용지에 맞춤」으로, 소책자를 켜면 용지를 원래 크기 대신 표준 용지로 자동 전환한다(사용자가 직접 고른 뒤라면 그대로 둔다)
  const flags = { userScale: st.scale.mode !== 'actual', userPaper: st.paper !== 'original', autoScale: false, autoPaper: false };
  const beforeAuto = { scale: null, paper: null };   // 자동 전환 직전의 값(저장할 때는 이 값으로 되돌려 저장)
  let prevNup = +st.nup.count || 1, prevBook = !!st.booklet.on;
  // 저장값에 모아찍기 2 이상이 있으면(배율은 자동 전환 전 값으로 저장되므로) 열 때 다시 「용지에 맞춤」으로 자동 전환한다
  if (prevNup >= 2 && !flags.userScale && st.scale.mode !== 'fit') { beforeAuto.scale = JSON.parse(JSON.stringify(st.scale)); st.scale.mode = 'fit'; flags.autoScale = true; }
  const nearestPaper = () => {
    let k0 = 0; try { k0 = resolveRange(n, { ...defaultSettings().range, ...st.range })[0] ?? 0; } catch { /* 범위 오류: 첫 쪽 */ }
    const i = src0.infos[k0] || src0.infos[0]; let best = 'a4', bd = Infinity;
    for (const [k, [w, h]] of Object.entries(PAPER_SIZES)) { const d = Math.min(Math.abs(i.dw - w) + Math.abs(i.dh - h), Math.abs(i.dw - h) + Math.abs(i.dh - w)); if (d < bd - 1e-9) { bd = d; best = k; } }
    return best;
  };
  const autoRules = () => {
    const nup = +st.nup.count || 1, book = !!st.booklet.on, multi = nup >= 2 || book, wasMulti = prevNup >= 2 || prevBook;
    if (multi && !wasMulti && !flags.userScale && st.scale.mode !== 'fit') { beforeAuto.scale = JSON.parse(JSON.stringify(st.scale)); st.scale.mode = 'fit'; flags.autoScale = true; }
    else if (!multi && wasMulti && flags.autoScale && !flags.userScale && st.scale.mode === 'fit') { st.scale.mode = 'actual'; st.scale.percent = 100; flags.autoScale = false; }
    if (book && !prevBook && st.paper === 'original' && !flags.userPaper) { beforeAuto.paper = st.paper; st.paper = nearestPaper(); flags.autoPaper = true; }
    else if (!book && prevBook && flags.autoPaper && !flags.userPaper) { st.paper = 'original'; flags.autoPaper = false; }
    prevNup = nup; prevBook = book;
  };
  const changed = () => { autoRules(); compute(); persist(); schedule(250); };
  const num = (path, { min, max, step = 1, mul = 1, unit, after, type = 'number', cls = '', label } = {}) => {
    const i = h('input', { class: type === 'range' ? 'pd-slide' : 'inp pd-num ' + cls, type, min: min * mul, max: max * mul, step: step * mul, 'aria-label': label || path });
    i.addEventListener('input', () => { const v = i.value === '' ? NaN : +i.value / mul; put(path, v); after?.(v); changed(); if (type !== 'range') syncAll(); });
    reg(i, () => { if (document.activeElement === i) return; const v = get(path); i.value = Number.isFinite(v) ? String(Math.round(v * mul * 1000) / 1000) : ''; });
    return unit && type !== 'range' ? h('span', { class: 'pd-withunit' }, i, h('span', { class: 'pd-unit' }, unit)) : i;
  };
  const txt = (path, { placeholder = '', label } = {}) => {
    const i = h('input', { class: 'inp', type: 'text', placeholder, 'aria-label': label || path });
    i.addEventListener('input', () => { put(path, i.value); changed(); });
    return reg(i, () => { if (document.activeElement !== i) i.value = get(path) ?? ''; });
  };
  const chk = (path, label, after) => {
    const i = h('input', { type: 'checkbox' });
    i.addEventListener('change', () => { put(path, i.checked); after?.(i.checked); changed(); syncAll(); });
    reg(i, () => { i.checked = !!get(path); });
    return h('label', { class: 'pd-chk' }, i, h('span', {}, label));
  };
  const color = (path, label) => {
    const i = h('input', { type: 'color', 'aria-label': label });
    i.addEventListener('input', () => { put(path, i.value); changed(); });
    return reg(i, () => { i.value = get(path); });
  };
  const sel = (path, opts, { label, after } = {}) => {
    const s = h('select', { class: 'inp', 'aria-label': label || path }, opts.map(([v, t]) => h('option', { value: String(v) }, t)));
    s.addEventListener('change', () => { const o = opts.find(x => String(x[0]) === s.value); put(path, o ? o[0] : s.value); after?.(); changed(); syncAll(); });
    return reg(s, () => { s.value = String(get(path)); });
  };
  const seg = (path, opts, { after } = {}) => {
    const box = h('div', { class: 'pd-seg', role: 'group' });
    const bs = opts.map(([v, t]) => {
      const b = h('button', { type: 'button', class: 'pd-segb' }, t);
      b.addEventListener('click', () => { put(path, v); after?.(); changed(); syncAll(); });
      box.append(b); return [v, b];
    });
    return reg(box, () => bs.forEach(([v, b]) => b.setAttribute('aria-pressed', String(get(path) === v))));
  };
  const row = (label, ...c) => h('div', { class: 'pd-row' }, h('label', { class: 'pd-lab' }, label), h('div', { class: 'pd-ctl' }, c));
  const sec = (title, open, ...kids) => h('details', { class: 'pd-sec', open: open || null }, h('summary', {}, title), h('div', { class: 'pd-secbody' }, kids));
  const note = (...c) => h('p', { class: 'pd-hint' }, c);

  // ----- 요약 · 오류 표시 칸 -----
  const sumEl = h('div', { class: 'pd-sum', 'aria-live': 'polite' });
  const errEl = h('div', { class: 'pd-err', role: 'alert', hidden: true });
  const warnEl = h('ul', { class: 'pd-warn' });
  const rangeInfo = h('div', { class: 'pd-rinfo' });

  // ----- 설정 칸 -----
  const bRangeText = txt('range.text', { placeholder: '예: 1-3, 5, 8-', label: '쪽 범위' });
  const rangeTextRow = h('div', { class: 'pd-row' }, h('label', { class: 'pd-lab' }, '범위 입력'), h('div', { class: 'pd-ctl' }, bRangeText));
  const secRange = sec('쪽 범위', true,
    row('인쇄할 쪽', sel('range.mode', [['all', '전체'], ['current', '현재 쪽'], ['range', '범위 지정'], ['odd', '홀수쪽만'], ['even', '짝수쪽만'], ['reverse', '전체 역순']], { label: '쪽 범위 방식' })),
    rangeTextRow, rangeInfo);
  reg(rangeTextRow, () => { rangeTextRow.hidden = st.range.mode !== 'range'; });

  const pctNum = num('scale.percent', { min: 10, max: 400, step: 1, unit: '%', label: '배율(%)', after: () => { flags.userScale = true; if (st.scale.mode !== 'percent') st.scale.mode = 'percent'; } });
  const pctSlide = num('scale.percent', { min: 10, max: 400, step: 5, type: 'range', label: '배율 슬라이더', after: () => { flags.userScale = true; if (st.scale.mode !== 'percent') st.scale.mode = 'percent'; } });
  const secScale = sec('배율 · 방향 · 용지', true,
    row('배율', seg('scale.mode', [['actual', '실제 크기'], ['percent', '배율 지정'], ['fit', '용지에 맞춤'], ['shrink', '큰 쪽만 축소']], { after: () => { flags.userScale = true; if (st.scale.mode === 'actual') st.scale.percent = 100; } })),
    row('배율 값', pctNum, pctSlide),
    note('배율을 키워 쪽이 용지보다 커지면 넘치는 부분은 잘립니다. 잘리지 않게 여러 장으로 나누려면 아래 「나눠 찍기」를 켜세요.'),
    row('용지 방향', seg('orientation', [['auto', '자동'], ['portrait', '세로'], ['landscape', '가로']])),
    note('방향은 용지 방향만 바꾸고 쪽 내용은 돌리지 않습니다.'),
    row('용지', sel('paper', [['original', '원래 크기'], ['a4', 'A4'], ['a3', 'A3'], ['letter', 'Letter']], { label: '용지', after: () => { flags.userPaper = true; } })));

  const secNup = sec('모아찍기 · 여백', false,
    row('한 장에', sel('nup.count', [[1, '1쪽 (모아찍기 안 함)'], [2, '2쪽'], [4, '4쪽'], [6, '6쪽'], [9, '9쪽'], [16, '16쪽']], { label: '모아찍기' })),
    row('배치 순서', sel('nup.order', [['rows', '가로로 먼저 (왼쪽→오른쪽)'], ['rows-rtl', '가로로 먼저 (오른쪽→왼쪽)'], ['cols', '세로로 먼저 (왼쪽 열부터)'], ['cols-rtl', '세로로 먼저 (오른쪽 열부터)']], { label: '모아찍기 순서' })),
    row('칸 테두리', chk('nup.border', '테두리 그리기'), num('nup.borderWidth', { min: 0.1, max: 5, step: 0.1, unit: 'pt', label: '테두리 굵기' }), color('nup.borderColor', '테두리 색')),
    row('용지 여백', num('marginMm', { min: 0, max: 200, step: 1, unit: 'mm', label: '용지 여백(mm)' })),
    row('칸 사이 간격', num('gutterMm', { min: 0, max: 200, step: 1, unit: 'mm', label: '칸 간격(mm)' })));

  const secBind = sec('제본 여백', false,
    row('제본 여백', num('binding.mm', { min: 0, max: 100, step: 1, unit: 'mm', label: '제본 여백(mm)' })),
    row('제본 위치', seg('binding.edge', [['left', '왼쪽'], ['right', '오른쪽'], ['top', '위쪽']])),
    chk('binding.alternate', '양면일 때 앞뒤로 좌우 교대(홀수쪽은 왼쪽, 짝수쪽은 오른쪽)'),
    note('교대는 아래 「양면」을 켰을 때만 적용됩니다. 소책자에서는 제본 여백을 쓰지 않습니다.'));

  const FLIP_OPTS = [['long', '그대로 (보통)'], ['short', '프린터가 긴 변 양면만 될 때: 뒷면 180도 돌리기']];
  const flipNote = () => note('「뒷면 180도 돌리기」는 사본의 뒷면을 미리 거꾸로 만들어 둡니다. 프린터가 짧은 변 양면을 직접 지원하면 이 옵션을 켜지 말고 인쇄 창에서 「짧은 변」을 고르세요. 둘 다 하면 두 번 뒤집혀 뒷면이 거꾸로 나옵니다.');
  const bookletInfo = h('p', { class: 'pd-hint pd-bkinfo', hidden: true });
  const stepNote = h('p', { class: 'pd-hint pd-stepnote', hidden: true });
  const stepLi1 = h('li', {}, '「1단계」를 누르고 인쇄합니다. 홀수쪽만 인쇄됩니다.');

  const stepBtn = (t, mode) => { const b = h('button', { class: 'btn small', type: 'button' }, t); b.addEventListener('click', () => { st.range.mode = mode; changed(); syncAll(); secRange.open = true; }); return b; };
  const stepB1 = stepBtn('1단계: 홀수쪽 먼저', 'odd'), stepB2 = stepBtn('2단계: 짝수쪽', 'even');
  const updateStep = () => {
    const sheetMode = st.nup.count > 1 || st.booklet.on, rev = !!st.range.evenReverse;
    stepB1.textContent = sheetMode ? '1단계: 홀수번째 용지 먼저' : '1단계: 홀수쪽 먼저';
    stepB2.textContent = sheetMode ? '2단계: 짝수번째 용지' : '2단계: 짝수쪽';
    stepLi1.textContent = '「1단계」를 누르고 인쇄합니다. ' + (sheetMode ? '홀수번째 용지만 인쇄됩니다.' : '홀수쪽만 인쇄됩니다.');
    stepNote.textContent = '한 장에 여러 쪽을 찍거나 소책자일 때는 원본 쪽 번호가 아니라 용지(면) 순서로 나눕니다. 1단계는 1·3·5…번째 용지(앞면), 2단계는 2·4·6…번째 용지(뒷면' + (rev ? ', 역순' : '') + ')입니다.';
  };
  const secDuplex = sec('양면 (수동 양면 도우미)', false,
    chk('duplex.on', '양면용으로 만들기 (제본 여백 좌우 교대·짧은 변 회전·빈 쪽 보충에 쓰입니다. 실제 양면 인쇄는 인쇄 창에서 켜세요)'),
    row('뒷면 처리', seg('duplex.flip', FLIP_OPTS)),
    flipNote(),
    chk('duplex.padBlank', '용지 수가 홀수면 끝에 빈 쪽 보충'),
    h('div', { class: 'pd-box' },
      h('b', {}, '프린터가 양면 인쇄를 못 할 때 (수동 양면)'),
      h('ol', {}, stepLi1, h('li', {}, '나온 용지를 뒤집어 다시 넣고 「2단계」로 짝수쪽을 인쇄합니다. 뒷면 순서가 맞지 않으면 「짝수쪽 역순」을 켭니다.')),
      h('div', { class: 'btnrow' }, stepB1, stepB2),
      chk('range.evenReverse', '짝수쪽 역순으로 인쇄'),
      stepNote,
      h('p', { class: 'pd-hint warn' }, '시험으로 1장 먼저 인쇄해 보세요. 프린터마다 용지를 뒤집어 넣는 방향이 달라, 앱이 뒤집는 방향을 보장하지 못합니다. 실제 프린터에서 「뒷면 180도 돌리기」가 맞는지는 이 앱이 확인하지 못했습니다.')));

  const secBooklet = sec('소책자 (중철)', false,
    chk('booklet.on', '소책자로 만들기 (한 용지에 2쪽씩, 가로 용지)'),
    chk('booklet.rtl', '오른쪽 철 (오른쪽에서 왼쪽으로 넘기는 책)'),
    row('뒷면 처리', seg('booklet.flip', FLIP_OPTS)),
    flipNote(),
    bookletInfo,
    note('소책자를 켜면 용지가 첫 쪽 크기에 가까운 표준 용지(보통 A4 가로)로, 배율이 「용지에 맞춤」으로 바뀝니다(직접 고르셨다면 그대로). 쪽 수를 4의 배수로 맞추려고 빈 쪽을 보충하고, 모아찍기·제본 여백 설정은 무시됩니다. 소책자는 인쇄 창에서 양면 인쇄(가로 용지는 보통 「짧은 변 기준」)를 켜야 합니다. 실제 프린터에서 맞는지는 확인하지 못했으니 시험으로 1장 먼저 인쇄해 보세요.'));

  const secTile = sec('나눠 찍기 (타일)', false,
    chk('tile.on', '켜기: 배율이 커져도 잘리지 않고 여러 장에 나눠 인쇄'),
    row('겹침', num('tile.overlapMm', { min: 0, max: 100, step: 1, unit: 'mm', label: '겹침(mm)' })),
    chk('tile.marks', '맞춤 표시선과 타일 번호 그리기'),
    note('쪽 하나를 여러 장으로 나누므로 한 장에 여러 쪽을 찍는 모아찍기(2쪽 이상)와는 함께 쓸 수 없습니다. 붙일 때는 겹침 부분을 맞춰 이어 붙입니다.'));

  const secWm = sec('인쇄 전용 워터마크', false,
    chk('watermark.on', '워터마크 넣기 (인쇄용 사본에만 넣고 원본은 바꾸지 않습니다)'),
    row('글자', txt('watermark.text', { placeholder: '예: 사본, 대외비', label: '워터마크 글자' })),
    row('크기', num('watermark.size', { min: 4, max: 300, step: 1, unit: 'pt', label: '워터마크 크기' })),
    row('불투명도', num('watermark.opacity', { min: 0, max: 100, step: 5, mul: 100, unit: '%', label: '워터마크 불투명도(%)' })),
    row('각도', num('watermark.angle', { min: -180, max: 180, step: 5, unit: '도', label: '워터마크 각도' })),
    row('위치', sel('watermark.position', [['center', '가운데'], ['tl', '왼쪽 위'], ['tr', '오른쪽 위'], ['bl', '왼쪽 아래'], ['br', '오른쪽 아래'], ['tile', '바둑판 반복']], { label: '워터마크 위치' })),
    row('색', color('watermark.color', '워터마크 색'), chk('watermark.under', '내용 뒤에 깔기')));

  const hfIn = (kind, a, ph) => txt(`headerFooter.${kind}.${a}`, { placeholder: ph, label: `${kind === 'header' ? '머리글' : '바닥글'} ${ph}` });
  const preset = (t, fn) => { const b = h('button', { class: 'btn small', type: 'button' }, t); b.addEventListener('click', () => { fn(); changed(); syncAll(); }); return b; };
  const secHf = sec('머리글 · 바닥글 · 쪽 번호', false,
    note('{n}은 인쇄되는 용지의 순번입니다 (원본 쪽 번호가 아닙니다). {N} 전체 용지 수, {date} 오늘 날짜, {name} 파일 이름.'),
    h('div', { class: 'btnrow' },
      preset('쪽 번호 (아래 가운데)', () => { st.headerFooter.footer.c = '{n}'; }), preset('쪽 번호 (n / N)', () => { st.headerFooter.footer.c = '{n} / {N}'; }),
      preset('날짜 (위 오른쪽)', () => { st.headerFooter.header.r = '{date}'; }), preset('파일 이름 (위 왼쪽)', () => { st.headerFooter.header.l = '{name}'; }),
      preset('모두 지우기', () => { for (const k of ['header', 'footer']) for (const a of ['l', 'c', 'r']) st.headerFooter[k][a] = ''; })),
    h('div', { class: 'pd-row' }, h('label', { class: 'pd-lab' }, '머리글 (위)'), h('div', { class: 'pd-ctl tri' }, hfIn('header', 'l', '왼쪽'), hfIn('header', 'c', '가운데'), hfIn('header', 'r', '오른쪽'))),
    h('div', { class: 'pd-row' }, h('label', { class: 'pd-lab' }, '바닥글 (아래)'), h('div', { class: 'pd-ctl tri' }, hfIn('footer', 'l', '왼쪽'), hfIn('footer', 'c', '가운데'), hfIn('footer', 'r', '오른쪽'))),
    row('글자 크기 · 색', num('headerFooter.size', { min: 4, max: 40, step: 1, unit: 'pt', label: '글자 크기' }), color('headerFooter.color', '글자 색')),
    row('위아래 여백', num('headerFooter.margin', { min: 0, max: 200, step: 1, unit: 'pt', label: '머리글 여백' })),
    row('시작 번호', num('headerFooter.start', { min: -999, max: 99999, step: 1, label: '시작 번호' })),
    chk('headerFooter.reserve', '머리글·바닥글 자리를 비우고 내용을 그 안에 맞춤'));

  const secAnnot = sec('주석', false,
    row('외부 주석', sel('annots', [['print', '인쇄 표시가 있는 것만'], ['all', '모두 굽기'], ['none', '굽지 않기']], { label: '외부 주석 굽기' })),
    note('이 앱에서 넣은 글자·메모·형광펜·도형은 항상 인쇄됩니다. 양식 칸은 칸의 「인쇄」 속성이 켜져 있는 것만 인쇄되고, 화면 전용 칸(버튼 등)은 종이에 나오지 않습니다. 다른 프로그램이 넣은 주석 중 모양 정보가 없는 것은 인쇄하지 못합니다. 「굽지 않기」나 「모두 굽기」를 고르면 원본 그대로가 아니라 인쇄용 사본으로 인쇄됩니다.'));

  const secGuide = h('details', { class: 'pd-sec pd-guide', open: true },
    h('summary', {}, '인쇄 전에 꼭 읽어 주세요'),
    h('ul', { class: 'pd-secbody' },
      h('li', {}, '브라우저(또는 설치 앱)의 인쇄 창에서 「배율」을 100% 또는 「실제 크기」로, 「용지 크기」를 이 화면에서 고른 용지와 같게 맞춰야 합니다. 창에서 「맞춤」이나 다른 배율이 켜져 있으면 결과가 달라집니다.'),
      h('li', {}, '양면 인쇄는 인쇄 창에서 직접 켜야 합니다. 이 앱은 프린터 설정(양면·매수·트레이 등)을 바꿀 수 없습니다.'),
      h('li', {}, '실제 프린터에서 뒤집기 방향이 이 화면과 다를 수 있습니다. 처음에는 1장만 시험으로 인쇄해 보세요.'),
      h('li', {}, '폰·태블릿은 브라우저 인쇄가 불안정합니다. 「인쇄용 PDF로 저장」으로 저장·공유해 다른 앱이나 PC에서 인쇄하세요.')));

  const savedEl = h('div', { class: 'pd-saved', role: 'status', hidden: !savedNote.length },
    '이전에 저장된 설정이 적용되어 있습니다: ' + savedNote.join(', ') + '. 처음 상태로 인쇄하려면 오른쪽의 「기본값으로」를 누르세요.');
  const resetBtn = h('button', { class: 'btn small' + (savedNote.length ? ' primary pd-reset-hl' : ''), type: 'button', onclick: () => {
    const f = fresh(); for (const k of Object.keys(st)) delete st[k]; Object.assign(st, f);
    Object.assign(flags, { userScale: false, userPaper: false, autoScale: false, autoPaper: false }); prevNup = 1; prevBook = false; savedNote.length = 0;
    resetBtn.classList.remove('primary', 'pd-reset-hl'); savedEl.hidden = true;
    try { localStorage.removeItem(KEY); } catch { /* 저장소를 못 써도 계속 */ }
    sheetIdx = 0; syncAll(); compute(); schedule(60); toast('설정을 기본값으로 되돌렸습니다');
  } }, '기본값으로');

  const left = h('div', { class: 'pd-left' },
    savedEl, h('div', { class: 'pd-top' }, sumEl, resetBtn), errEl, warnEl, secGuide,
    secRange, secScale, secNup, secBind, secDuplex, secBooklet, secTile, secWm, secHf, secAnnot);

  // ----- 미리보기 칸 -----
  const cvHolder = h('div', { class: 'pd-sheet' });
  const pvMsg = h('div', { class: 'pd-pvmsg' }, '미리보기를 만드는 중…');
  const stage = h('div', { class: 'pd-stage stale' }, cvHolder, pvMsg);
  const infoLine = h('div', { class: 'pd-pinfo' });
  const tileMap = h('div', { class: 'pd-tilemap', hidden: true });
  const numIn = h('input', { class: 'inp pd-pn', type: 'number', min: 1, step: 1, value: 1, 'aria-label': '용지 번호' });
  const totalEl = h('span', { class: 'pd-ptot' });
  const prevB = h('button', { class: 'btn small', type: 'button', 'aria-label': '이전 용지', onclick: () => go(sheetIdx - 1) }, '‹ 이전');
  const nextB = h('button', { class: 'btn small', type: 'button', 'aria-label': '다음 용지', onclick: () => go(sheetIdx + 1) }, '다음 ›');
  numIn.addEventListener('change', () => go((+numIn.value || 1) - 1));
  const pager = h('div', { class: 'pd-pager' }, prevB, h('span', { class: 'pd-pnwrap' }, '용지 ', numIn, ' / ', totalEl), nextB);
  const right = h('div', { class: 'pd-right' }, h('div', { class: 'pd-pvhead' }, pager, infoLine), stage, tileMap);

  // ----- 버튼 -----
  const phoneMq = window.matchMedia('(max-width: 820px)');
  const saveBtn = h('button', { class: 'btn', type: 'button', id: 'pd-save' }, '인쇄용 PDF로 저장');
  const printBtn = h('button', { class: 'btn primary', type: 'button', id: 'pd-print' }, '인쇄');
  const closeBtn = h('button', { class: 'btn ghost', type: 'button' }, '닫기');
  const styleButtons = () => {
    const ph = phoneMq.matches;
    saveBtn.className = 'btn ' + (ph ? 'primary' : ''); printBtn.className = 'btn ' + (ph ? 'ghost' : 'primary');
    saveBtn.textContent = ph ? '저장 · 공유' : '인쇄용 PDF로 저장'; printBtn.textContent = ph ? '인쇄 (불안정)' : '인쇄';
    saveBtn.disabled = printBtn.disabled = !!errMsg;
    saveBtn.title = printBtn.title = errMsg || '';
    (ph ? [printBtn, saveBtn] : [saveBtn, printBtn]).forEach(b => b.parentNode === m.foot && m.foot.append(b));
  };

  const root = h('div', { class: 'pd-root' }, left, right);
  const m = modal({ title: '인쇄', body: root, actions: [], onClose: onCloseDlg });
  m.body.closest('.m-box')?.classList.add('pd-wide');
  closeBtn.addEventListener('click', () => m.close());
  m.foot.append(closeBtn, saveBtn, printBtn);
  phoneMq.addEventListener?.('change', styleButtons);

  // ======================= 계산 =======================
  const NUMCHK = [['scale.percent', '배율', 10, 400, '%'], ['marginMm', '용지 여백', 0, 200, 'mm'], ['gutterMm', '칸 사이 간격', 0, 200, 'mm'], ['binding.mm', '제본 여백', 0, 100, 'mm'],
    ['tile.overlapMm', '겹침', 0, 100, 'mm'], ['nup.borderWidth', '테두리 굵기', 0.1, 5, 'pt'], ['watermark.size', '워터마크 크기', 4, 300, 'pt'], ['watermark.opacity', '워터마크 불투명도', 0, 1, ''],
    ['watermark.angle', '워터마크 각도', -180, 180, '도'], ['headerFooter.size', '머리글 글자 크기', 4, 40, 'pt'], ['headerFooter.margin', '머리글 여백', 0, 200, 'pt'], ['headerFooter.start', '시작 번호', -999, 99999, '']];
  const korean = e => { const t = String(e?.message || e || ''); if (/[가-힣]/.test(t)) return t; console.error(e); return '내부 오류가 났습니다. 설정을 바꿔 다시 시도해 주세요'; };
  const userErr = e => { console.error(e); T.err(new Error(korean(e))); };
  let normOk = false;
  function compute() {
    errMsg = ''; warns = []; plan = null; norm = null; normOk = false;
    try {
      for (const [p, lab, lo, hi, u] of NUMCHK) {
        const v = get(p);
        if (!Number.isFinite(v)) throw new Error(`${lab} 칸에 숫자를 입력해 주세요`);
        if (v < lo || v > hi) { const sc = p === 'watermark.opacity' ? 100 : 1; throw new Error(`${lab} 값은 ${lo * sc}~${hi * sc}${p === 'watermark.opacity' ? '%' : u} 사이로 입력해 주세요`); }
      }
      norm = normalizeSettings(st); normOk = true;
      plan = planLayout(src0.infos, norm);
      warns = [...plan.warnings];
      if (norm.watermark.on && !norm.watermark.text.trim()) warns.push('워터마크 글자가 비어 있어 넣지 않습니다');
      if (norm.nup.count > 1 && norm.tile.on) warns.push('모아찍기와 나눠 찍기는 함께 쓸 수 없습니다');
    } catch (e) { errMsg = korean(e); plan = null; }
    // 쪽 범위 표시
    try {
      const sel = plan ? plan.selected : resolveRange(n, { ...defaultSettings().range, ...st.range }); rangeInfo.className = 'pd-rinfo'; rangeInfo.textContent = `${sel.length}쪽 선택됨 (전체 ${n}쪽)`;
      const sheetMode = norm && (norm.booklet.on || norm.nup.count > 1), eff = norm ? (norm.range.mode === 'odd' ? 'odd' : norm.range.mode === 'even' ? 'even' : norm.range.parity) : 'all';
      if (plan && sheetMode && eff !== 'all') rangeInfo.textContent += ` · 용지 기준 ${eff === 'odd' ? '홀수' : '짝수'}번째 용지만 (${plan.total}장)`;
    }
    catch (e) { rangeInfo.className = 'pd-rinfo bad'; rangeInfo.textContent = korean(e); }
    if (st.range.mode === 'current') rangeInfo.textContent += ` · 현재 ${st.range.current + 1}쪽`;
    // 요약
    if (plan) {
      const paper = norm.booklet.on ? '' : '';
      const sheets = plan.total, duplex = norm.duplex.on || norm.booklet.on;
      sumEl.textContent = `${plan.selected.length}쪽 선택 → 용지 ${sheets}장` + (duplex ? ` (양면이면 종이 ${Math.ceil(sheets / 2)}장)` : '') + paper;
    } else sumEl.textContent = '';
    errEl.hidden = !errMsg; errEl.textContent = errMsg;
    warnEl.replaceChildren(...warns.map(w => h('li', {}, w)));
    stepNote.hidden = !(st.nup.count > 1 || st.booklet.on); updateStep();
    if (plan && norm.booklet.on) {
      const sh0 = plan.sheets[0], pn = norm.paper === 'original' ? '원래 크기(첫 쪽 너비의 2배)' : (PAPER_LABEL[norm.paper] || '사용자 지정');
      bookletInfo.textContent = `소책자 용지: ${pn} 가로 (${Math.round(sh0.W / MM)}×${Math.round(sh0.H / MM)}mm)에 2쪽씩 놓습니다. 쪽 하나는 약 ${Math.round(sh0.W / 2 / MM)}×${Math.round(sh0.H / MM)}mm 칸에 들어갑니다. 인쇄 창에서도 같은 용지를 고르세요.`;
      bookletInfo.hidden = false;
    } else bookletInfo.hidden = true;
    if (plan) { sheetIdx = Math.max(0, Math.min(plan.total - 1, sheetIdx)); numIn.max = plan.total; totalEl.textContent = String(plan.total); numIn.value = sheetIdx + 1; prevB.disabled = sheetIdx <= 0; nextB.disabled = sheetIdx >= plan.total - 1; }
    styleButtons();
  }
  function persist() {
    if (!normOk) return;
    try { const c = envPick(JSON.parse(JSON.stringify(st))); c.headerFooter.name = '';
      if (flags.autoScale && !flags.userScale && beforeAuto.scale) c.scale = beforeAuto.scale;
      if (flags.autoPaper && !flags.userPaper && beforeAuto.paper) c.paper = beforeAuto.paper;
      localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* 저장 실패는 무시 */ }
  }

  // ======================= 미리보기 =======================
  let timer = 0, running = false, dirty = false, baseDoc = null, baseOwn = false, waiters = [], ro = null;
  const isIdle = () => !running && !timer && !dirty;
  const flushWaiters = () => { if (isIdle()) { const w = waiters; waiters = []; w.forEach(f => f()); } };
  const idle = () => new Promise(res => { waiters.push(res); flushWaiters(); });
  function schedule(ms) {
    if (closed) return;
    clearTimeout(timer); dirty = true; stage.classList.add('stale');
    timer = setTimeout(() => { timer = 0; pump(); }, ms);
  }
  function go(i) { if (!plan) return; i = Math.max(0, Math.min(plan.total - 1, Math.round(i) || 0)); if (i === sheetIdx) { numIn.value = i + 1; return; } sheetIdx = i; compute(); schedule(60); }
  async function pump() {
    if (running || closed) return;
    running = true;
    try { while (dirty && !timer && !closed) { dirty = false; await renderPreview(); } }
    finally { running = false; flushWaiters(); }
  }
  const stale = () => dirty || !!timer || closed;
  async function getBase() {
    if (baseDoc) return baseDoc;
    if (bytes === S.bytes && S.pdf) return (baseDoc = S.pdf);
    baseOwn = true; return (baseDoc = await D.openPdfjs(bytes));
  }
  async function renderPreview() {
    const t0 = performance.now();
    if (!plan || !norm) { cvHolder.replaceChildren(); pvMsg.textContent = errMsg || '설정을 확인해 주세요'; pvMsg.hidden = false; stage.classList.remove('stale'); stage.classList.add('bad'); infoLine.textContent = ''; return; }
    stage.classList.remove('bad');
    const idx = sheetIdx, sh = plan.sheets[idx], settings = { ...norm, name: name0 };
    let pdf = null, own = false;
    try {
      const r = await buildPrintCopy(getSrc(norm.annots), settings, { previewSheets: [idx] });
      if (stale()) { perf.discarded++; return; }
      let pageNo = 1;
      if (r.identity) { pdf = await getBase(); if (closed) { if (baseOwn && baseDoc) { D.killPdf(baseDoc); baseDoc = null; } return; } pageNo = (sh.cells[0]?.src ?? idx) + 1; }
      else { pdf = await D.openPdfjs(r.bytes); own = true; }
      if (stale()) { perf.discarded++; return; }
      const bw = Math.max(120, (stage.clientWidth || 420) - 24), bh = Math.max(120, (stage.clientHeight || 520) - 24);
      const s = Math.min(bw / (sh.W * 96 / 72), bh / (sh.H * 96 / 72), 2);           // pt 한 개가 화면에서 차지할 css 픽셀 비율 보정(96dpi)
      const cssW = sh.W * 96 / 72 * s, cssH = sh.H * 96 / 72 * s;
      const rs = (cssW / sh.W) * Math.min(window.devicePixelRatio || 1, 2);
      const cv = await core.renderCanvas(pdf, pageNo, rs);
      if (stale()) { perf.discarded++; return; }
      cv.style.width = cssW + 'px'; cv.style.height = cssH + 'px'; cv.className = 'pd-cv';
      const ov = overlay(sh, cssW, cssH);
      cvHolder.style.width = cssW + 'px'; cvHolder.style.height = cssH + 'px';
      cvHolder.replaceChildren(cv, ov);
      pvMsg.hidden = true; stage.classList.remove('stale');
      showInfo(sh);
      const ms = Math.round(performance.now() - t0);
      perf.count++; perf.previews.push(ms); if (perf.previews.length > 200) perf.previews.shift();
      if (perf.firstSheet == null) perf.firstSheet = Math.round(performance.now() - T0);
    } catch (e) {
      console.error(e);
      if (!stale()) { cvHolder.replaceChildren(); pvMsg.textContent = '미리보기를 만들지 못했습니다: ' + korean(e); pvMsg.hidden = false; stage.classList.remove('stale'); stage.classList.add('bad'); }
    } finally { if (own && pdf) D.killPdf(pdf); }
  }
  function overlay(sh, cssW, cssH) {
    const ov = h('div', { class: 'pd-ov' + (sh.rot180 ? ' rot' : '') });
    const k = cssW / sh.W;
    const box = (r, cls, label) => { const d = h('div', { class: cls, style: { left: r.x * k + 'px', top: r.y * k + 'px', width: r.w * k + 'px', height: r.h * k + 'px' } }); if (label) d.append(h('span', {}, label)); ov.append(d); };
    if (sh.tile) box(sh.tile.rect, 'pd-tile', `타일 ${sh.tile.row + 1}-${sh.tile.col + 1}`);
    else {
      const one = sh.cells.length === 1;
      for (const c of sh.cells) if (c.overflow) box(one ? { x: 0, y: 0, w: sh.W, h: sh.H } : c.cell, 'pd-over', '잘림');
    }
    return ov;
  }
  function showInfo(sh) {
    const o = norm, paperName = o.paper === 'original' ? '원래 크기' : (PAPER_LABEL[o.paper] || '사용자 지정');
    const parts = [`${sh.orientation === 'landscape' ? '가로' : '세로'} ${paperName} (${Math.round(sh.W / MM)}×${Math.round(sh.H / MM)}mm)`];
    if (sh.blank) parts.push('빈 용지(보충)');
    else {
      const ps = sh.cells.filter(c => c.src != null).map(c => c.src + 1);
      if (ps.length) parts.push('원본 ' + ps.join(', ') + '쪽');
      const c0 = sh.cells.find(c => c.src != null); if (c0) parts.push(`배율 ${Math.round(c0.scale * 100)}%`);
    }
    if (o.duplex.on || o.booklet.on) parts.push(sh.recto ? '앞면' : '뒷면' + (sh.rot180 ? ' (180도 돌려 인쇄됨)' : ''));
    if (sh.cells.some(c => c.overflow) && !sh.tile) parts.push('붉은 점선: 용지 밖으로 잘림');
    infoLine.textContent = parts.join(' · ');
    if (sh.tile) {
      tileMap.hidden = false;
      tileMap.style.gridTemplateColumns = `repeat(${sh.tile.cols}, 14px)`;
      tileMap.replaceChildren(...Array.from({ length: sh.tile.cols * sh.tile.rows }, (_, i) => h('i', { class: i === sh.tile.row * sh.tile.cols + sh.tile.col ? 'on' : '' })));
      tileMap.title = `이 쪽은 ${sh.tile.rows}행 × ${sh.tile.cols}열, 모두 ${sh.tile.rows * sh.tile.cols}장으로 나뉩니다`;
    } else tileMap.hidden = true;
  }

  // ======================= 인쇄 · 저장 =======================
  // 설치 앱(electronAPI.printPdf)이면 메인 프로세스가 직접 인쇄한다. 성공·취소는 거기서 끝, 실패하면 아래 iframe 방식으로 되돌아간다
  const printBytes = async (data, label) => {
    if (window.electronAPI?.printPdf) {
      const bz = busy('인쇄 창을 여는 중… (인쇄 창이 뜨지 않으면 작업 표시줄을 확인하세요)', { stoppable: false });
      try { const rb = document.querySelector('#busy .btnrow'); if (rb) rb.style.display = 'none'; } catch { /* 표시만 */ }
      try {
        const r = await window.electronAPI.printPdf(data instanceof Uint8Array ? data : new Uint8Array(data));
        if (r?.status === 'printed') { toast('인쇄를 보냈습니다'); return; }
        if (r?.status === 'cancelled') { toast('인쇄를 취소했습니다'); return; }
        console.warn('설치 앱 인쇄 실패, 브라우저 인쇄로 대체합니다', r?.reason);
      } catch (e) { console.warn('설치 앱 인쇄 실패, 브라우저 인쇄로 대체합니다', e); }
      finally { bz.close(); }
    }
    const url = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }));
    const fr = h('iframe', { src: url, style: { position: 'fixed', right: 0, bottom: 0, width: '1px', height: '1px', border: 0, opacity: 0 } });
    document.body.append(fr);
    fr.onload = () => { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch { window.open(url, '_blank'); } setTimeout(() => { fr.remove(); URL.revokeObjectURL(url); }, 60000); };
    toast(label || '인쇄 창에서 배율 100%(실제 크기)와 용지 크기를 확인하세요');
  };
  const buildAll = async title => {
    const bz = busy(title, { stoppable: false });
    try {
      const r = await buildPrintCopy(getSrc(norm.annots), { ...norm, name: name0 }, {
        isCancelled: () => bz.cancelled,
        onProgress: ({ phase, done, total }) => {
          const w = { '주석·양식 굽기': [0, 0.1], '원본 쪽 가져오기': [0.1, 0.4], '용지 만들기': [0.4, 0.95], '저장': [0.95, 1] }[phase] || [0, 1];
          bz.set(total > 1 ? `${phase} ${done} / ${total}` : phase, w[0] + (w[1] - w[0]) * (total ? done / total : 0));
        } });
      if (bz.cancelled) { toast('인쇄용 사본 만들기를 취소했습니다'); return null; }
      return r;
    } catch (e) {
      if (isPrintCancelled(e)) { toast('인쇄용 사본 만들기를 취소했습니다'); return null; }
      throw e;
    } finally { bz.close(); }
  };
  printBtn.addEventListener('click', async () => {
    if (errMsg || !norm) return;
    printBtn.disabled = saveBtn.disabled = true;
    try {
      if (isDefaultSettings(norm)) {
        const bz = busy('인쇄 준비 중…'); let bytes;
        try { bytes = await D.currentBytes(); } finally { bz.close(); }
        await printBytes(bytes);
      } else {
        const r = await buildAll('인쇄용 사본을 만드는 중…');
        if (r) await printBytes(r.bytes);
      }
    } catch (e) { userErr(e); } finally { styleButtons(); }
  });
  saveBtn.addEventListener('click', async () => {
    if (errMsg || !norm) return;
    printBtn.disabled = saveBtn.disabled = true;
    try {
      const r = await buildAll('인쇄용 PDF를 만드는 중…');
      if (!r) return;
      const fname = name0 + '_인쇄용.pdf';
      if (phoneMq.matches && navigator.canShare) {
        const file = new File([r.bytes], fname, { type: 'application/pdf' });
        if (navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file], title: fname }); return; } catch (e) { if (e?.name === 'AbortError') return; /* 공유 실패: 저장으로 */ }
        }
      }
      download(r.bytes, fname, 'application/pdf');
    } catch (e) { userErr(e); } finally { styleButtons(); }
  });

  // ======================= 닫기 · 정리 =======================
  function onCloseDlg() {
    closed = true;
    const step = fn => { try { fn(); } catch (e) { console.error('인쇄 창 정리 중 오류', e); } };
    step(() => { clearTimeout(timer); timer = 0; });
    step(() => ro?.disconnect());
    step(() => phoneMq.removeEventListener?.('change', styleButtons));
    step(() => { for (const s of srcs.values()) step(() => closePrintSource(s)); });
    step(() => srcs.clear());
    step(() => { if (baseOwn && baseDoc) D.killPdf(baseDoc); });
    step(() => { baseDoc = null; });
    step(() => cvHolder.replaceChildren());
    step(() => flushWaiters());
  }

  // 창 크기가 바뀌면 같은 용지를 다시 그린다
  try { let last = 0; ro = new ResizeObserver(() => { const w = stage.clientWidth * 10000 + stage.clientHeight; if (last && w !== last && !closed) schedule(200); last = w; }); ro.observe(stage); } catch { /* 구형 브라우저 */ }

  compute();
  schedule(30);
  return { close: () => m.close(), st, perf, idle, go, set: (p, v) => { if (p === 'scale' || p.startsWith('scale.')) flags.userScale = true; if (p === 'paper') flags.userPaper = true; put(p, v); syncAll(); changed(); }, syncAll, root, modal: m,
    info: () => ({ n, plan, norm, err: errMsg, warns: [...warns], sheetIdx, closed, srcCount: srcs.size }) };
}
