// 앱 진입점: 화면 전환 · 툴바 · 홈 카드 · 저장 · 파일 열기
import { S, $, $$, h, icon, on, emit, toast, busy, modal, pickFiles, readBytes, download, downloadDone } from './state.js';
import * as D from './doc.js';
import * as core from './pdfcore.js';
import { initJobsUI, jobOf, jobPct, anyActive } from './ocrjob.js';
import * as V from './viewer.js';
import { initSide, togglePanel, showPanel, focusSearch } from './side.js';
import { TOOLS, PANEL, imagesDialog, mergeDialog, convertDialog } from './tools.js';
import { photoPdfDialog } from './tools2.js';
import * as R from './recent.js';
import { initHome } from './home.js';
import { initMenu } from './menubar.js';
import { initUpdate } from './update.js';
import * as WL from './winlink.js';

const phone = V.isPhone;
$$('[data-ic]').forEach(e => { e.innerHTML = icon(e.dataset.ic); });
$$('[data-ic-btn]').forEach(e => { e.insertAdjacentHTML('afterbegin', icon(e.dataset.icBtn)); });
$('#saveIc').innerHTML = icon('save'); $('#shareIc').innerHTML = icon('share');
$('#heroOpenIc').innerHTML = icon('open'); $('#heroImgIc').innerHTML = icon('convert');
$('#btnOpen .ico').innerHTML = icon('open');
$('#vList').innerHTML = icon('list'); $('#vGrid').innerHTML = icon('grid'); $('#hsIc').innerHTML = icon('search');
let home = { refresh() {} };

