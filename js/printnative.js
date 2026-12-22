// 설치 앱 인쇄: Windows 인쇄 창은 이 앱의 미리보기를 지원하지 않으므로 띄우지 않는다.
// 앱 안에서 프린터·매수·양면·색을 고른 뒤, 쪽을 그림으로 그려 메인 프로세스가 바로 인쇄한다.
import { h, busy, modal, toast } from './state.js';
import { openPdfjs, killPdf } from './doc.js';

const DPI = 200;
const KEY = 'pdfg.printer';

function askOptions(printers) {
  return new Promise(resolve => {
    let done = false;
    const saved = (() => { try { return localStorage.getItem(KEY); } catch { return null; } })();
    const cur = printers.find(p => p.name === saved) || printers.find(p => p.isDefault) || printers[0];
    const sel = (opts, value) => { const s = h('select', { class: 'inp' }, opts.map(([v, t]) => h('option', { value: v }, t))); if (value != null) s.value = value; return s; };
    const printer = sel(printers.map(p => [p.name, p.displayName || p.name]), cur.name);
    const copies = h('input', { type: 'number', class: 'inp', min: 1, max: 99, value: 1 });
    const duplex = sel([['simplex', '단면'], ['longEdge', '양면 (긴 쪽으로 넘김)'], ['shortEdge', '양면 (짧은 쪽으로 넘김)']], 'simplex');
    const color = sel([['color', '컬러'], ['mono', '흑백']], 'color');
    const row = (label, el) => h('label', { style: { display: 'grid', gridTemplateColumns: '90px 1fr', alignItems: 'center', gap: '10px', marginBottom: '10px' } }, h('span', {}, label), el);
    modal({
      title: '프린터 선택',
      body: [row('프린터', printer), row('매수', copies), row('양면', duplex), row('색', color)],
      actions: [
        { label: '취소', kind: 'ghost' },
        { label: '인쇄', kind: 'primary', run: () => {
          done = true;
          try { localStorage.setItem(KEY, printer.value); } catch { /* 기억하지 못해도 인쇄는 된다 */ }
          resolve({ deviceName: printer.value, copies: Math.max(1, Math.min(99, Math.round(+copies.value) || 1)), duplexMode: duplex.value, color: color.value === 'color' });
        } },
      ],
      onClose: () => { if (!done) resolve(null); },
    });
  });
}

// 각 쪽을 JPEG 로. 첫 쪽과 가로·세로가 다른 쪽은 90도 돌려 같은 용지에 맞춘다
async function renderPages(bytes, bz) {
  const pdf = await openPdfjs(bytes);
  try {
    const pages = [];
    let paper = null;
    for (let i = 1; i <= pdf.numPages; i++) {
      if (bz.cancelled) return null;
      bz.set(`인쇄할 쪽을 준비하는 중… ${i}/${pdf.numPages}쪽`, (i - 1) / pdf.numPages);
      const page = await pdf.getPage(i);
      const base = page.getViewport({ scale: 1 });
      if (!paper) paper = { w: base.width, h: base.height };
      const turn = (base.width > base.height) !== (paper.w > paper.h);
      const vp = page.getViewport({ scale: DPI / 72, rotation: (page.rotate + (turn ? 90 : 0)) % 360 });
      const cv = document.createElement('canvas');
      cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      await page.render({ canvasContext: cv.getContext('2d'), canvas: cv, viewport: vp, intent: 'print' }).promise;
      const blob = await new Promise(res => cv.toBlob(res, 'image/jpeg', 0.92));
      cv.width = cv.height = 0;
      if (!blob) throw new Error(i + '쪽을 그림으로 만들지 못했습니다');
      pages.push(new Uint8Array(await blob.arrayBuffer()));
    }
    return { pages, widthMm: paper.w * 25.4 / 72, heightMm: paper.h * 25.4 / 72 };
  } finally { killPdf(pdf); }
}

export async function printViaApp(bytes) {
  const api = window.electronAPI;
  const printers = await api.listPrinters();
  if (!printers.length) { toast('설치된 프린터가 없습니다', 'err'); return; }
  const opts = await askOptions(printers);
  if (!opts) return;
  let sent = false, abort;
  const aborted = new Promise(res => { abort = res; });
  const bz = busy('인쇄 준비 중…', { onCancel: () => { if (sent) api.cancelPrint(); abort({ status: 'cancelled' }); } });
  try {
    const job = await Promise.race([renderPages(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), bz), aborted]);
    if (!job?.pages || bz.cancelled) { toast('인쇄를 취소했습니다'); return; }
    bz.set('프린터로 보내는 중…', 1);
    sent = true;
    const r = await Promise.race([api.printPages({ ...job, ...opts }), aborted]);
    if (r?.status === 'printed') toast('인쇄를 보냈습니다');
    else if (r?.status === 'cancelled') toast('인쇄를 취소했습니다. 이미 프린터로 넘어간 분량은 인쇄될 수 있습니다');
    else toast('인쇄하지 못했습니다: ' + (r?.reason || '알 수 없는 오류'), 'err');
  } catch (e) {
    console.error(e); toast('인쇄하지 못했습니다: ' + (e?.message || e), 'err');
  } finally { bz.close(); }
}