// ---------- 파일 열기 ----------
// ---------- 문서 탭 (여러 문서를 열고, 끌어서 순서 변경, 닫기) ----------
const docs = [];
let activeId = null, tabSeq = 0;
const MAX_TABS = 12;
const isDirty = d => (d.id === activeId ? S.dirty : d.dirty);
S.docId = () => activeId;
// 어느 탭의 문서든(보고 있지 않은 문서도) 결과를 적용한다. 백그라운드 작업(문자 인식 등)이 사용
S.applyToDoc = (docId, fn, opt = {}) => D.withDocLock(docId, async () => {
  // 교정 굽기와 같은 잠금 안에서 실행하고, 결과를 넣기 직전에 문서가 그사이 바뀌었는지(바이트 판) 다시 확인한다.
  // 바뀌었으면 결과를 버린다: 교정 전 바이트에 만든 결과가 교정 후 문서를 덮어쓰면 안 된다.
  const rec = docs.find(d => d.id === docId);
  if (!rec) throw new Error('작업하던 문서가 닫혀서 결과를 넣지 못했습니다 (임시저장은 남아 있습니다)');
  const changed = '작업하는 동안 쪽 구성이 바뀌어 자동으로 넣지 못했습니다. 다시 시작하면 임시저장에서 이어서 합니다';
  // 결과(OCR 의 보이지 않는 글자)는 문서 바이트에만 넣고 편집 개체는 그대로 둔다(작업 중 추가한 개체가 지워지지 않게)
  if (D.hasRedact(docId === activeId ? S.overlays : rec.overlays)) {   // 교정 예약이 있는 문서: 그 문서의 글자 인식을 취소 (fn 이 취소를 알아채고 멈춘다)
    const J = await import('./ocrjob.js');
    J.cancelForRedact(docId);
  }
  if (docId === activeId) {
    if (opt.pages && S.n !== opt.pages) throw new Error(changed);
    const base = S.bytes;
    const nb = await fn(base);
    opt.guard?.();
    if (activeId !== docId || S.bytes !== base) throw new Error(changed);
    await D.commitEditing();                  // 화면을 다시 그리면 입력칸이 사라지므로 먼저 확정
    if (activeId !== docId || S.bytes !== base) throw new Error(changed);
    await D.applyBytes(nb, { keepOverlays: true });
    return;
  }
  const base = rec.bytes;
  if (opt.pages && (await window.PDFLib.PDFDocument.load(base)).getPageCount() !== opt.pages) throw new Error(changed);
  const nb = await fn(base);
  opt.guard?.();
  if (activeId === docId || !docs.includes(rec) || rec.bytes !== base) throw new Error(changed);
  rec.hist.push({ bytes: rec.bytes, ov: JSON.stringify(rec.overlays) });
  rec.bytes = nb; rec.fut = []; rec.dirty = true;
  renderTabs();
});
function stashActive() {
  const r = docs.find(d => d.id === activeId);
  if (!r || !S.pdf) return;
  Object.assign(r, { name: S.name, bytes: S.bytes, overlays: S.overlays, imgs: S.imgs, hist: S.hist, fut: S.fut, dirty: S.dirty, page: S.curPage });
}
function renderTabs() {
  const box = $('#docTabs');
  const inEditor = !$('#editor').hidden;
  box.replaceChildren(...docs.map(d => {
    const el = h('div', {
      class: 'tab doc' + (d.id === activeId && inEditor ? ' on' : ''), role: 'tab', tabindex: '0', draggable: 'true', 'data-id': d.id, title: d.name,
      onclick: () => switchTo(d.id),
      onauxclick: e => { if (e.button === 1) { e.preventDefault(); closeTab(d.id); } },
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchTo(d.id); } },
    }, h('span', { class: 'tabname' }, isDirty(d) ? h('span', { class: 'dot', title: '저장하지 않은 변경 사항' }, '●') : null, d.name, jobOf(d.id) ? h('span', { class: 'tbadge', title: '문자 인식 진행 중 (백그라운드)' }, 'OCR ' + Math.round(jobPct(jobOf(d.id)) * 100) + '%') : null),
    h('button', { class: 'tclose', 'aria-label': d.name + ' 닫기', title: '탭 닫기 (Ctrl+W)', html: icon('x'), onclick: e => { e.stopPropagation(); closeTab(d.id); } }));
    el.addEventListener('dragstart', e => { e.dataTransfer.setData('text/x-pdfg-tab', String(d.id)); e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging'); });
    el.addEventListener('dragend', () => { el.classList.remove('dragging'); $$('.tab.doc', box).forEach(t => t.classList.remove('dropbefore', 'dropafter')); });
    WL.attachTab(el, d.id, { move: moveToNewWindow, close: closeTab });   // 창 밖으로 끌어내기 · 우클릭 「새 창에서 열기」 (PC 전용)
    el.addEventListener('dragover', e => {
      if (!e.dataTransfer.types.includes('text/x-pdfg-tab')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(), before = e.clientX < r.left + r.width / 2;
      $$('.tab.doc', box).forEach(t => t.classList.remove('dropbefore', 'dropafter'));
      el.classList.add(before ? 'dropbefore' : 'dropafter');
    });
    el.addEventListener('drop', e => {
      const from = +e.dataTransfer.getData('text/x-pdfg-tab');
      if (!from) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(), before = e.clientX < r.left + r.width / 2;
      moveTab(from, d.id, before);
    });
    return el;
  }));
  box.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function moveTab(fromId, toId, before) {
  const a = docs.findIndex(d => d.id === fromId);
  if (a < 0 || fromId === toId) { renderTabs(); return; }
  const [rec] = docs.splice(a, 1);
  let b = docs.findIndex(d => d.id === toId);
  if (!before) b++;
  docs.splice(b, 0, rec);
  renderTabs();
}
async function switchTo(id) {
  if (id === activeId) { if ($('#editor').hidden) showEditor(); return; }
  const rec = docs.find(d => d.id === id);
  if (!rec) return;
  stashActive();
  const b = busy('문서를 여는 중…');
  try {
    await D.openFromBytes(rec.bytes, rec.name);
    S.overlays = rec.overlays; S.imgs = rec.imgs; S.hist = rec.hist; S.fut = rec.fut; S.dirty = rec.dirty; S.locked = !!rec.locked;
    activeId = id;
    showEditor();
    for (let i = 0; i < 100 && $$('#pages .page').length !== S.n; i++) await new Promise(r => setTimeout(r, 30));
    emit('overlays-changed'); emit('history');
    V.scrollToPage(rec.page || 1);
  } catch (e) { toast(e.message || '문서를 열 수 없습니다', 'err'); }
  finally { b.close(); }
}
// 탭을 새 창으로 옮기기: 현재 바이트를 보낸 뒤 원래 탭을 닫는다.
// 잃는 것 (doc.js currentBytes/flattenAll 기준): 편집 개체(텍스트 상자·서명·도장·도형·그림 등)가 하나라도 있으면 전부 쪽 내용으로 구워져
// 새 창에서는 더 이상 옮기거나 고칠 수 없다. 교정(가림·모자이크) 표시가 있는 쪽은 그림으로 바뀐다. 실행 취소·다시 실행 이력은 넘어가지 않는다.
// 이름 끝 글자의 받침에 맞는 조사 (한글 받침, 숫자·영문 읽는 소리 기준). 예: josa('가.pdf', '은', '는')
const hasBatchim = str => {
  const c = String(str).trim().slice(-1);
  const cc = c.charCodeAt(0);
  if (cc >= 0xAC00 && cc <= 0xD7A3) return (cc - 0xAC00) % 28 !== 0;
  if (/[0136-8]/.test(c)) return true;
  return /[lmnrLMNR]/.test(c);
};
const josa = (name, withB, noB) => hasBatchim(name) ? withB : noB;
const moveLoss = rec => ({
  obj: Object.values(rec.overlays || {}).some(l => l.length),
  red: D.hasRedact(rec.overlays),
  hist: (rec.hist?.length || 0) + (rec.fut?.length || 0) > 0,
});
const moveLossLines = l => {
  const t = [];
  if (l.obj) t.push('편집한 개체는 문서에 고정되어 새 창에서 더 이상 옮기거나 고칠 수 없습니다.');
  if (l.red) t.push('표시한 교정(가림·모자이크)이 적용되어 해당 쪽은 그림으로 바뀌며 되돌릴 수 없습니다.');
  if (l.obj || l.hist) t.push('실행 취소 이력도 넘어가지 않습니다.');
  return t;
};
const confirmMove = (name, lines) => new Promise(res => {
  let ok = false;
  modal({
    title: '새 창으로 옮기기',
    body: h('div', {}, h('p', {}, `「${name}」${josa(name, '을', '를')} 새 창으로 옮기면 다음과 같이 됩니다.`), h('ul', {}, lines.map(t => h('li', {}, t))), h('p', { class: 'muted' }, '원래 창의 이 탭은 닫힙니다.')),
    actions: [{ label: '취소' }, { label: '옮기기', kind: 'primary', run: () => { ok = true; } }],
    onClose: () => res(ok),
  });
});
async function moveToNewWindow(id) {
  const rec = docs.find(d => d.id === id);
  if (!rec || phone()) return;
  if (jobOf(id)) { toast(`「${rec.name}」${josa(rec.name, '은', '는')} 문자 인식 중이라 새 창으로 옮길 수 없습니다. 인식이 끝난 뒤 다시 시도해 주세요`, 'err'); return; }
  if (id === activeId) stashActive();
  const loss = moveLoss(rec), lines = moveLossLines(loss);
  if (lines.length && !(await confirmMove(rec.name, lines))) return;
  if (!docs.includes(rec)) return;                       // 확인창이 떠 있는 사이 탭이 닫힌 경우
  if (id === activeId) stashActive();
  if (jobOf(id)) { toast(`「${rec.name}」${josa(rec.name, '은', '는')} 문자 인식이 시작되어 옮기지 않았습니다`, 'err'); return; }
  const b = busy('새 창으로 보내는 중…', { cancellable: true });
  try {
    const dirty = isDirty(rec);
    let bytes;
    if (id === activeId) bytes = await D.currentBytes();
    else bytes = rec.overlays && Object.values(rec.overlays).some(l => l.length) ? await D.flattenAll(rec.bytes, rec.overlays, rec.imgs) : rec.bytes;
    if (b.cancelled) { toast('취소했습니다. 원래 탭은 그대로입니다'); return; }
    if (jobOf(id)) { toast('문자 인식이 시작되어 옮기지 않았습니다', 'err'); return; }
    b.set('새 창이 문서를 받기를 기다리는 중… (최대 약 15초, 취소하면 원래 탭은 그대로 둡니다)');
    if (!(await WL.sendDoc(rec.name, bytes, dirty, { cancelled: () => b.cancelled, locked: !!rec.locked }))) return;
    await closeTab(id, true);
    toast('새 창으로 옮겼습니다' + (lines.length ? '. ' + lines.join(' ') : ''), 'ok');
  } catch (e) { toast(e.message || '새 창으로 옮기지 못했습니다', 'err'); }
  finally { b.close(); }
}
async function closeTab(id, force) {
  const i = docs.findIndex(d => d.id === id);
  if (i < 0) return;
  if (id === activeId) stashActive();
  const rec = docs[i];
  if (force !== true && isDirty(rec) && !confirm(`「${rec.name}」에 저장하지 않은 변경 사항이 있습니다. 닫을까요?`)) return;
  if (force !== true && jobOf(id) && !confirm(`「${rec.name}」${josa(rec.name, '은', '는')} 문자 인식 중입니다. 닫으면 인식 결과를 문서에 넣지 못합니다 (인식한 쪽은 임시저장되어 다시 열면 이어서 할 수 있어요). 닫을까요?`)) return;
  docs.splice(i, 1);
  if (id !== activeId) { renderTabs(); return; }
  activeId = null;
  if (docs.length) { await switchTo(docs[Math.min(i, docs.length - 1)].id); return; }
  if (S.pdf) D.killPdf(S.pdf);
  Object.assign(S, { pdf: null, bytes: null, n: 0, overlays: {}, hist: [], fut: [], dirty: false, selected: null });
  $('#pages').replaceChildren(); document.title = 'PDF 공작소';
  showHome(false);
}

S.openBytes = async (bytes, name, { locked = false } = {}) => {
  if (docs.length >= MAX_TABS) { toast(`탭은 최대 ${MAX_TABS}개까지 열 수 있습니다. 쓰지 않는 탭을 닫아 주세요`, 'err'); return false; }
  stashActive();
  const b = busy('문서를 여는 중…');
  try {
    const ok = await D.openFromBytes(bytes, name);
    if (ok) {
      if (locked) S.locked = true;             // 다른 창에서 옮겨 온 암호 해제 사본
      const rec = { locked: !!S.locked, id: ++tabSeq, name: S.name, bytes: S.bytes, overlays: S.overlays, imgs: S.imgs, hist: S.hist, fut: S.fut, dirty: S.dirty, page: 1 };
      docs.push(rec); activeId = rec.id;
      showEditor();
      if (!rec.locked) R.addRecent(S.name, S.bytes, S.pdf).then(() => home.refresh());
    }
    return ok;
  } catch (e) { toast(e.message || 'PDF를 열 수 없습니다', 'err'); return false; }
  finally { b.close(); }
};
async function openPicker() {
  const [f] = await pickFiles('application/pdf,.pdf');
  if (f) await S.openBytes(await readBytes(f), f.name);
}
S.ensureDoc = async () => { await openPicker(); return !!S.pdf; };

// ---------- 저장 · 공유 ----------
// 저장을 시작할 때의 문서 상태 표시. 글자 상자의 화면 크기(w·h)처럼 다시 그릴 때만 바뀌는 값은 뺀다
const ovMark = ov => JSON.stringify(Object.entries(ov || {}).filter(([, l]) => l.length), (k, v) => (v && v.type === 'text' ? { ...v, w: 0, h: 0, _rb: undefined, _fresh: undefined } : v));
async function onSaved(how, { id, bytes0, mark, bytes, name, locked }) {
  if (how === 'cancelled') { toast('저장을 취소했습니다. 저장하지 않은 상태로 둡니다'); return; }
  if (how === 'interrupted') return;                      // 안내는 저장 쪽에서 냈다
  const rec = docs.find(d => d.id === id);
  if (rec) {                                              // 저장한 탭이 그사이 바뀌지 않았을 때만 「저장 안 함」 표시를 끈다
    const now = id === activeId ? S : rec;
    if (now.bytes === bytes0 && ovMark(now.overlays) === mark) {
      if (id === activeId) S.dirty = false; else rec.dirty = false;
      renderTabs();
    }
  }
  if (how === 'unknown') toast('다운로드를 시작했습니다. 다운로드 폴더를 확인하세요', 'ok');
  if (locked) return;                                     // 암호로 연 문서는 최근 파일에 남기지 않는다
  // 최근 파일 썸네일은 저장한 바이트로 만든다 (교정을 굽기 전 원본 화면이 썸네일로 남지 않게)
  const own = await D.openPdfjs(bytes).catch(() => null);
  R.addRecent(name, bytes, own).then(() => home.refresh()).finally(() => { if (own) D.killPdf(own); });
}
S.save = async () => {
  if (!S.pdf) return;
  const b = busy('저장할 파일을 만드는 중…');
  try {
    await D.commitEditing();                               // 입력 중인 글자까지 저장되게
    const rec = docs.find(d => d.id === activeId);
    const st = { id: activeId, bytes0: S.bytes, mark: ovMark(S.overlays), name: D.safeName(), locked: !!rec?.locked };
    st.bytes = await D.currentBytes();
    download(st.bytes, st.name, 'application/pdf').then(how => onSaved(how, st)).catch(e => console.error(e));
  } catch (e) { toast(e.message || '저장하지 못했습니다', 'err'); }
  finally { b.close(); }
};
async function share() {
  const bytes = await D.currentBytes();
  const file = new File([bytes], D.safeName(), { type: 'application/pdf' });
  try {
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: S.name });
    else S.save();
  } catch (e) { if (e.name !== 'AbortError') S.save(); }
}
if (!navigator.share) $('#btnShare').dataset.noshare = '1';

// ---------- 화면 전환 ----------
function chrome(inDoc) {
  $('#btnSave').hidden = !inDoc; $('#btnOpen').hidden = !inDoc;
  $('#btnShare').hidden = !inDoc || !navigator.share;
}
function showHome(scrollToGrid) {
  $('#home').hidden = false; $('#editor').hidden = true;
  $('#tabHome').classList.toggle('on', !scrollToGrid); $('#tabTools').classList.toggle('on', !!scrollToGrid);
  chrome(!!S.pdf);
  renderTabs();
  document.body.classList.remove('in-editor');
  home.refresh();
  if (scrollToGrid) $('#gridWrap').scrollIntoView({ behavior: 'smooth' }); else $('#home').scrollTo({ top: 0 });
}
function showEditor() {
  $('#home').hidden = true; $('#editor').hidden = false;
  $('#tabHome').classList.remove('on'); $('#tabTools').classList.remove('on');
  chrome(true);
  renderTabs();
  document.body.classList.add('in-editor');
  requestAnimationFrame(() => V.fit(S.fit || 'auto', true));
}
function closeDoc() { if (activeId != null) closeTab(activeId); }
async function openRecent(it) {
  const f = await R.getFile(it.id);
  if (!f) { toast('용량이 커서 목록에만 남아 있습니다. 「PDF 열기」로 다시 선택해 주세요', 'err'); return; }
  await S.openBytes(new Uint8Array(f.bytes), it.name);
}
$('#brand').onclick = () => showHome(false);
$('#tabHome').onclick = () => showHome(false);
$('#tabTools').onclick = () => showHome(true);
$('#heroOpen').onclick = openPicker;
$('#btnOpen').onclick = openPicker;
$('#heroImg').onclick = () => photoPdfDialog();
$('#btnSave').onclick = S.save;
$('#btnShare').onclick = share;

// ---------- 홈 카드 ----------
async function runTool(t) {
  if (t.doc && !S.pdf && !(await S.ensureDoc())) return;
  if (S.pdf && $('#editor').hidden) showEditor();
  if (phone()) closeSheets();
  await t.run();
}
const homeOrder = ['sign', 'edittext', 'convert', 'aimd', 'create', 'note', 'merge', 'organize', 'blankpages', 'compress', 'redact', 'forms', 'signreq', 'reviewreq', 'security', 'watermark', 'clean', 'ocr', 'stamp', 'extract', 'header', 'split'];
$('#cards').append(...homeOrder.map(id => TOOLS.find(t => t.id === id)).map(t => h('article', { class: 'card' },
  h('div', { class: 'ch' }, h('span', { class: 'ci', style: { color: t.color, background: t.color + '18' }, html: icon(t.icon) }), h('h3', {}, t.home || t.label)),
  h('p', {}, t.desc),
  h('button', { class: 'btn', onclick: () => runTool(t), 'aria-label': (t.home || t.label) + ' ' + (t.cta || '열기') }, t.cta || '열기'))));

// ---------- 편집 툴바 ----------
const SHORT = { edittext: '본문수정', text: '텍스트', sign: '서명', note: '메모', highlight: '형광펜', pen: '펜', image: '이미지', stamp: '스탬프', marquee: '영역복사', whiteout: '지우개' };
const MODE = new Set(['edittext', 'text', 'note', 'highlight', 'pen', 'whiteout', 'marquee']);
$('#editTools').append(...Object.keys(SHORT).map(id => {
  const t = TOOLS.find(x => x.id === id);
  return h('button', { class: 'tb', 'data-tool': id, 'aria-label': t.label, title: t.label, onclick: () => { if (MODE.has(id)) V.setTool(S.tool === id ? 'select' : id); else runTool(t); } },
    h('span', { html: icon(t.icon), style: { color: t.color } }), h('em', {}, SHORT[id]));
}));
on('tool', () => {
  $$('[data-tool]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === S.tool));
  $('#zSelect').setAttribute('aria-pressed', S.tool !== 'hand'); $('#zHand').setAttribute('aria-pressed', S.tool === 'hand');
});

// 오른쪽 도구 목록 (Adobe 구성: 검색 + 펼치는 목록)
{
  const list = $('#toolList');
  const byId = id => TOOLS.find(t => t.id === id);
  const run = t => runTool(t);
  const row = (t, sub) => h('button', { class: 'trow' + (sub ? ' sub' : ''), onclick: () => run(t), title: t.desc },
    h('span', { class: 'ti', style: { color: t.color, background: t.color + '18' }, html: icon(t.icon) }),
    h('span', { class: 'tt' }, h('b', {}, t.label), sub ? null : h('small', {}, t.desc)));
  const search = h('input', { class: 'inp tsearch', type: 'search', placeholder: "'PDF 결합' 검색", 'aria-label': '도구 검색', autocomplete: 'off' });
  const acc = h('div', { class: 'tacc' });
  const found = h('div', { class: 'tfound', hidden: true });
  list.replaceChildren(h('div', { class: 'tsearch-wrap' }, search), acc, found);
  const openState = new Set();
  const build = () => {
    acc.replaceChildren(...PANEL.map(g => {
      const kids = (g.kids || []).map(byId).filter(Boolean);
      const lead = g.id ? byId(g.id) : null;
      const meta = lead || { label: g.label, icon: g.icon, color: g.color };
      const label = g.label || lead.label;
      if (!kids.length) return h('button', { class: 'trow top', onclick: () => run(lead) }, h('span', { class: 'ti', style: { color: lead.color, background: lead.color + '18' }, html: icon(lead.icon) }), h('span', { class: 'tt' }, h('b', {}, label)));
      const key = label, open = openState.has(key);
      const head = h('div', { class: 'trow top grp' + (open ? ' open' : '') },
        h('button', { class: 'tgmain', onclick: () => { if (lead) run(lead); else toggle(); } }, h('span', { class: 'ti', style: { color: meta.color || '#555', background: (meta.color || '#555') + '18' }, html: icon(meta.icon || 'tools') }), h('span', { class: 'tt' }, h('b', {}, label))),
        h('button', { class: 'tchev', 'aria-label': label + ' 펼치기', 'aria-expanded': String(open), onclick: toggle, html: icon('chev') }));
      function toggle() { openState.has(key) ? openState.delete(key) : openState.add(key); build(); }
      return h('div', { class: 'tgroup-wrap' }, head, open ? h('div', { class: 'tkids' }, kids.map(k => row(k, true))) : null);
    }));
  };
  build();
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    acc.hidden = !!q; found.hidden = !q;
    if (!q) return;
    const hits = TOOLS.filter(t => (t.label + ' ' + (t.desc || '') + ' ' + (t.home || '')).toLowerCase().includes(q));
    found.replaceChildren(...(hits.length ? hits.map(t => row(t)) : [h('p', { class: 'muted small', style: { padding: '12px' } }, '일치하는 도구가 없습니다')]));
  });
  search.addEventListener('keydown', e => { if (e.key === 'Enter') found.querySelector('.trow')?.click(); });
}

// ---------- 패널 / 시트 ----------
const ed = $('#editor');
function closeSheets() { ed.classList.remove('tools-open'); if (phone()) ed.classList.remove('panel-open'); $('#scrim').hidden = true; }
const sheetUpdate = () => { $('#scrim').hidden = !phone() || !(ed.classList.contains('tools-open') || ed.classList.contains('panel-open')); };
$('#btnPanel').onclick = () => { if (phone()) ed.classList.remove('tools-open'); togglePanel(); sheetUpdate(); };
$('#btnToolsPanel').onclick = () => { if (phone()) ed.classList.remove('panel-open'); ed.classList.toggle('tools-open'); sheetUpdate(); };
$('#toolsClose').onclick = () => { ed.classList.remove('tools-open'); sheetUpdate(); };
$('#panelClose').addEventListener('click', sheetUpdate);
$('#scrim').onclick = closeSheets;
$('#btnSearch').onclick = () => { if (phone()) ed.classList.remove('tools-open'); focusSearch(); sheetUpdate(); };
$$('#bottomnav button').forEach(b => b.onclick = () => {
  const g = b.dataset.go;
  if (g === 'pages') { ed.classList.remove('tools-open'); showPanel('pages'); }
  else if (g === 'search') { ed.classList.remove('tools-open'); focusSearch(); }
  else if (g === 'tools') { ed.classList.remove('panel-open'); ed.classList.toggle('tools-open'); }
  else showHome(false);
  sheetUpdate();
});
$$('#rail button').forEach(b => b.addEventListener('click', sheetUpdate));

// ---------- 쪽 이동 · 확대 ----------
const pgNum = $('#pgNum');
const syncPage = () => { pgNum.value = S.curPage; $('#pgTot').textContent = S.n; };
on('page-changed', syncPage); on('pages-built', syncPage);
pgNum.addEventListener('keydown', e => { if (e.key === 'Enter') { V.scrollToPage(+pgNum.value || 1); pgNum.blur(); } });
pgNum.addEventListener('focus', () => pgNum.select());
$('#pgPrev').onclick = () => V.stepPage(-1);
$('#pgNext').onclick = () => V.stepPage(1);
on('zoom', () => { $('#zVal').firstChild.textContent = Math.round(S.zoom * 100) + '% '; });
$('#zOut').onclick = () => V.zoomBy(1 / 1.2);
$('#zIn').onclick = () => V.zoomBy(1.2);
$('#zFitPage').onclick = () => V.fit('page');
$('#zFitW').onclick = () => V.fit('width');
$('#zSelect').onclick = () => V.setTool('select');
$('#zHand').onclick = () => V.setTool('hand');
$('#zFull').onclick = () => { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.(); };
$('#zVal').onclick = e => {
  e.stopPropagation();
  const m = $('#zmenu');
  if (!m.hidden) { m.hidden = true; return; }
  m.replaceChildren(...[['페이지 맞춤', () => V.fit('page')], ['너비 맞춤', () => V.fit('width')], ...[0.5, 0.75, 1, 1.25, 1.5, 2, 3].map(z => [Math.round(z * 100) + '%', () => V.setZoom(z)])]
    .map(([t, f]) => h('button', { onclick: () => { m.hidden = true; f(); } }, t)));
  m.hidden = false;
};
addEventListener('click', () => { $('#zmenu').hidden = true; });

// ---------- 실행 취소 ----------
$('#btnUndo').onclick = () => D.undo();
$('#btnRedo').onclick = () => D.redo();
on('history', () => { renderTabs(); $('#btnUndo').disabled = !S.hist.length; $('#btnRedo').disabled = !S.fut.length; });
on('doc-loaded', () => { $('#btnUndo').disabled = !S.hist.length; $('#btnRedo').disabled = !S.fut.length; });
on('doc-loaded', () => {
  document.title = S.name + ' - PDF 공작소'; renderTabs();
  V.setTool('select');
  // PC: 문서를 처음 열 때 도구 패널을 기본으로 열어 둔다. 사용자가 닫으면 그 선택을 기억한다(다음 실행에도 유지).
  if (!phone() && !ed.dataset.seen) {
    let pref = '1'; try { pref = localStorage.getItem('pdfg.toolsOpen') ?? '1'; } catch { /* 저장 불가: 기본값 */ }
    ed.classList.toggle('tools-open', innerWidth >= 900 && pref !== '0');
    ed.dataset.seen = '1';
    let lastTools = ed.classList.contains('tools-open');   // tools-open 이 실제로 바뀐 때만 저장(panel-open 같은 다른 클래스 변화는 무시)
    new MutationObserver(() => { const now = ed.classList.contains('tools-open'); if (now === lastTools) return; lastTools = now; if (!phone() && !ed.hidden) { try { localStorage.setItem('pdfg.toolsOpen', now ? '1' : '0'); } catch { /* 저장 불가 */ } } }).observe(ed, { attributes: true, attributeFilter: ['class'] });
  }
});

// ---------- 단축키 ----------
// 저장은 가장 먼저(capture) 받는다: 본문 수정 줄·양식 칸·서식 막대 입력칸이 keydown 전파를 막아도 저장되게. Shift+Ctrl+S 도 같은 저장
addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (!(/^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === 's' : e.code === 'KeyS')) return;   // 한글 입력 상태에서도 S 자리 키
  e.preventDefault(); e.stopPropagation();
  if (!e.repeat) S.save();
}, true);
addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  const typing = e.target.closest?.('input, textarea, select') || e.target.isContentEditable;
  if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); openPicker(); return; }
  if (mod && e.key.toLowerCase() === 'w' && S.pdf) { e.preventDefault(); closeDoc(); return; }
  if (!S.pdf || $('#editor').hidden) return;
  if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); focusSearch(); return; }
  if (typing) return;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? D.redo() : D.undo(); }
  else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); D.redo(); }
  else if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); V.zoomBy(1.2); }
  else if (mod && e.key === '-') { e.preventDefault(); V.zoomBy(1 / 1.2); }
  else if (!mod && !e.altKey && e.key.toLowerCase() === 'v' && !e.shiftKey) V.setTool('select');
  else if (!mod && !e.altKey && e.key.toLowerCase() === 'h' && !e.shiftKey) V.setTool('hand');
  else if (e.key === 'PageDown') V.stepPage(1);
  else if (e.key === 'PageUp') V.stepPage(-1);
});

// ---------- 끌어다 놓기 ----------
let dragDepth = 0;
addEventListener('dragenter', e => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
addEventListener('drop', async e => {
  document.body.classList.remove('dragging'); dragDepth = 0;
  const files = [...(e.dataTransfer?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  const pdfs = files.filter(f => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name)), imgs = files.filter(f => f.type.startsWith('image/'));
  if (pdfs.length > 1) mergeDialog(pdfs);
  else if (pdfs.length === 1) await S.openBytes(await readBytes(pdfs[0]), pdfs[0].name);
  else if (imgs.length) imagesDialog(imgs);
  else toast('PDF 또는 사진 파일을 놓아 주세요', 'err');
});

addEventListener('beforeunload', e => { if (docs.some(isDirty) || anyActive()) { e.preventDefault(); e.returnValue = ''; } });

// ---------- 앱 설치 · 다운로드 ----------
const SETUP_URL = 'https://github.com/GCODE77/PDF/releases/latest/download/PDF-Gongjakso-Setup.exe';
const APK_URL = 'https://github.com/GCODE77/PDF/releases/latest/download/PDF-Gongjakso.apk';
const APK_READY = true; // APK 를 릴리스에 올린 뒤 true 로 바꾼다(false 면 설치 창의 APK 버튼이 비활성화되고 준비 중 문구가 보인다)
const isDesktopApp = /Electron/.test(navigator.userAgent);
const isNativeApp = !!window.Capacitor?.isNativePlatform?.();   // 안드로이드 앱(스토어판 포함): 설치 안내·APK 링크를 보이지 않는다
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone || isDesktopApp || isNativeApp;
let deferredInstall = null;
$('#instIc').innerHTML = icon('save'); $('#heroInstIc').innerHTML = icon('save');
const showInstall = () => { const on = !standalone; $('#heroInstall').hidden = !on; $('#btnInstall').hidden = !on; };
showInstall();
addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; });
addEventListener('appinstalled', () => { deferredInstall = null; toast('설치되었습니다. 홈 화면·시작 메뉴에서 실행하세요', 'ok'); $('#heroInstall').hidden = true; $('#btnInstall').hidden = true; });
// 접속 기기 감지(창을 열 때마다 읽는다)
function detectInstallEnv() {
  const ua = navigator.userAgent || '', plat = navigator.platform || '';
  const desktopApp = !!window.electronAPI || /Electron/.test(ua);
  const ios = /iPhone|iPad|iPod/.test(ua) || (plat === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(ua);
  const kind = desktopApp ? 'pc' : ios ? 'ios' : android ? 'android' : /Win/i.test(plat + ua) ? 'pc' : 'other';
  const iosOther = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|KAKAOTALK|NAVER|DaumApps|Line\/|Instagram|FBAN|FBAV|Whale/i.test(ua) || !/Safari\//.test(ua);
  const installed = !!navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  return { kind, desktopApp, iosSafari: ios && !iosOther, installed };
}
async function installApp() {
  if (isNativeApp) { toast('이미 앱으로 설치되어 있습니다'); return; }
  const env = detectInstallEnv();
  const webInstall = async () => { const d = deferredInstall; if (!d) return; deferredInstall = null; d.prompt(); await d.userChoice; };
  const li = (b, t) => h('li', {}, h('b', {}, b + ' '), t);
  const card = (id, title, kids) => h('section', { class: 'inst-card', id: 'inst-' + id }, h('h3', {}, title), kids);
  const webBtn = () => deferredInstall ? h('button', { class: 'btn inst-btn', onclick: () => { webInstall(); } }, '이 브라우저에 웹앱으로 설치') : null;
  const copyUrl = async () => {
    try { await navigator.clipboard.writeText(location.href); toast('주소를 복사했습니다. 사파리 주소창에 붙여 넣어 주세요', 'ok'); }
    catch { toast('주소를 복사하지 못했습니다. 주소창의 주소를 직접 길게 눌러 복사해 주세요', 'err'); }
  };
  const iosSvg = '<svg viewBox="0 0 330 130" role="img" aria-label="사파리 아래쪽 공유 버튼, 홈 화면에 추가 줄, 추가 버튼을 보여 주는 그림" xmlns="http://www.w3.org/2000/svg">'
    + '<g class="sv-frame"><rect x="2" y="2" width="100" height="126" rx="10"/><rect x="108" y="2" width="100" height="126" rx="10"/><rect x="214" y="2" width="114" height="126" rx="10"/></g>'
    + '<g class="sv-num"><circle cx="14" cy="14" r="9"/><circle cx="120" cy="14" r="9"/><circle cx="226" cy="14" r="9"/></g>'
    + '<g class="sv-numt"><text x="14" y="18" text-anchor="middle">1</text><text x="120" y="18" text-anchor="middle">2</text><text x="226" y="18" text-anchor="middle">3</text></g>'
    + '<rect class="sv-bar" x="3" y="96" width="98" height="31" rx="8"/>'
    + '<rect class="sv-hot" x="38" y="98" width="28" height="28" rx="6"/>'
    + '<g class="sv-hotl"><rect x="46" y="108" width="12" height="11" rx="1.5"/><path d="M52 103v10M48 107l4-4 4 4"/></g>'
    + '<text class="sv-t" x="52" y="60" text-anchor="middle">아래 가운데</text><text class="sv-t" x="52" y="76" text-anchor="middle">공유 버튼</text>'
    + '<g class="sv-row"><rect x="116" y="30" width="84" height="20" rx="4"/><rect x="116" y="56" width="84" height="22" rx="4" class="sv-hot2"/><rect x="116" y="84" width="84" height="20" rx="4"/></g>'
    + '<text class="sv-t" x="158" y="44" text-anchor="middle">복사</text><text class="sv-t sv-b" x="158" y="71" text-anchor="middle">홈 화면에 추가</text><text class="sv-t" x="158" y="98" text-anchor="middle">북마크 추가</text>'
    + '<rect class="sv-hot2" x="268" y="22" width="52" height="24" rx="12"/><text class="sv-t sv-b" x="294" y="38" text-anchor="middle">추가</text>'
    + '<text class="sv-t" x="271" y="74" text-anchor="middle">오른쪽 위</text><text class="sv-t" x="271" y="90" text-anchor="middle">「추가」 누르기</text></svg>';
  const winCard = () => card('pc', 'Windows PC', [
    h('p', { class: 'muted small' }, '설치 파일 하나로 설치합니다. 내려받아 더블클릭하면 바탕화면·시작 메뉴에 아이콘이 생기고, PDF 파일을 더블클릭해 바로 열 수도 있습니다. (처음 실행 시 Windows 보호 창이 뜨면 「추가 정보 → 실행」)'),
    h('div', { class: 'btnrow' }, h('a', { class: 'btn primary inst-btn', href: SETUP_URL, target: '_blank', rel: 'noopener' }, 'Windows 설치 파일 받기 (.exe)'), webBtn()),
    h('p', { class: 'muted small' }, 'Windows 설치 파일은 Windows 전용입니다. 크롬·엣지에서는 주소창 오른쪽의 설치 아이콘(⊕) → 「설치」로도 설치할 수 있습니다.')]);
  const andCard = () => card('android', '안드로이드', [
    h('div', { class: 'btnrow' },
      APK_READY
        ? h('a', { class: 'btn primary inst-btn', href: APK_URL, target: '_blank', rel: 'noopener' }, '안드로이드 설치 파일(APK) 받기')
        : h('button', { class: 'btn primary inst-btn', disabled: true }, '안드로이드 설치 파일(APK) 받기'),
      webBtn()),
    APK_READY ? null : h('p', { class: 'inst-warn' }, '준비 중입니다. 지금은 크롬 메뉴 → 앱 설치로 설치하세요.'),
    h('ol', { class: 'steps' },
      li('받기:', '위 「안드로이드 설치 파일(APK) 받기」 버튼을 누릅니다.'),
      li('열기:', '알림에 뜬 내려받기 완료를 누르거나, 「파일」 앱의 「다운로드」에서 PDF-Gongjakso.apk 를 엽니다.'),
      li('허용 후 설치:', '「이 출처 허용」(또는 「알 수 없는 앱 설치 허용」)을 켜고 돌아와 「설치」를 누릅니다.')),
    h('p', { class: 'muted small' }, '플레이스토어에 올린 앱이 아니라서 처음에 「출처를 알 수 없는 앱」 같은 경고가 뜰 수 있습니다. 위 허용을 켜면 설치됩니다.'),
    h('p', { class: 'muted small' }, '설치 파일 없이 크롬만으로도 됩니다. 오른쪽 위 ⋮ 메뉴 → 「앱 설치」 또는 「홈 화면에 추가」.')]);
  const iosCard = () => card('ios', '아이폰 · 아이패드', env.kind === 'ios' && env.installed ? [h('p', { class: 'inst-ok' }, '이미 설치되어 있습니다. 홈 화면의 PDF 공작소 아이콘으로 열면 됩니다.')] : [
    h('p', { class: 'muted small' }, '아이폰용 설치 파일(IPA)은 없습니다. 앱스토어 밖에서 내려받아 설치하는 파일은 애플이 막고 있어서, 사파리의 「홈 화면에 추가」가 지원되는 설치 방법입니다. 설치하면 앱처럼 열립니다.'),
    env.kind !== 'ios' || env.iosSafari ? null : h('div', { class: 'inst-warn' }, h('b', {}, '사파리로 열어 주세요. '), '지금 브라우저(크롬·카카오톡 등)에서는 안내대로 설치되지 않을 수 있습니다. 주소를 복사해 사파리에 붙여 넣어 여세요.',
      h('div', { class: 'btnrow' }, h('button', { class: 'btn inst-btn', onclick: copyUrl }, '주소 복사'))),
    h('ol', { class: 'steps' },
      li('공유 버튼:', '사파리 아래쪽 가운데의 공유 버튼(네모에서 화살표가 나온 모양)을 누릅니다. 아이패드는 주소창 오른쪽 위에 있습니다.'),
      li('홈 화면에 추가:', '메뉴를 위로 밀어 올려 「홈 화면에 추가」를 누릅니다.'),
      li('추가:', '오른쪽 위의 「추가」를 누르면 홈 화면에 PDF 공작소 아이콘이 생깁니다.')),
    h('div', { class: 'inst-fig', html: iosSvg })]);
  const intro = h('p', { class: 'muted' }, '설치하면 홈 화면·바탕화면에서 앱처럼 바로 열리고, 인터넷이 없어도 쓸 수 있습니다.');
  const all = { android: andCard, ios: iosCard, pc: winCard };
  const top = env.kind === 'android' || env.kind === 'ios' ? env.kind : 'pc';
  const rest = (env.desktopApp ? ['android', 'ios'] : ['android', 'ios', 'pc']).filter(k => k !== top && !(top === 'ios' && k === 'android')); // 아이폰에서는 APK 카드를 아예 만들지 않는다
  modal({
    title: '앱으로 설치 · 다운로드',
    body: h('div', { class: 'inst-wrap' }, intro, all[top](),
      h('details', { class: 'inst-other' }, h('summary', {}, '다른 기기용 설치 방법'), rest.map(k => all[k]()))),
    actions: [{ label: '닫기' }],
  });
}
$('#heroInstall').onclick = installApp; $('#btnInstall').onclick = installApp;

// ---------- 홈 · 메뉴 막대 ----------
const tabs = { list: () => docs.map(d => ({ id: d.id, name: d.name, active: d.id === activeId })), switchTo, moveToNewWindow };
// ---------- 기본 PDF 앱으로 설정 ----------
function defaultAppDialog() {
  const api = window.electronAPI;
  const li = (b, t) => h('li', {}, h('b', {}, b + ' '), t);
  const body = [
    h('p', { class: 'muted' }, 'Windows는 보안상 프로그램이 기본 앱을 마음대로 바꿀 수 없어, 처음 한 번만 직접 골라 주셔야 합니다. 한 번 정해 두면 PDF 파일을 더블클릭할 때마다 PDF 공작소가 열립니다.'),
    h('ol', { class: 'steps' },
      li('방법 1 (가장 쉬움):', 'PDF 파일을 마우스 오른쪽 버튼으로 눌러 「연결 프로그램」 → 「다른 앱 선택」 → 「PDF 공작소」를 고르고 「항상 이 앱을 사용하여 .pdf 파일 열기」에 체크한 뒤 「확인」.'),
      li('방법 2:', 'Windows 「설정 → 앱 → 기본 앱」에서 위쪽 「파일 형식 또는 링크 형식 입력」 칸에 .pdf 를 입력하고 「PDF 공작소」를 선택. (아래 「Windows 기본 앱 설정 열기」를 누르면 등록을 새로 고친 뒤 설정 창이 열립니다)')),
  ];
  if (!api) body.push(h('p', { class: 'muted small' }, '이 기능은 Windows 설치 버전(.exe)에서 쓸 수 있습니다. 웹으로 쓰는 중이라면 「앱 설치 · 다운로드」에서 설치 파일을 받아 주세요. (크롬·엣지에서 웹앱으로 설치해도 「연결 프로그램」에 나타납니다.)'));
  modal({
    title: 'PDF를 항상 PDF 공작소로 열기', wide: false, body,
    actions: [{ label: '닫기' }, api?.openDefaultApps ? { label: 'Windows 기본 앱 설정 열기', kind: 'primary', run: () => { api.openDefaultApps(); return false; } } : { label: '앱 설치 · 다운로드', kind: 'primary', run: () => installApp() }],
  });
}
const menu = initMenu({ openPicker, save: S.save, closeDoc, openRecent, showHome, showEditor, install: installApp, defaultApp: defaultAppDialog, tabs, recent: [] });
home = initHome({
  openRecent,
  onSideAct: act => ({ open: openPicker, photo: () => photoPdfDialog(), merge: () => mergeDialog(), tools: () => showHome(true), install: installApp, help: menu.usage, about: menu.about })[act]?.(),
});

// 다른 창에서 옮겨 온 문서: 저장 안 한 편집이 들어 있었으면 이 창에서도 「저장 안 함」 표시
async function openMoved(name, bytes, dirty, locked) {
  const ok = await S.openBytes(bytes, name, { locked: !!locked });
  if (ok && dirty) { S.dirty = true; emit('history'); }
  return ok;
}
WL.initWinLink(openMoved);
// ---------- 데스크톱 앱(설치 버전): PDF 더블클릭으로 열기 ----------
if (window.electronAPI) {
  const openExternal = async f => { if (f) await openMoved(f.name, new Uint8Array(f.data), f.dirty, f.locked); };
  window.electronAPI.onOpenFile(openExternal);
  window.electronAPI.onDownloadDone?.(downloadDone);
  window.electronAPI.getInitialFile().then(openExternal);
  // 처음 실행 때 한 번만 기본 앱 설정을 안내
  try {
    if (!localStorage.getItem('pdfg.defprompt')) {
      localStorage.setItem('pdfg.defprompt', '1');
      setTimeout(() => modal({ title: 'PDF 파일을 이 앱으로 바로 열까요?', body: h('p', {}, 'PDF 파일을 더블클릭하면 PDF 공작소가 열리도록 설정할 수 있습니다. 설정 방법을 안내해 드릴까요? (도움말 메뉴에서 언제든 다시 볼 수 있습니다)'), actions: [{ label: '나중에' }, { label: '설정 방법 보기', kind: 'primary', run: () => setTimeout(defaultAppDialog, 50) }] }), 6000);
    }
  } catch { /* 저장소 사용 불가 */ }
}
// 웹앱(PWA)으로 설치했을 때 PDF 파일 연결로 열린 경우
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async p => { for (const fh of p.files || []) { const f = await fh.getFile(); await S.openBytes(await readBytes(f), f.name); } });
}

// ---------- 시작 ----------
window.__S = S;   // 디버깅용
initUpdate();
initJobsUI();
on('jobs-changed', () => renderTabs());
V.initViewer().then(() => {
  initSide();
  V.setTool('select');
  window.__ready = true;
  document.getElementById('bootfail')?.remove();
}).catch(e => { console.error(e); window.__fatal && window.__fatal(e); });
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- 버튼 툴팁: aria-label 을 title 로 복사(단축키 표기 포함) ----------
{
  const TIPS = { zSelect: '선택 도구 (V)', zHand: '손 도구 (H)', zOut: '축소 (Ctrl + -)', zIn: '확대 (Ctrl + +)', zFitPage: '페이지 맞춤 (Ctrl + 0)', zFitW: '너비 맞춤 (Ctrl + 2)', btnSave: '저장 (Ctrl + S)', btnOpen: '다른 파일 열기 (Ctrl + O)', btnUndo: '실행 취소 (Ctrl + Z)', btnRedo: '다시 실행 (Ctrl + Y)' };
  const apply = () => {
    for (const [id, t] of Object.entries(TIPS)) { const b = document.getElementById(id); if (b && b.title !== t) b.title = t; }
    document.querySelectorAll('button[aria-label]:not([title])').forEach(b => { b.title = b.getAttribute('aria-label'); });
  };
  apply(); new MutationObserver(apply).observe(document.body, { childList: true, subtree: true });
}
