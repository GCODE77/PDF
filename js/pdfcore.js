// PDF 처리 코어 (pdf-lib / pdf.js 래퍼). 모든 처리는 브라우저 안에서만 이루어집니다.
import { fontBytes, hasBold, measure, baseOf } from './textfonts.js';
const L = window.PDFLib;
const { PDFDocument, degrees, rgb, BlendMode, LineCapStyle, beginMarkedContent, endMarkedContent, decodePDFRawStream, PDFName, PDFRawStream, PDFArray, PDFDict, PDFRef, PDFNull, PDFNumber, PDFStream } = L;

export const WM_TAG = 'JVMWM';
export const FS = 4 / 3;                     // 100% 배율 = 1pt 당 4/3 css px (96dpi)
export const LH = 1.3;                       // 텍스트 줄 간격(배)
export const BASE = 1.086;                   // 첫 줄 기준선 위치(배) — Noto Sans KR 기준

// ---------- 폰트 ----------
const fbytes = {};
async function fontData(bold) {
  const k = bold ? 'b' : 'r';
  if (!fbytes[k]) {
    const r = await fetch(`vendor/fonts/NotoSansKR-${bold ? 'Bold' : 'Regular'}.ttf`);
    if (!r.ok) throw new Error('글꼴을 불러오지 못했습니다');
    fbytes[k] = new Uint8Array(await r.arrayBuffer());
  }
  return fbytes[k];
}
// 사용한 글자만 남긴 TrueType 서브셋을 직접 만든다 (글리프 번호는 원본과 동일하게 유지)
const fkMap = new WeakMap();
export async function subsetFont(bold, text) { return subsetBytes(await fontData(bold), text); }
export function subsetBytes(data, text) {
  const fk = fkMap.get(data) || (fkMap.set(data, window.fontkit.create(data)), fkMap.get(data));
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const T = {};
  for (let i = 0, n = dv.getUint16(4); i < n; i++) {
    const o = 12 + i * 16;
    T[String.fromCharCode(...data.subarray(o, o + 4))] = { off: dv.getUint32(o + 8), len: dv.getUint32(o + 12) };
  }
  const locFmt = dv.getInt16(T.head.off + 50), numGlyphs = dv.getUint16(T.maxp.off + 4);
  const loca = [];
  for (let i = 0; i <= numGlyphs; i++) loca.push(locFmt ? dv.getUint32(T.loca.off + i * 4) : dv.getUint16(T.loca.off + i * 2) * 2);
  const keep = new Set();
  const add = id => {
    if (keep.has(id) || id >= numGlyphs) return;
    keep.add(id);
    const s = loca[id], e = loca[id + 1];
    if (e - s < 10) return;
    const go = T.glyf.off + s;
    if (dv.getInt16(go) < 0) {            // 합성 글리프: 구성 요소도 포함
      let p = go + 10;
      for (;;) {
        const fl = dv.getUint16(p); add(dv.getUint16(p + 2));
        p += 4 + (fl & 1 ? 4 : 2);
        if (fl & 8) p += 2; else if (fl & 0x40) p += 4; else if (fl & 0x80) p += 8;
        if (!(fl & 0x20)) break;
      }
    }
  };
  add(0);
  const cmap = [];
  for (const ch of new Set(text)) {
    const cp = ch.codePointAt(0), g = fk.glyphForCodePoint(cp);
    if (g && g.id) { cmap.push([cp, g.id]); add(g.id); }
  }
  cmap.sort((a, b) => a[0] - b[0]);
  // glyf / loca
  const parts = [], nl = new Uint32Array(numGlyphs + 1);
  let pos = 0;
  for (let i = 0; i < numGlyphs; i++) {
    nl[i] = pos;
    if (!keep.has(i)) continue;
    const s = loca[i], e = loca[i + 1];
    if (e <= s) continue;
    parts.push(data.subarray(T.glyf.off + s, T.glyf.off + e)); pos += e - s;
    const pad = (4 - pos % 4) % 4;
    if (pad) { parts.push(new Uint8Array(pad)); pos += pad; }
  }
  nl[numGlyphs] = pos;
  const glyf = new Uint8Array(pos); let q = 0;
  for (const p of parts) { glyf.set(p, q); q += p.length; }
  const locaB = new Uint8Array((numGlyphs + 1) * 4), ldv = new DataView(locaB.buffer);
  nl.forEach((v, i) => ldv.setUint32(i * 4, v));
  const head = data.slice(T.head.off, T.head.off + T.head.len);
  new DataView(head.buffer).setInt16(50, 1); new DataView(head.buffer).setUint32(8, 0);
  // cmap (format 12)
  const cm = new Uint8Array(12 + 16 + cmap.length * 12), cd = new DataView(cm.buffer);
  cd.setUint16(2, 1); cd.setUint16(4, 3); cd.setUint16(6, 10); cd.setUint32(8, 12);
  cd.setUint16(12, 12); cd.setUint32(16, 16 + cmap.length * 12); cd.setUint32(24, cmap.length);
  cmap.forEach(([cp, gid], i) => { const o = 28 + i * 12; cd.setUint32(o, cp); cd.setUint32(o + 4, cp); cd.setUint32(o + 8, gid); });
  const tabs = { head, cmap: cm, glyf, loca: locaB };
  for (const t of ['OS/2', 'hhea', 'hmtx', 'maxp', 'name', 'post', 'prep', 'cvt ', 'fpgm'])
    if (T[t]) tabs[t] = data.subarray(T[t].off, T[t].off + T[t].len);
  const tags = Object.keys(tabs).sort(), n = tags.length;
  let off = 12 + n * 16;
  const out = new Uint8Array(off + tags.reduce((a, t) => a + ((tabs[t].length + 3) & ~3), 0)), od = new DataView(out.buffer);
  od.setUint32(0, 0x00010000); od.setUint16(4, n);
  const es = Math.floor(Math.log2(n));
  od.setUint16(6, 16 << es); od.setUint16(8, es); od.setUint16(10, n * 16 - (16 << es));
  tags.forEach((t, i) => {
    const b = tabs[t], r = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[r + k] = t.charCodeAt(k);
    let sum = 0;
    const padded = new Uint8Array((b.length + 3) & ~3); padded.set(b);
    const pd = new DataView(padded.buffer);
    for (let k = 0; k < padded.length; k += 4) sum = (sum + pd.getUint32(k)) >>> 0;
    od.setUint32(r + 4, sum); od.setUint32(r + 8, off); od.setUint32(r + 12, b.length);
    out.set(padded, off); off += padded.length;
  });
  return out;
}
export async function embedKR(doc, bold, text) {
  if (!doc.__fk) { doc.registerFontkit(window.fontkit); doc.__fk = true; }
  return doc.embedFont(await subsetFont(bold, text), { subset: false });
}

// 글꼴 id(textfonts.js)로 글꼴을 문서에 넣는다. 서브셋이 안 되는 글꼴(OTF 등)은 통째로 넣는다
export async function embedFontById(doc, id, bold, text) {
  if (!id || id === 'noto') return embedKR(doc, bold, text);
  const data = await fontBytes(id, bold);
  if (!doc.__fk) { doc.registerFontkit(window.fontkit); doc.__fk = true; }
  try { return await doc.embedFont(subsetBytes(data, text), { subset: false }); }
  catch { return doc.embedFont(data, { subset: false }); }
}

export const hex = c => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c || '') || [0, '000000'];
  const n = parseInt(m[1], 16);
  return rgb((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255);
};

// ---------- 페이지 좌표 (화면 좌표(좌상단, pt) -> PDF 사용자 좌표) ----------
export function geom(page) {
  const b = page.getCropBox();
  const r = ((page.getRotation().angle % 360) + 360) % 360;
  const { x: x0, y: y0, width: W, height: H } = b;
  const dw = r % 180 ? H : W, dh = r % 180 ? W : H;
  const d2p = (dx, dy) => r === 0 ? [x0 + dx, y0 + H - dy]
    : r === 90 ? [x0 + dy, y0 + dx]
    : r === 180 ? [x0 + W - dx, y0 + dy]
    : [x0 + W - dy, y0 + H - dx];
  return { r, dw, dh, d2p };
}

const dataToBytes = d => Uint8Array.from(atob(d.split(',')[1]), c => c.charCodeAt(0));

// ---------- 편집 내용(텍스트·서명·도형 등)을 PDF에 굽기 ----------
export async function flatten(bytes, overlays, imgs) {
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();
  const imgCache = {};
  const need = {}, kr = {};
  const keyOf = o => (o.font || 'noto') + '|' + (o.bold && hasBold(o.font || 'noto') ? 1 : 0);
  for (const list of Object.values(overlays)) for (const o of list) if (o.type === 'text') { const set = need[keyOf(o)] ||= new Set(); for (const ch of o.text) set.add(ch); }
  const fbNeed = [new Set(), new Set()], fb = [], charsOf = new Map();
  for (const [k, set] of Object.entries(need)) {
    const [fid, b] = k.split('|');
    kr[k] = await embedFontById(doc, fid, b === '1', [...set].join(''));
    try { await measure(fid, b === '1'); } catch { /* 기준선은 기본값 사용 */ }
    if (fid !== 'noto') {                       // 이 글꼴에 없는 글자(주로 한글)는 기본 글꼴로 대신 그린다
      let cs; try { cs = new Set(kr[k].getCharacterSet()); } catch { cs = null; }
      charsOf.set(kr[k], cs);
      if (cs) for (const ch of set) if (!/\s/.test(ch) && !cs.has(ch.codePointAt(0))) fbNeed[b === '1' ? 1 : 0].add(ch);
    }
  }
  for (const k of [0, 1]) if (fbNeed[k].size) fb[k] = await embedKR(doc, !!k, [...fbNeed[k]].join(''));
  const splitFont = (line, font, bold) => {
    const cs = charsOf.get(font), alt = fb[bold ? 1 : 0];
    if (!cs || !alt) return [{ text: line, font }];
    const segs = [];
    for (const ch of line) {
      const f = (/\s/.test(ch) || cs.has(ch.codePointAt(0))) ? font : alt;
      if (segs.length && segs[segs.length - 1].font === f) segs[segs.length - 1].text += ch; else segs.push({ text: ch, font: f });
    }
    return segs;
  };
  let anyKill = false;
  for (const [pi, list] of Object.entries(overlays)) {
    const page = pages[+pi];
    if (!page || !list.length) continue;
    const g = geom(page);
    // 본문 수정·교정: 원본 글자를 PDF 내부에서 실제로 지운다 (실패해도 위에 덮는 방식으로 가려짐)
    const kills = list.filter(o => (o.type === 'whiteout' && o.edit) || o.type === 'redact');
    if (kills.length) anyKill = true;
    if (kills.length) { try { stripPageText(doc, page, kills.map(o => ({ x: o.x, y: o.y, w: o.w, h: o.h, by: o.type === 'whiteout' ? o.by : undefined, size: o.size }))); } catch (e) { console.warn('원본 글자 제거 실패', e); } }
    for (const o of list) {
      const ang = degrees(g.r);
      if (o.type === 'highlight' && o.ls) {
        const yy = o.ls === 'underline' ? o.y + o.h * 0.92 : o.y + o.h * 0.55;
        const a = g.d2p(o.x, yy), c = g.d2p(o.x + o.w, yy);
        page.drawLine({ start: { x: a[0], y: a[1] }, end: { x: c[0], y: c[1] }, thickness: Math.max(0.8, o.h * 0.07), color: hex(o.color) });
      } else if (o.type === 'shape') {
        const sw = o.sw || 2, col = hex(o.color);
        if (o.shape === 'rect') { const [px, py] = g.d2p(o.x, o.y + o.h); page.drawRectangle({ x: px, y: py, width: o.w, height: o.h, rotate: ang, borderColor: col, borderWidth: sw }); }
        else if (o.shape === 'ellipse') { const [cx, cy] = g.d2p(o.x + o.w / 2, o.y + o.h / 2); const sw90 = g.r % 180; page.drawEllipse({ x: cx, y: cy, xScale: (sw90 ? o.h : o.w) / 2, yScale: (sw90 ? o.w : o.h) / 2, borderColor: col, borderWidth: sw }); }
        else {
          const s0 = [o.fx ? o.x + o.w : o.x, o.fy ? o.y + o.h : o.y], e0 = [o.fx ? o.x : o.x + o.w, o.fy ? o.y : o.y + o.h];
          const a = g.d2p(...s0), c = g.d2p(...e0);
          page.drawLine({ start: { x: a[0], y: a[1] }, end: { x: c[0], y: c[1] }, thickness: sw, color: col, lineCap: LineCapStyle.Round });
          if (o.shape === 'arrow') {
            const an = Math.atan2(e0[1] - s0[1], e0[0] - s0[0]), Ln = Math.max(8, sw * 4);
            for (const d of [-0.45, 0.45]) { const t = g.d2p(e0[0] - Ln * Math.cos(an + d), e0[1] - Ln * Math.sin(an + d)); page.drawLine({ start: { x: c[0], y: c[1] }, end: { x: t[0], y: t[1] }, thickness: sw, color: col, lineCap: LineCapStyle.Round }); }
          }
        }
      } else if (o.type === 'whiteout' || o.type === 'highlight' || o.type === 'redact') {
        const [px, py] = g.d2p(o.x, o.y + o.h);
        page.drawRectangle({
          x: px, y: py, width: o.w, height: o.h, rotate: ang, color: hex(o.color),
          opacity: o.type === 'highlight' ? 0.4 : 1,
          blendMode: o.type === 'highlight' ? BlendMode.Multiply : BlendMode.Normal,
        });
      } else if (o.type === 'text') {
        const fid = o.font || 'noto', font = kr[keyOf(o)], faux = o.bold && !hasBold(fid);
        const base = baseOf(fid, o.bold && hasBold(fid));
        const pad = o.bg ? 4 : 2;
        // 사용자가 돌린 각도(화면 시계방향): 상자 중심을 기준으로 모든 점을 돌리고, 글자 방향도 같이 돌린다
        const rotT = o.rot || 0, th = rotT * Math.PI / 180, cs = Math.cos(th), sn = Math.sin(th);
        const ccx = o.x + o.w / 2, ccy = o.y + o.h / 2;
        const R = (x, y) => (rotT ? [ccx + (x - ccx) * cs - (y - ccy) * sn, ccy + (x - ccx) * sn + (y - ccy) * cs] : [x, y]);
        const angT = rotT ? degrees(g.r - rotT) : ang;
        if (o.bg) {
          const [px, py] = g.d2p(...R(o.x, o.y + o.h));
          page.drawRectangle({ x: px, y: py, width: o.w, height: o.h, rotate: angT, color: hex(o.bg), opacity: o.bgA ?? 1, borderColor: hex('#e0c200'), borderOpacity: o.bgA ?? 1, borderWidth: 0.5 });
        }
        o.text.split('\n').forEach((line, i) => {
          if (!line.trim()) return;
          const bx = o.x + pad, by = o.y + pad + i * LH * o.size + base * o.size;
          let cx = bx;
          for (const sg of splitFont(line, font, o.bold && hasBold(fid))) {
            const [px, py] = g.d2p(...R(cx, by));
            const opt = { x: px, y: py, size: o.size, font: sg.font, color: hex(o.color), rotate: angT };
            if (o.italic) opt.ySkew = degrees(12);
            page.drawText(sg.text, opt);
            if (faux) { const [qx, qy] = g.d2p(...R(cx + o.size * 0.025, by)); page.drawText(sg.text, { ...opt, x: qx, y: qy }); }
            cx += sg.font.widthOfTextAtSize(sg.text, o.size);
          }
          if (o.underline || o.strike) {
            const w = cx - bx, lth = Math.max(0.6, o.size * 0.06);
            for (const dy of [o.underline ? o.size * 0.14 : null, o.strike ? -o.size * 0.3 : null]) {
              if (dy == null) continue;
              const a = g.d2p(...R(bx, by + dy)), c = g.d2p(...R(bx + w, by + dy));
              page.drawLine({ start: { x: a[0], y: a[1] }, end: { x: c[0], y: c[1] }, thickness: lth, color: hex(o.color) });
            }
          }
        });
      } else if (o.type === 'image') {
        const d = imgs[o.img];
        if (!d) continue;
        if (!imgCache[o.img]) imgCache[o.img] = /^data:image\/png/.test(d) ? await doc.embedPng(dataToBytes(d)) : await doc.embedJpg(dataToBytes(d));
        let [px, py] = g.d2p(o.x, o.y + o.h), rt = ang;
        if (o.rot) {      // 사용자가 돌린 각도: 개체 중심을 기준으로 회전 (화면은 시계방향, PDF는 반시계)
          const phi = (g.r - o.rot) * Math.PI / 180, [cx, cy] = g.d2p(o.x + o.w / 2, o.y + o.h / 2);
          px = cx + (-o.w / 2) * Math.cos(phi) + (o.h / 2) * Math.sin(phi);
          py = cy + (-o.w / 2) * Math.sin(phi) - (o.h / 2) * Math.cos(phi);
          rt = degrees(g.r - o.rot);
        }
        page.drawImage(imgCache[o.img], { x: px, y: py, width: o.w, height: o.h, rotate: rt, opacity: o.opacity ?? 1 });
      } else if (o.type === 'ink') {
        const p = o.pts.map(([x, y]) => g.d2p(x, y));
        for (let i = 1; i < p.length; i++)
          page.drawLine({ start: { x: p[i - 1][0], y: p[i - 1][1] }, end: { x: p[i][0], y: p[i][1] }, thickness: o.sw, color: hex(o.color), lineCap: LineCapStyle.Round });
        if (p.length === 1) page.drawCircle({ x: p[0][0], y: p[0][1], size: o.sw / 2, color: hex(o.color) });
      }
    }
  }
  // 바꿔 낀 콘텐츠 스트림의 옛 원본(글자)이 파일에 남지 않게. 글자 제거(교정·본문 수정)가 있으면 정리 실패 때 저장을 멈춘다
  return finalizeSave(doc, {}, { strict: anyKill });
}

// ---------- 페이지 구성 ----------
// plan: [{src, rot}] 또는 [{blank:true,w,h}]
// 새 문서로 복사하지 않고 원본 문서 안에서 쪽 트리만 다시 짠다: 책갈피·양식 칸·제목 정보가 그대로 남는다.
// 빠진 쪽의 내용은 finalizeSave(pruneUnreachable)가 지우며, 빠진 쪽이 있으면 정리에 실패했을 때 저장하지 않는다(strict).
const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];
function pushDownInherited(pages) {
  for (const { node } of pages) {
    for (const k of INHERITED) if (!node.get(N(k))) { const v = node.getInheritableAttribute(N(k)); if (v !== undefined) node.set(N(k), v); }
    node.set(N('Type'), N('Page'));
  }
}
function setPageTree(doc, order) {                      // order: 쪽 참조 목록. 한 단계짜리 트리로 바꾼다(물려받던 값은 먼저 쪽에 적어 둘 것)
  const ctx = doc.context, rootRef = doc.catalog.get(N('Pages')), root = ctx.lookup(rootRef);
  root.set(N('Kids'), ctx.obj(order));
  root.set(N('Count'), PDFNumber.of(order.length));
  for (const k of INHERITED) root.delete(N(k));
  for (const r of order) ctx.lookup(r).set(N('Parent'), rootRef);
}
export async function applyPlan(bytes, plan) {
  const doc = await PDFDocument.load(bytes);
  const ctx = doc.context, N = s => PDFName.of(s);
  const pages = doc.getPages().map(p => ({ ref: p.ref, node: p.node, angle: p.getRotation().angle }));
  // 트리를 다시 짜기 전에 상위 노드에서 물려받던 값을 각 쪽에 직접 적는다
  pushDownInherited(pages);
  const rootRef = doc.catalog.get(N('Pages'));
  const used = new Set(), order = [];
  for (const it of plan) {
    if (it.blank) {
      const leaf = L.PDFPageLeaf.withContextAndParent(ctx, rootRef);
      leaf.set(N('MediaBox'), ctx.obj([0, 0, it.w, it.h]));
      leaf.set(N('Resources'), ctx.obj({}));
      order.push(ctx.register(leaf));
      continue;
    }
    const src = pages[it.src];
    const dup = used.has(it.src);
    used.add(it.src);
    const ref = dup ? duplicatePage(doc, src) : src.ref;
    if (it.rot || dup) ctx.lookup(ref).set(N('Rotate'), PDFNumber.of(((src.angle + (it.rot || 0)) % 360 + 360) % 360));
    order.push(ref);
  }
  setPageTree(doc, order);

  const removed = pages.some((_, i) => !used.has(i));
  const sameOrder = plan.every((p, i) => !p.blank && (i === 0 || p.src > plan[i - 1].src));
  if (!sameOrder) doc.catalog.delete(N('PageLabels'));            // 쪽 번호 표기는 순서 기준이라 어긋난다
  if (removed) dropRemovedPageData(doc, order);
  return finalizeSave(doc, {}, { strict: removed, message: '지운 쪽의 내용을 파일에서 완전히 지우는 정리에 실패해 작업을 멈췄습니다' });
}

// 같은 쪽을 한 번 더 넣을 때: 쪽 사전·자원 사전·주석은 따로 만들고 내용 스트림·글꼴·그림은 함께 쓴다.
// 양식 칸은 같은 칸의 위젯이면 값을 함께 쓰고, 칸 자체(/T)면 이름 뒤에 _2 를 붙인 별도 칸이 된다.
function duplicatePage(doc, src) {
  const ctx = doc.context, N = s => PDFName.of(s);
  const page = src.node.clone(ctx), pageRef = ctx.register(page);
  for (const k of ['StructParents', 'B']) page.delete(N(k));
  const c = page.lookup(N('Contents'));
  if (c instanceof PDFArray) page.set(N('Contents'), c.clone(ctx));
  const res = page.lookup(N('Resources'));
  if (res instanceof PDFDict) {
    const r2 = res.clone(ctx);
    for (const [k, v] of res.entries()) { const d = ctx.lookup(v); if (d instanceof PDFDict && !(d instanceof PDFStream)) r2.set(k, d.clone(ctx)); }
    page.set(N('Resources'), r2);
  }
  const annots = page.lookup(N('Annots'));
  if (!(annots instanceof PDFArray)) return pageRef;
  const out = ctx.obj([]), map = new Map(), copies = [];
  for (const entry of annots.asArray()) {
    const an = ctx.lookup(entry);
    if (!(an instanceof PDFDict)) continue;
    const copy = an.clone(ctx);
    copy.delete(N('StructParent'));
    copy.set(N('P'), pageRef);
    const ref = entry instanceof PDFRef ? ctx.register(copy) : null;
    out.push(ref || copy);
    if (ref) map.set(entry.toString(), ref);
    copies.push(copy);
    if (ref && copy.get(N('Subtype')) === N('Widget')) linkWidgetCopy(doc, entry, ref, copy);
  }
  for (const copy of copies) {
    const keys = copy.get(N('Subtype')) === N('Widget') ? [] : ['Popup', 'IRT', 'Parent'];
    for (const k of keys) { const v = copy.get(N(k)); if (v instanceof PDFRef && map.has(v.toString())) copy.set(N(k), map.get(v.toString())); }
  }
  page.set(N('Annots'), out);
  return pageRef;
}

function linkWidgetCopy(doc, oldRef, newRef, copy) {
  const ctx = doc.context, N = s => PDFName.of(s);
  const parentRef = copy.get(N('Parent'));
  const parent = parentRef ? ctx.lookup(parentRef) : null;
  const list = parent ? parent.lookup(N('Kids')) : doc.catalog.lookup(N('AcroForm'))?.lookup(N('Fields'));
  if (!(list instanceof PDFArray)) return;
  const at = list.asArray().findIndex(r => String(r) === oldRef.toString());
  if (at < 0) return;
  if (copy.get(N('T'))) {                               // 칸 자체: 이름이 겹치지 않는 별도 칸
    const nameOf = d => { const t = d instanceof PDFDict ? d.lookup(N('T')) : null; return t?.decodeText ? t.decodeText() : ''; };
    const taken = new Set(list.asArray().map(r => nameOf(ctx.lookup(r))));
    const base = nameOf(copy);
    let n = 2; while (taken.has(`${base}_${n}`)) n++;
    copy.set(N('T'), L.PDFHexString.fromText(`${base}_${n}`));
  } else {
    const opt = parent?.lookup(N('Opt'));               // 선택 단추 그룹의 값 목록은 위젯 순서를 따른다
    if (opt instanceof PDFArray && at < opt.size()) opt.push(opt.get(at));
  }
  list.push(newRef);
}

// 이름 트리의 [이름 개체, 값] 목록
function nameTree(root) {
  const out = [];
  const walk = (node, depth) => {
    if (!(node instanceof PDFDict) || depth > 32) return;
    const names = node.lookup(N('Names'));
    if (names instanceof PDFArray) for (let i = 0; i + 1 < names.size(); i += 2) { const key = names.lookup(i); if (key?.decodeText) out.push([key, names.get(i + 1)]); }
    const kids = node.lookup(N('Kids'));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) walk(kids.lookup(i), depth + 1);
  };
  walk(root, 0);
  return out;
}
const docNames = (doc, kind) => { const n = doc.catalog.lookup(N('Names')); return n instanceof PDFDict ? nameTree(n.lookup(N(kind))) : []; };
// 이름 목적지 모음: /Dests 사전과 /Names /Dests 이름 트리 (이름 → 목적지)
function namedDests(doc) {
  const named = new Map(), dests = doc.catalog.lookup(N('Dests'));
  if (dests instanceof PDFDict) for (const [k, v] of dests.entries()) named.set(k.decodeText(), v);
  for (const [k, v] of docNames(doc, 'Dests')) named.set(k.decodeText(), v);
  return named;
}

// 빠진 쪽이 있을 때: 쪽 밖에 남아 그 쪽 글자를 담을 수 있는 것(태그 구조의 대체 글, XFA, 그 쪽을 가리키는 책갈피)을 지운다
function dropRemovedPageData(doc, order) {
  const ctx = doc.context, cat = doc.catalog, N = s => PDFName.of(s);
  for (const k of ['StructTreeRoot', 'MarkInfo', 'Threads']) cat.delete(N(k));
  for (const r of order) { const p = ctx.lookup(r); p.delete(N('B')); p.delete(N('StructParents')); }
  cat.lookup(N('AcroForm'))?.delete(N('XFA'));
  const kept = new Set(order.map(String));

  const named = namedDests(doc);
  const gone = dest => {                                 // 목적지가 빠진 쪽인가
    let d = ctx.lookup(dest);
    if (d && d.decodeText) d = ctx.lookup(named.get(d.decodeText()));
    if (d instanceof PDFDict) d = d.lookup(N('D'));
    if (!(d instanceof PDFArray) || !d.size()) return false;
    const t = d.get(0);
    return t === PDFNull || (t instanceof PDFRef && !kept.has(t.toString()));
  };
  const itemGone = item => {
    if (item.get(N('Dest'))) return gone(item.get(N('Dest')));
    const a = item.lookup(N('A'));
    return a instanceof PDFDict && a.get(N('S')) === N('GoTo') && gone(a.get(N('D')));
  };

  const oa = cat.lookup(N('OpenAction'));
  if (oa instanceof PDFArray ? gone(oa) : oa instanceof PDFDict && oa.get(N('S')) === N('GoTo') && gone(oa.get(N('D')))) cat.delete(N('OpenAction'));

  // 책갈피: 빠진 쪽을 가리키는 항목은 제목째 지우고, 그 아래의 남는 항목은 한 단계 올린다
  const seen = new Set();
  const prune = (ref, item) => {
    const list = [];
    for (let r = item.get(N('First')); r instanceof PDFRef && !seen.has(r.toString());) {
      seen.add(r.toString());
      const child = ctx.lookup(r);
      if (!(child instanceof PDFDict)) break;
      const next = child.get(N('Next'));
      const sub = prune(r, child);
      if (itemGone(child)) list.push(...sub); else list.push([r, child]);
      r = next;
    }
    const old = item.lookup(N('Count'));
    const closed = old instanceof PDFNumber && old.asNumber() < 0;
    for (const k of ['First', 'Last', 'Count']) item.delete(N(k));
    list.forEach(([r, child], i) => {
      child.set(N('Parent'), ref);
      if (i) child.set(N('Prev'), list[i - 1][0]); else child.delete(N('Prev'));
      if (i < list.length - 1) child.set(N('Next'), list[i + 1][0]); else child.delete(N('Next'));
    });
    if (list.length) {
      item.set(N('First'), list[0][0]); item.set(N('Last'), list[list.length - 1][0]);
      const visible = list.reduce((n, [, child]) => { const c = child.lookup(N('Count')); return n + 1 + (c instanceof PDFNumber && c.asNumber() > 0 ? c.asNumber() : 0); }, 0);
      item.set(N('Count'), PDFNumber.of(closed ? -list.length : visible));
    }
    return list;
  };
  const olRef = cat.get(N('Outlines')), ol = cat.lookup(N('Outlines'));
  if (olRef instanceof PDFRef && ol instanceof PDFDict) prune(olRef, ol);
}

export const extractPages = (bytes, idxs) => applyPlan(bytes, idxs.map(src => ({ src, rot: 0 })));

// ---------- 파일 합치기 · 끼워 넣기 ----------
// copyPages 는 쪽만 옮겨 책갈피·양식 목록·이름 목적지 링크를 잃는다. 그래서 첫 파일(또는 열려 있는 문서)을 바탕으로 삼고,
// 나머지 파일마다 쪽·책갈피·입력칸·레이어·문서 스크립트에서 닿는 개체를 한 번에 옮겨 넣는다.
//  - 바탕 문서의 것(제목 정보·책갈피·입력칸·레이어·스크립트·첨부·보기 설정)은 그 자리에 그대로 남는다
//  - 이름·쪽 번호로 적힌 링크와 책갈피 목적지는 실제 쪽 참조로 바꾼다(파일끼리 목적지 이름이 겹쳐도 섞이지 않게)
//  - 입력칸 이름이 앞 파일과 겹치면 뒤 파일 쪽에 _2, _3 을 붙이고, 그 파일의 계산식·초기화 동작 속 이름도 함께 바꾼다. 문서 스크립트와 그 함수 이름도 같다
//  - 뒤 파일의 제목 정보·태그 구조·첨부 파일·열 때 동작, 모든 파일의 XFA·쪽 번호 표기는 남지 않는다. 서명값은 어차피 무효라 뺀다(모양은 남는다)
export async function mergePdfs(list, prog) {      // prog 가 예외를 던지면 거기서 중단한다(취소)
  let out, acc;
  for (const [n, b] of list.entries()) {
    if (prog) { prog(n / list.length, `${n + 1} / ${list.length}개 파일을 합치는 중…`); await new Promise(r => setTimeout(r)); }
    const doc = await PDFDocument.load(b);
    if (n) appendDocument(out, acc, doc, acc.pages.length);
    else { out = doc; acc = startCombine(out); }
  }
  return finishCombine(out, acc);
}

export async function insertPdf(bytes, atIndex, otherBytes) {
  const doc = await PDFDocument.load(bytes), acc = startCombine(doc);
  // 책갈피는 끼워 넣는 자리보다 뒤쪽을 가리키는 첫 항목 앞에 넣는다
  const pos = new Map(acc.pages.map((r, i) => [r.toString(), i]));
  const k = acc.tops.findIndex(r => pos.get(outlineTarget(doc, acc.named, doc.context.lookup(r))) >= atIndex);
  if (k >= 0) acc.topAt = k;
  appendDocument(doc, acc, await PDFDocument.load(otherBytes), atIndex);
  return finishCombine(doc, acc);
}

const isSigValue = v => v instanceof PDFDict && !!(v.get(N('ByteRange')) || v.get(N('Type')) === N('Sig') || v.get(N('Type')) === N('DocTimeStamp'));
// 합치거나 끼워 넣으면 잃는 것이 있는 파일인가 (안내용). signed: 전자서명 값이 있음, xfa: XFA 양식
export async function combineLosses(src) {              // src: 바이트 또는 이미 읽은 PDFDocument
  const doc = src instanceof PDFDocument ? src : await PDFDocument.load(src, { updateMetadata: false });
  let signed = false;
  for (const [, o] of doc.context.enumerateIndirectObjects()) if (o instanceof PDFDict && (isSigValue(o) || isSigValue(o.lookup(N('V'))))) { signed = true; break; }
  const af = doc.catalog.lookup(N('AcroForm'));
  return { signed, xfa: af instanceof PDFDict && !!af.get(N('XFA')) };
}

// 책갈피 항목이 가리키는 쪽 참조(문자열), 모르면 undefined
function outlineTarget(doc, named, item) {
  let d = item.lookup(N('Dest'));
  if (!d) { const a = item.lookup(N('A')); if (a instanceof PDFDict && a.get(N('S')) === N('GoTo')) d = a.lookup(N('D')); }
  if (d?.decodeText) d = doc.context.lookup(named.get(d.decodeText()));
  if (d instanceof PDFDict) d = d.lookup(N('D'));
  return d instanceof PDFArray && d.size() ? String(d.get(0)) : undefined;
}

// 양식의 최상위 칸 목록. 양식 목록에 빠져 있는 입력칸도 챙긴다(예전 판으로 합친 파일 등)
function formRoots(doc, pages) {
  const ctx = doc.context, form = doc.catalog.lookup(N('AcroForm')), af = form instanceof PDFDict ? form : null;
  const listed = af?.lookup(N('Fields'));
  const roots = listed instanceof PDFArray ? listed.asArray().filter(r => ctx.lookup(r) instanceof PDFDict) : [];
  const known = new Set(roots.map(String));
  for (const { node } of pages) {
    const annots = node.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    for (let r of annots.asArray()) {
      let d = ctx.lookup(r), typed = false;
      if (!(r instanceof PDFRef) || !(d instanceof PDFDict) || d.get(N('Subtype')) !== N('Widget')) continue;
      for (let depth = 0; depth < 32; depth++) {
        typed = typed || !!d.get(N('FT'));
        const up = d.get(N('Parent')), parent = up instanceof PDFRef ? ctx.lookup(up) : null;
        if (!(parent instanceof PDFDict)) break;
        r = up; d = parent;
      }
      if (typed && d.get(N('T')) && !known.has(String(r))) { known.add(String(r)); roots.push(r); }
    }
  }
  return { af, roots };
}
const fieldName = (ctx, r) => ctx.lookup(r).lookup(N('T'))?.decodeText?.() || '';
const wantsAppearances = af => String(af?.lookup(N('NeedAppearances'))) === 'true';

// 바탕 문서 준비: 합친 뒤 틀리게 되는 것을 걷어 내고, 뒤에 붙일 것과 견줄 이름·목록을 모은다
function startCombine(doc) {
  const ctx = doc.context, cat = doc.catalog, pages = doc.getPages();
  pushDownInherited(pages);
  // 쪽 번호로 적힌 목적지는 앞에 쪽이 끼면 밀리므로 쪽 참조로 바꾸고, 서명값은 뺀다
  const pin = d => { const p = d instanceof PDFArray && d.size() && d.get(0) instanceof PDFNumber ? pages[d.get(0).asNumber()] : null; if (p) d.set(0, p.ref); };
  const walk = o => {
    if (o instanceof PDFStream) o = o.dict;
    if (o instanceof PDFDict) {
      if (o.get(N('Dest'))) pin(o.lookup(N('Dest')));
      if (o.get(N('S')) === N('GoTo')) pin(o.lookup(N('D')));
      if (o.get(N('V')) && (o.get(N('FT')) === N('Sig') || isSigValue(o.lookup(N('V'))))) o.delete(N('V'));
      for (const [, v] of o.entries()) if (!(v instanceof PDFRef)) walk(v);
    } else if (o instanceof PDFArray) for (const v of o.asArray()) if (v instanceof PDFDict || v instanceof PDFArray) walk(v);
  };
  for (const [, o] of ctx.enumerateIndirectObjects()) walk(o);
  const named = namedDests(doc);
  for (const v of named.values()) { const d = ctx.lookup(v); pin(d instanceof PDFDict ? d.lookup(N('D')) : d); }
  pin(cat.lookup(N('OpenAction')));
  // 서명 권한·검증 자료, 순서 기준 쪽 번호 표기, 파일 묶음(포트폴리오) 화면: 합친 문서에는 맞지 않는다
  for (const k of ['Perms', 'DSS', 'PageLabels', 'NeedsRendering', 'Collection']) cat.delete(N(k));
  if (cat.lookup(N('MarkInfo')) instanceof PDFDict) cat.set(N('MarkInfo'), ctx.obj({ Marked: false }));   // 뒤에 붙는 쪽은 태그가 없다
  dropConformance(doc);

  const { af, roots } = formRoots(doc, pages);
  const acc = { pages: pages.map(p => p.ref), named, tops: [], topAt: null, topsAdded: false, scripts: [], scriptsAdded: false,
    fields: roots, names: new Set(roots.map(r => fieldName(ctx, r)).filter(Boolean)), order: [], dr: null, q: !!af?.get(N('Q')), flagged: [], unflagged: 0 };
  if (af) {
    for (const k of ['XFA', 'SigFlags']) af.delete(N(k));
    if (wantsAppearances(af)) acc.flagged.push(...roots); else acc.unflagged += roots.length;
  }
  const dr = af?.lookup(N('DR')), co = af?.lookup(N('CO'));
  acc.dr = dr instanceof PDFDict ? dr : ctx.obj({});
  if (co instanceof PDFArray) acc.order.push(...co.asArray());

  const ol = cat.lookup(N('Outlines'));
  acc.outline = ol instanceof PDFDict ? ol : ctx.obj({ Type: 'Outlines' });
  acc.outlineRef = ol instanceof PDFDict && cat.get(N('Outlines')) instanceof PDFRef ? cat.get(N('Outlines')) : ctx.register(acc.outline);
  acc.tops.push(...outlineTops(doc));
  for (const [key, value] of docNames(doc, 'JavaScript')) acc.scripts.push({ key, value, code: scriptText(ctx, ctx.lookup(value)) });
  return acc;
}
function outlineTops(doc) {
  const ctx = doc.context, ol = doc.catalog.lookup(N('Outlines')), seen = new Set(), tops = [];
  if (!(ol instanceof PDFDict)) return tops;
  for (let r = ol.get(N('First')); r instanceof PDFRef && !seen.has(r.toString());) {
    seen.add(r.toString());
    const item = ctx.lookup(r);
    if (!(item instanceof PDFDict)) break;
    tops.push(r);
    r = item.get(N('Next'));
  }
  return tops;
}
// XMP 의 PDF/A·PDF/UA·PDF/X 준수 표시를 뺀다 (합친 문서는 준수를 보장할 수 없고, 남으면 읽기 전용으로 열리기도 한다)
function dropConformance(doc) {
  const m = doc.catalog.lookup(N('Metadata'));
  if (!(m instanceof PDFRawStream)) return;
  try {
    const old = new TextDecoder('utf-8', { fatal: true }).decode(decodePDFRawStream(m).decode());
    const xml = old.replace(/<(pdfaid|pdfuaid|pdfxid):(\w+)\b[^>]*>[^<]*<\/\1:\2>|\s(?:pdfaid|pdfuaid|pdfxid):\w+\s*=\s*(?:"[^"]*"|'[^']*')/g, '');
    if (xml === old) return;
    const dict = m.dict.clone(doc.context);
    for (const k of ['Filter', 'DecodeParms']) dict.delete(N(k));
    const data = new TextEncoder().encode(xml);
    dict.set(N('Length'), PDFNumber.of(data.length));
    doc.catalog.set(N('Metadata'), doc.context.register(PDFRawStream.of(dict, data)));
  } catch { /* 읽을 수 없는 메타데이터는 그대로 */ }
}

async function finishCombine(out, acc) {
  const ctx = out.context, cat = out.catalog, { tops, fields, order, outline } = acc;
  setPageTree(out, acc.pages);
  if (acc.topsAdded) {
    let visible = 0;
    tops.forEach((ref, i) => {
      const item = ctx.lookup(ref), c = item.lookup(N('Count'));
      item.set(N('Parent'), acc.outlineRef);
      if (i) item.set(N('Prev'), tops[i - 1]); else item.delete(N('Prev'));
      if (i < tops.length - 1) item.set(N('Next'), tops[i + 1]); else item.delete(N('Next'));
      visible += 1 + (c instanceof PDFNumber && c.asNumber() > 0 ? c.asNumber() : 0);
    });
    outline.set(N('First'), tops[0]); outline.set(N('Last'), tops[tops.length - 1]);
    outline.set(N('Count'), PDFNumber.of(visible));
    cat.set(N('Outlines'), acc.outlineRef);
  }
  if (acc.scriptsAdded) {                                 // 이름 트리는 이름의 바이트 순서로 정렬돼 있어야 한다
    const cmp = (a, b) => { for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return a.length - b.length; };
    const list = acc.scripts.map(s => [s.key.asBytes(), s]).sort((a, b) => cmp(a[0], b[0]));
    const names = ctx.obj([]);
    for (const [, s] of list) { names.push(s.key); names.push(s.value); }
    let dict = cat.lookup(N('Names'));
    if (!(dict instanceof PDFDict)) { dict = ctx.obj({}); cat.set(N('Names'), dict); }
    dict.set(N('JavaScript'), ctx.register(ctx.obj({ Names: names })));
  }
  if (fields.length) {
    let af = cat.lookup(N('AcroForm'));
    if (!(af instanceof PDFDict)) { af = ctx.obj({}); cat.set(N('AcroForm'), ctx.register(af)); }
    af.set(N('Fields'), ctx.obj(fields));
    af.set(N('DR'), acc.dr);
    if (order.length) af.set(N('CO'), ctx.obj(order));
    af.delete(N('NeedAppearances'));
    // 「입력칸 모양 다시 그리기」 표시는 문서 전체에 걸린다. 표시가 없던 파일의 칸까지 다시 그려지지 않게,
    // 섞였을 때는 표시가 있던 파일의 칸만 여기서 그리고 표시는 뺀다
    if (acc.flagged.length && (!acc.unflagged || !await drawFields(out, acc.flagged))) af.set(N('NeedAppearances'), L.PDFBool.True);
  }
  return finalizeSave(out);
}

// roots 아래 칸들의 모양을 만든다. 모양 없이 남은 칸이 있으면 false
async function drawFields(doc, roots) {
  const ctx = doc.context, under = new Set();
  const collect = (r, depth = 0) => {
    if (under.has(String(r)) || depth > 32) return;
    under.add(String(r));
    const kids = ctx.lookup(r)?.lookup?.(N('Kids'));
    if (kids instanceof PDFArray) for (const k of kids.asArray()) collect(k, depth + 1);
  };
  roots.forEach(r => collect(r));
  let ok = true, fields;
  try { fields = doc.getForm().getFields().filter(f => under.has(f.ref.toString())); } catch (e) { console.warn('입력칸을 읽지 못함', e); return false; }
  const text = f => { try { return typeof f.getText === 'function' ? f.getText() || '' : [].concat(f.getSelected?.() || [], f.getOptions?.() || []).join(''); } catch { return ''; } };
  const font = await embedKR(doc, false, fields.map(text).join('') + '✓');
  const DA = N('DA');
  for (const f of fields) {
    const dict = f.acroField.dict, widgets = f.acroField.getWidgets().map(w => w.dict);
    if (f instanceof L.PDFSignature || !widgets.length) continue;
    const bare = () => widgets.some(w => !(w.lookup(N('AP')) instanceof PDFDict));
    const typed = f instanceof L.PDFTextField || f instanceof L.PDFDropdown || f instanceof L.PDFOptionList;
    // 표시 형식 스크립트(/AA /F)가 만든 모양(1,000원 등)과 단추 모양은 있는 그대로 둔다
    const formatted = [dict, ...widgets].some(d => { const aa = d.lookup(N('AA')); return aa instanceof PDFDict && aa.get(N('F')); });
    if (!bare() && (!typed || formatted)) continue;
    const old = [dict, ...widgets].map(d => [d, d.get(DA)]);
    try { if (!(f.isPassword?.())) f.defaultUpdateAppearances(font); } catch (e) { console.warn('입력칸 모양을 그리지 못함', e); }
    for (const [d, v] of old) if (v) d.set(DA, v); else d.delete(DA);      // 나중에 고칠 때 쓸 글꼴 지정은 원래대로
    if (bare()) ok = false;
  }
  return ok;
}

// 레이어: 뒤 파일의 레이어 목록과 처음 보임/숨김 상태를 바탕 문서 설정에 더한다
function mergeLayers(out, src, move) {
  const ctx = out.context, sp = src.catalog.lookup(N('OCProperties'));
  const dictOf = (d, k) => { const v = d instanceof PDFDict ? d.lookup(N(k)) : null; return v instanceof PDFDict ? v : null; };
  const items = (d, k) => { const v = d?.lookup(N(k)); return v instanceof PDFArray ? v.asArray() : []; };
  if (!(sp instanceof PDFDict)) return;
  const groups = items(sp, 'OCGs').filter(r => r instanceof PDFRef && src.context.lookup(r) instanceof PDFDict);
  if (!groups.length) return;
  const sd = dictOf(sp, 'D');
  let dp = dictOf(out.catalog, 'OCProperties');
  if (!dp) { dp = ctx.obj({}); out.catalog.set(N('OCProperties'), ctx.register(dp)); }
  let dd = dictOf(dp, 'D');
  if (!dd) { dd = ctx.obj({}); dp.set(N('D'), dd); if (sd?.get(N('Intent'))) dd.set(N('Intent'), move(sd.get(N('Intent')))); }
  const add = (d, k, v) => { if (v === PDFNull) return; let a = d.lookup(N(k)); if (!(a instanceof PDFArray)) { a = ctx.obj([]); d.set(N(k), a); } a.push(v); };
  const OFF = N('OFF'), srcOff = sd?.get(N('BaseState')) === OFF, outOff = dd.get(N('BaseState')) === OFF;
  const flipped = new Set(items(sd, srcOff ? 'ON' : 'OFF').map(String));
  for (const g of groups) {
    const to = move(g), hidden = flipped.has(String(g)) !== srcOff;
    add(dp, 'OCGs', to);
    if (hidden !== outOff) add(dd, hidden ? 'OFF' : 'ON', to);
  }
  for (const k of ['Order', 'RBGroups', 'Locked', 'AS']) for (const v of items(sd, k)) add(dd, k, move(v));
}

// ----- 문서 스크립트 -----
function scriptText(ctx, action) {
  const js = action instanceof PDFDict ? action.lookup(N('JS')) : null;
  if (js?.decodeText) return js.decodeText();
  if (js instanceof PDFRawStream) { try { const b = decodePDFRawStream(js).decode(); return new TextDecoder(b[0] === 0xFE && b[1] === 0xFF ? 'utf-16be' : 'latin1').decode(b); } catch { /* 풀 수 없는 스크립트 */ } }
  return undefined;
}
const JS_TOKEN = /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\[\s\S]|[^"\\\r\n])*"|'(?:\\[\s\S]|[^'\\\r\n])*'|[A-Za-z_$\u0080-\uffff][\w$\u0080-\uffff]*|\d[\w.]*|\S/g;
const jsTokens = code => [...code.matchAll(JS_TOKEN)].filter(m => !/^\/[/*]/.test(m[0]));
const isIdent = s => /^[A-Za-z_$\u0080-\uffff]/.test(s || '');
// 맨 바깥에서 만든 함수·변수 이름
function jsTopNames(code) {
  const names = new Set(), t = jsTokens(code).map(m => m[0]);
  let depth = 0;
  t.forEach((s, i) => {
    if (s === '{') depth++; else if (s === '}') depth--;
    else if (!depth && isIdent(s) && ['function', 'var', 'let', 'const'].includes(t[i - 1])) names.add(s);
  });
  return names;
}
// 이름 바꾸기: 다른 개체의 속성(x.이름)과 {이름: 값}은 두고, "이름()" 처럼 글자로 적힌 호출은 함께 바꾼다
function jsRename(code, map) {
  if (!map.size) return code;
  const t = jsTokens(code);
  let out = '', at = 0;
  t.forEach((m, i) => {
    let s = m[0];
    const prev = t[i - 1]?.[0], next = t[i + 1]?.[0];
    if (/^["']/.test(s)) s = s.replace(/(^|[^\w$.])([A-Za-z_$][\w$]*)(?=\s*\()/g, (x, a, id) => a + (map.get(id) || id));
    else if (map.has(s) && !(prev === '.' && t[i - 2]?.[0] !== 'this') && !(next === ':' && (prev === '{' || prev === ','))) s = map.get(s);
    out += code.slice(at, m.index) + s;
    at = m.index + m[0].length;
  });
  return out + code.slice(at);
}

// src 문서의 모든 쪽을 out 의 at 번째 자리에 넣는다. src 는 이 함수가 고쳐 쓰므로 다시 쓰지 않는다
function appendDocument(out, acc, src, at) {
  const sc = src.context, oc = out.context, cat = src.catalog, pages = src.getPages();
  const inTree = new Set(pages.map(p => p.ref.toString()));
  pushDownInherited(pages);
  for (const { node } of pages) { for (const k of ['Parent', 'StructParents', 'B']) node.delete(N(k)); }

  // ----- 입력칸 이름 -----
  const { af, roots } = formRoots(src, pages), nameOf = r => fieldName(sc, r);
  const own = new Set(roots.map(nameOf)), renamed = new Map();
  for (const name of own) {
    if (!name || !acc.names.has(name)) continue;
    let n = 2; while (acc.names.has(`${name}_${n}`) || own.has(`${name}_${n}`)) n++;
    renamed.set(name, `${name}_${n}`);
  }
  for (const r of roots) {
    const f = sc.lookup(r), name = nameOf(r);
    if (renamed.has(name)) f.set(N('T'), L.PDFHexString.fromText(renamed.get(name)));
    if (name) acc.names.add(renamed.get(name) || name);
    for (const k of ['DA', 'Q']) { const v = af?.get(N(k)); if (v && !f.get(N(k))) f.set(N(k), v); }   // 문서 기본값은 파일마다 다르니 칸에 직접 적는다
    if (acc.q && !f.get(N('Q'))) f.set(N('Q'), PDFNumber.of(0));
  }
  const newName = s => {                                 // "합계", "주문.수량" 처럼 적힌 이름
    if (renamed.has(s)) return renamed.get(s);
    const i = s.indexOf('.');
    return i > 0 && renamed.has(s.slice(0, i)) ? renamed.get(s.slice(0, i)) + s.slice(i) : s;
  };
  const inQuotes = code => code.replace(/(["'])((?:\\.|(?!\1)[^\\])*)\1/g, (m, q, body) => q + body.split(',').map(p => { const t = p.trim(); return p.replace(t, () => newName(t)); }).join(',') + q);
  const fixScript = code => code.replace(/getField\s*\(\s*(["'])(?:\\.|(?!\1)[^\\])*\1/g, inQuotes)
    .replace(/(AFSimple_Calculate\s*\(\s*(["'])\w*\2\s*,|resetForm\s*\()([^;\n]*)/g, (m, head, q, rest) => head + inQuotes(rest));

  // ----- 문서 스크립트: 앞 문서와 똑같은 것은 한 번만, 함수·변수 이름이 겹치면 이 파일 쪽 이름을 바꾼다 -----
  const have = new Set(acc.scripts.map(s => s.code).filter(s => s !== undefined)), taken = new Set();
  for (const s of have) for (const n of jsTopNames(s)) taken.add(n);
  const scripts = docNames(src, 'JavaScript').map(([key, value]) => ({ key, value, code: scriptText(sc, sc.lookup(value)) }));
  const jsNames = new Map(), fixCode = code => jsRename(fixScript(code), jsNames);
  const ownNames = new Set(scripts.flatMap(s => (s.code === undefined ? [] : [...jsTopNames(s.code)])));
  for (let before = -1; before !== jsNames.size;) {       // 이름이 바뀌면 같던 스크립트가 달라질 수 있어 더 바뀌지 않을 때까지
    before = jsNames.size;
    for (const s of scripts) {
      if (s.code === undefined || have.has(fixCode(s.code))) continue;
      for (const name of jsTopNames(s.code)) if (taken.has(name) && !jsNames.has(name)) {
        let n = 2; while (taken.has(`${name}_${n}`) || ownNames.has(`${name}_${n}`)) n++;
        jsNames.set(name, `${name}_${n}`);
      }
    }
  }

  // ----- 개체 옮기기: 참조를 따라가며 필요한 것만, 재귀 대신 대기열로 (책갈피가 수천 개여도 안전하게) -----
  const named = namedDests(src), fontNames = new Map(), map = new Map(), queue = [];
  const fixDest = v => {
    let d = sc.lookup(v);
    if (d?.decodeText) d = sc.lookup(named.get(d.decodeText()));
    if (d instanceof PDFDict) d = d.lookup(N('D'));
    if (!(d instanceof PDFArray) || !d.size()) return v;
    if (d.get(0) instanceof PDFNumber) {
      const p = pages[d.get(0).asNumber()];
      if (!p) return v;
      d = d.clone(sc); d.set(0, p.ref);
    }
    return d;
  };
  const moveRef = r => {
    const key = r.toString();
    let to = map.get(key);
    if (to) return to;
    const t = sc.lookup(r), type = t instanceof PDFDict ? t.get(N('Type')) : null;
    const skip = t === undefined || [N('Pages'), N('Catalog'), N('StructTreeRoot'), N('StructElem')].includes(type) || (isPageDict(t) && !inTree.has(key));
    if (skip) to = PDFNull; else { to = oc.nextRef(); queue.push([to, t]); }
    map.set(key, to);
    return to;
  };
  const move = v => {
    if (v instanceof PDFRef) return moveRef(v);
    if (v instanceof PDFStream) { const c = v instanceof PDFRawStream ? PDFRawStream.of(v.dict.clone(oc), v.contents) : v.clone(oc); moveDict(c.dict); return c; }
    if (v instanceof PDFDict) { const c = v.clone(oc); moveDict(c); return c; }
    if (v instanceof PDFArray) { const c = oc.obj([]); for (const x of v.asArray()) c.push(move(x)); return c; }
    return v;
  };
  const moveDict = d => {
    const act = d.get(N('S'));
    d.delete(N('StructParent')); d.delete(N('StructParents'));
    if (d.get(N('Title')) && d.get(N('SE'))) d.delete(N('SE'));
    if (d.get(N('Dest'))) d.set(N('Dest'), fixDest(d.get(N('Dest'))));
    if (act === N('GoTo')) { d.delete(N('SD')); if (d.get(N('D'))) d.set(N('D'), fixDest(d.get(N('D')))); }
    if (d.get(N('V')) && (d.get(N('FT')) === N('Sig') || isSigValue(sc.lookup(d.get(N('V')))))) d.delete(N('V'));
    if ((renamed.size || jsNames.size) && act === N('JavaScript')) {
      const code = scriptText(sc, sc.obj({ JS: d.get(N('JS')) }));
      if (code) { const fixed = fixCode(code); if (fixed !== code) d.set(N('JS'), L.PDFHexString.fromText(fixed)); }
    }
    if (renamed.size) {
      const key = act === N('ResetForm') || act === N('SubmitForm') ? 'Fields' : act === N('Hide') ? 'T' : null;
      const target = key && sc.lookup(d.get(N(key)));
      const one = x => { const s = sc.lookup(x)?.decodeText?.(); return s && newName(s) !== s ? L.PDFHexString.fromText(newName(s)) : x; };
      if (target instanceof PDFArray) { const c = sc.obj([]); for (const x of target.asArray()) c.push(one(x)); d.set(N(key), c); }
      else if (target?.decodeText) d.set(N(key), one(target));
    }
    if (fontNames.size && d.get(N('DA'))) {
      const da = sc.lookup(d.get(N('DA')))?.decodeText?.();
      const fixed = da?.replace(/\/([^\s/()<>[\]{}%]+)(?=\s+[-+.\d]+\s+Tf)/g, (m, f) => (fontNames.has(f) ? '/' + fontNames.get(f) : m));
      if (fixed && fixed !== da) d.set(N('DA'), L.PDFString.of(fixed));
    }
    for (const [k, v] of d.entries()) { const c = move(v); if (c === PDFNull) d.delete(k); else if (c !== v) d.set(k, c); }
  };

  // ----- 양식 공용 글꼴: 이름이 같고 내용이 다르면 새 이름으로 넣고 글자 모양 지정(/DA)도 바꾼다 -----
  const dr = af?.lookup(N('DR'));
  if (dr instanceof PDFDict) for (const [k, v] of dr.entries()) {
    const sub = sc.lookup(v);
    if (!(sub instanceof PDFDict)) { if (!acc.dr.get(k)) acc.dr.set(k, move(v)); continue; }
    let dst = acc.dr.lookup(k);
    if (!(dst instanceof PDFDict)) { dst = oc.obj({}); acc.dr.set(k, dst); }
    for (const [name, val] of sub.entries()) {
      const cur = dst.lookup(name);
      if (cur === undefined) { dst.set(name, move(val)); continue; }
      if (k !== N('Font') || sameObject(cur, sc.lookup(val))) continue;
      const base = name.toString().slice(1);
      let n = 2; while (dst.get(N(`${base}_${n}`)) || sub.get(N(`${base}_${n}`))) n++;
      fontNames.set(base, `${base}_${n}`);
      dst.set(N(`${base}_${n}`), move(val));
    }
  }

  // ----- 옮길 것 등록: 쪽, 입력칸, 계산 순서, 레이어, 문서 스크립트, 책갈피 -----
  const newPages = pages.map(p => moveRef(p.ref));
  const newRoots = roots.map(r => { const c = move(r); return c instanceof PDFRef ? c : oc.register(c); });
  acc.fields.push(...newRoots);
  if (wantsAppearances(af)) acc.flagged.push(...newRoots); else acc.unflagged += newRoots.length;
  const co = af?.lookup(N('CO'));
  if (co instanceof PDFArray) for (const r of co.asArray()) if (r instanceof PDFRef) { const c = moveRef(r); if (c !== PDFNull) acc.order.push(c); }
  mergeLayers(out, src, move);
  const scriptNames = new Set(acc.scripts.map(s => s.key.decodeText()));
  for (const s of scripts) {
    const code = s.code === undefined ? undefined : fixCode(s.code);
    if (code !== undefined && have.has(code)) continue;
    const name = s.key.decodeText();
    let key = s.key, n = 2;
    if (scriptNames.has(name)) { while (scriptNames.has(`${name}_${n}`)) n++; key = L.PDFHexString.fromText(`${name}_${n}`); }
    scriptNames.add(key.decodeText());
    acc.scripts.push({ key, value: move(s.value), code });
    acc.scriptsAdded = true;
  }
  const olRef = cat.get(N('Outlines')), tops = outlineTops(src);
  if (tops.length) {
    if (olRef instanceof PDFRef) map.set(olRef.toString(), acc.outlineRef);
    acc.tops.splice(acc.topAt ?? acc.tops.length, 0, ...tops.map(moveRef));
    acc.topsAdded = true;
  }
  while (queue.length) { const [to, o] = queue.pop(); oc.assign(to, move(o)); }
  acc.pages.splice(at, 0, ...newPages);
}

// 서로 다른 문서의 두 개체가 내용까지 같은가 (참조는 따라가서 비교, 너무 깊으면 다르다고 본다)
function sameObject(a, b, depth = 0) {
  if (a === b) return true;
  if (depth > 12 || !a || !b || a.constructor !== b.constructor) return false;
  if (a instanceof PDFStream) {
    const x = a.contents, y = b.contents;
    return !!x && !!y && x.length === y.length && sameObject(a.dict, b.dict, depth + 1) && x.every((v, i) => v === y[i]);
  }
  if (a instanceof PDFDict) return a.keys().length === b.keys().length && a.keys().every(k => sameObject(a.lookup(k), b.lookup(k), depth + 1));
  if (a instanceof PDFArray) return a.size() === b.size() && a.asArray().every((_, i) => sameObject(a.lookup(i), b.lookup(i), depth + 1));
  return a.toString() === b.toString();
}

// ---------- 사진 -> PDF ----------
export async function toCanvas(file, rot = 0, maxDim = 3200) {
  let bmp;
  try { bmp = await createImageBitmap(file); }
  catch { throw new Error(`'${file.name}' 형식을 읽을 수 없습니다 (JPG·PNG·WEBP·BMP·GIF 지원)`); }
  const k = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const sw = rot % 180 ? h : w, sh = rot % 180 ? w : h;
  const cv = document.createElement('canvas');
  cv.width = sw; cv.height = sh;
  const c = cv.getContext('2d');
  c.fillStyle = '#fff'; c.fillRect(0, 0, sw, sh);
  c.translate(sw / 2, sh / 2); c.rotate(rot * Math.PI / 180);
  c.drawImage(bmp, -w / 2, -h / 2, w, h);
  bmp.close?.();
  return cv;
}
export const canvasBytes = async (cv, q = 0.9) => new Uint8Array(await (await new Promise(r => cv.toBlob(r, 'image/jpeg', q))).arrayBuffer());

export async function imagesToPdf(items, { size = 'fit', margin = 0, quality = 0.9 }, prog) {
  const out = await PDFDocument.create();
  let i = 0;
  for (const it of items) {
    prog?.(i / items.length, `${i + 1} / ${items.length} 변환 중`);
    const cv = await toCanvas(it.file, it.rot || 0);
    const img = await out.embedJpg(await canvasBytes(cv, quality));
    let pw = cv.width * 0.75, ph = cv.height * 0.75;
    if (size === 'a4') { [pw, ph] = cv.width > cv.height ? [841.89, 595.28] : [595.28, 841.89]; }
    const page = out.addPage([pw, ph]);
    const m = size === 'a4' ? margin : 0;
    const aw = pw - m * 2, ah = ph - m * 2;
    const k = Math.min(aw / cv.width, ah / cv.height);
    const w = cv.width * k, h = cv.height * k;
    page.drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
    cv.width = 0;
    i++;
    await new Promise(r => setTimeout(r));
  }
  return finalizeSave(out);
}

// ---------- 워터마크 ----------
export async function addWatermark(bytes, o) {
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();
  const font = o.kind === 'text' ? await embedKR(doc, true, o.text) : null;
  let img = null, ih = 1, iw = 1;
  if (o.kind === 'image') {
    img = /^data:image\/png/.test(o.img) ? await doc.embedPng(dataToBytes(o.img)) : await doc.embedJpg(dataToBytes(o.img));
    iw = img.width; ih = img.height;
  }
  const th = o.angle * Math.PI / 180;
  const u = [Math.cos(th), -Math.sin(th)], n = [-Math.sin(th), -Math.cos(th)];
  const idxs = o.pages || pages.map((_, i) => i);
  for (const i of idxs) {
    const page = pages[i];
    const g = geom(page);
    let w, hgt;
    if (o.kind === 'text') { w = font.widthOfTextAtSize(o.text, o.size); hgt = o.size; }
    else { w = Math.min(g.dw, g.dh) * o.scale; hgt = w * ih / iw; }
    const centers = [];
    if (o.layout === 'tile') {
      const sx = w * 1.5 + 30, sy = hgt * 3 + 40;
      let row = 0;
      for (let y = sy / 2; y < g.dh + sy; y += sy, row++)
        for (let x = (row % 2 ? sx / 2 : 0); x < g.dw + sx; x += sx) centers.push([x - sx / 4, y - sy / 4]);
    } else centers.push([g.dw / 2, g.dh / 2]);
    page.pushOperators(beginMarkedContent(WM_TAG));
    for (const [cx, cy] of centers) {
      const ox = o.kind === 'text' ? hgt * 0.35 : hgt / 2;
      const ax = cx - u[0] * w / 2 - n[0] * ox, ay = cy - u[1] * w / 2 - n[1] * ox;
      const [px, py] = g.d2p(ax, ay);
      const rot = degrees(o.angle + g.r);
      if (o.kind === 'text') page.drawText(o.text, { x: px, y: py, size: o.size, font, color: hex(o.color), opacity: o.opacity, rotate: rot });
      else page.drawImage(img, { x: px, y: py, width: w, height: hgt, opacity: o.opacity, rotate: rot });
    }
    page.pushOperators(endMarkedContent());
  }
  return finalizeSave(doc);
}

// 이 앱이 넣은 워터마크(표식 포함) + PDF 표준 Watermark 주석을 제거
export async function removeWatermark(bytes) {
  const doc = await PDFDocument.load(bytes);
  const ctx = doc.context;
  let removed = 0;
  const re = new RegExp(`/${WM_TAG} BMC[\\s\\S]*?EMC`, 'g');
  for (const page of doc.getPages()) {
    const raw = page.node.get(PDFName.of('Contents'));
    const c = raw && ctx.lookup(raw);
    const refs = [];
    if (c instanceof PDFArray) for (let i = 0; i < c.size(); i++) refs.push(c.get(i));
    else if (raw) refs.push(raw);
    for (const r of refs) {
      const st = ctx.lookup(r);
      if (!(st instanceof PDFRawStream)) continue;
      let txt;
      try { txt = new TextDecoder('latin1').decode(decodePDFRawStream(st).decode()); } catch { continue; }
      if (!txt.includes(`/${WM_TAG} BMC`)) continue;
      const cleaned = txt.replace(re, () => { removed++; return ''; });
      const arr = Uint8Array.from(cleaned, ch => ch.charCodeAt(0));
      ctx.assign(r, ctx.flateStream(arr));
    }
    const an = page.node.Annots();
    if (an) {
      for (let i = an.size() - 1; i >= 0; i--) {
        const a = ctx.lookupMaybe(an.get(i), PDFDict);
        if (a && a.get(PDFName.of('Subtype')) === PDFName.of('Watermark')) { an.remove(i); removed++; }
      }
    }
  }
  return { bytes: await finalizeSave(doc), removed };
}

// ---------- 보안 ----------
export async function encryptPdf(bytes, { user, owner, print, copy, edit }) {
  // 암호를 걸기 전에 정리한 사본을 만든다 (암호화한 뒤에는 개체를 고칠 수 없음)
  const doc = await PDFDocument.load(await finalizeSave(await PDFDocument.load(bytes)));
  await doc.encrypt({
    userPassword: user || '',
    // 소유자 암호가 비었거나 열기 암호와 같으면 열기 암호만으로 제한이 풀린다: 아무도 모르는 임의의 암호를 넣는다
    ownerPassword: owner && owner !== user ? owner : Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join('').slice(0, 32),
    permissions: { printing: print ? 'highResolution' : false, modifying: edit, copying: copy, annotating: edit, fillingForms: edit, contentAccessibility: true, documentAssembly: edit },
  });
  return doc.save({ useObjectStreams: false });
}

export async function optimize(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  doc.setTitle(''); doc.setAuthor(''); doc.setSubject(''); doc.setKeywords([]); doc.setProducer(''); doc.setCreator('');
  return finalizeSave(doc, { useObjectStreams: true });
}

// ---------- pdf.js 렌더 ----------
export async function renderCanvas(pdf, num, scale, cv) {
  const page = await pdf.getPage(num);
  const vp = page.getViewport({ scale });
  cv = cv || document.createElement('canvas');
  cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
  const c = cv.getContext('2d', { willReadFrequently: false });
  c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvasContext: c, viewport: vp }).promise;
  page.cleanup();
  return cv;
}

// ---------- 모자이크 (교정의 가리는 방식) ----------
// 칸 크기(pt) = max(최소값, 영역 짧은 변 / 나눗수). 글줄 하나(높이 약 12~16pt)를 가리면 한 글자가 2칸 남짓이 되어 읽을 수 없다
export const MOSAIC_LEVELS = [null, { label: '약하게', div: 4, min: 5 }, { label: '보통', div: 3, min: 7 }, { label: '강하게', div: 2, min: 10 }];
export const MOSAIC_NOTE = '아주 중요한 정보(주민번호·계좌 등)는 모자이크보다 검은 상자를 권장합니다(모자이크는 패턴 분석으로 추정될 수 있습니다). 모자이크는 「강하게」가 더 안전합니다.';
export function mosaicTile(w, h, level) {
  const L = MOSAIC_LEVELS[level] || MOSAIC_LEVELS[2];
  return Math.max(L.min, Math.min(Math.abs(w), Math.abs(h)) / L.div);
}
// ctx 캔버스의 픽셀 영역(x,y,w,h)을 약 tile 픽셀 칸마다 평균색으로 칠한다. 캔버스 밖은 잘라 내고, 자투리 칸은 만들지 않는다
export function pixelate(ctx, x, y, w, h, tile) {
  const W = ctx.canvas.width, H = ctx.canvas.height;
  if (w < 0) { x += w; w = -w; }
  if (h < 0) { y += h; h = -h; }
  if (![x, y, w, h, tile].every(Number.isFinite)) return;
  const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(W, Math.ceil(x + w)), y1 = Math.min(H, Math.ceil(y + h));
  const iw = x1 - x0, ih = y1 - y0;
  if (iw <= 0 || ih <= 0) return;
  const t = Math.max(2, tile);
  const cuts = (len) => { const n = Math.max(1, Math.round(len / t)); return Array.from({ length: n + 1 }, (_, i) => Math.round(i * len / n)); };
  const cx = cuts(iw), cy = cuts(ih);
  const img = ctx.getImageData(x0, y0, iw, ih), d = img.data;
  for (let a = 0; a + 1 < cy.length; a++) {
    for (let b = 0; b + 1 < cx.length; b++) {
      let r = 0, g = 0, bl = 0, n = 0;
      for (let yy = cy[a]; yy < cy[a + 1]; yy++) for (let xx = cx[b], k = (yy * iw + xx) * 4; xx < cx[b + 1]; xx++, k += 4) {
        const al = d[k + 3] / 255;                      // 투명 픽셀은 흰색으로 본다
        r += d[k] * al + 255 * (1 - al); g += d[k + 1] * al + 255 * (1 - al); bl += d[k + 2] * al + 255 * (1 - al); n++;
      }
      if (!n) continue;
      r = Math.round(r / n); g = Math.round(g / n); bl = Math.round(bl / n);
      for (let yy = cy[a]; yy < cy[a + 1]; yy++) for (let xx = cx[b], k = (yy * iw + xx) * 4; xx < cx[b + 1]; xx++, k += 4) { d[k] = r; d[k + 1] = g; d[k + 2] = bl; d[k + 3] = 255; }
    }
  }
  ctx.putImageData(img, x0, y0);
}

// ---------- 안전 복사 · 정리 · 저장 마무리 ----------
// pdf-lib copyPages 는 쪽의 링크(/Dest [쪽 …])·양식 칸 부모(/Parent → /Kids)·주석 /P 를 따라가 다른 쪽을
// 쪽 트리에 없는 「고아 쪽」으로 통째로 복사하고, removePage 는 지운 쪽 개체를 파일에 그대로 남긴다(지운·가린 쪽 글자가 남는 원인).
// 1) 복사 전 detachPageLinks: 링크 목적지를 쪽 번호 표시로 바꿔 두었다가 복사 뒤 relinkPageLinks 로 새 쪽에 다시 잇는다.
// 2) 저장 전 pruneUnreachable: 문서 뿌리에서 닿지 않는 개체를 지우고, 쪽 트리 밖 쪽·쪽에 달리지 않은 주석으로 가는 참조는 끊는다.
const N = s => PDFName.of(s);
const isPageDict = o => o instanceof PDFDict && o.get(N('Type')) === N('Page');
const isAnnotDict = o => o instanceof PDFDict && !(o instanceof PDFStream) && o.get(N('Rect')) instanceof PDFArray && o.get(N('Subtype')) instanceof PDFName;
function destHolder(annot) {                  // [담는 개체, 키] : 링크 목적지 배열이 들어 있는 곳
  if (annot.get(N('Dest'))) return [annot, 'Dest'];
  const a = annot.lookup(N('A'));
  if (a instanceof PDFDict && a.get(N('S')) === N('GoTo') && a.get(N('D'))) return [a, 'D'];
  return null;
}
// strict(교정): 주석의 /P, 양식 칸 /Parent, 다른 쪽 주석으로 가는 /IRT·/Popup 까지 미리 끊는다
export function detachPageLinks(src, { strict = false } = {}) {
  const ctx = src.context, pages = src.getPages();
  const idx = new Map(pages.map((p, i) => [p.ref.toString(), i]));
  for (const p of pages) {
    const arr = p.node.lookup(N('Annots'));
    if (!(arr instanceof PDFArray)) continue;
    const own = new Set(arr.asArray().map(r => String(r)));
    for (let j = 0; j < arr.size(); j++) {
      const an = arr.lookup(j);
      if (!(an instanceof PDFDict)) continue;
      if (strict) {
        an.delete(N('P'));
        if (an.get(N('Subtype')) === N('Widget')) an.delete(N('Parent'));
        for (const k of ['IRT', 'Popup']) { const v = an.get(N(k)); if (v && !own.has(String(v))) an.delete(N(k)); }
      }
      const hd = destHolder(an);
      if (!hd) continue;
      const [obj, key] = hd;
      let d = obj.lookup(N(key));
      if (!(d instanceof PDFArray) || !d.size() || !(d.get(0) instanceof PDFRef)) continue;   // 이름 목적지는 그대로
      const k = idx.get(d.get(0).toString());
      if (k === undefined) continue;
      d = d.clone(ctx); obj.set(N(key), d);
      d.set(0, PDFNumber.of(k));
    }
  }
}
// 복사가 끝난 out 문서에서 쪽 번호 표시를 실제 쪽 참조로 되돌린다. map: 원본 쪽 번호 → out 쪽 번호(없으면 undefined), only: 대상 out 쪽 번호
export function relinkPageLinks(out, map = k => k, only = null) {
  const pages = out.getPages();
  pages.forEach((p, pi) => {
    if (only && !only.has(pi)) return;
    const arr = p.node.lookup(N('Annots'));
    if (!(arr instanceof PDFArray)) return;
    for (let j = arr.size() - 1; j >= 0; j--) {
      const an = arr.lookup(j);
      if (!(an instanceof PDFDict)) continue;
      const hd = destHolder(an);
      if (!hd) continue;
      const d = hd[0].lookup(N(hd[1]));
      if (!(d instanceof PDFArray && d.get(0) instanceof PDFNumber)) continue;
      const t = map(d.get(0).asNumber());
      if (t !== undefined && pages[t]) d.set(0, pages[t].ref);
      else if (an.get(N('Subtype')) === N('Link')) arr.remove(j);           // 빠진 쪽으로 가는 링크는 없앤다
      else d.set(0, PDFNull);
    }
  });
}
// 문서 뿌리(Root·Info·Encrypt)에서 닿지 않는 간접 개체를 지운다. 되돌리기 함수를 돌려준다(저장 확인 실패 때 사용).
export async function pruneUnreachable(doc) {
  try { await doc.flush(); } catch { /* 넣을 글꼴·그림 없음 */ }
  const ctx = doc.context;
  // 쪽 트리를 직접 따라간다 (doc.getPages() 는 removePage 뒤에도 지운 쪽을 기억하고 있다)
  const leaves = [], visited = new Set();
  const climb = ref => {
    if (!(ref instanceof PDFRef) || visited.has(ref.toString())) return;
    visited.add(ref.toString());
    const node = ctx.lookup(ref);
    if (!(node instanceof PDFDict)) return;
    if (node.get(N('Type')) === N('Pages')) { const kids = node.lookup(N('Kids')); if (kids instanceof PDFArray) for (const k of kids.asArray()) climb(k); }
    else leaves.push([ref, node]);
  };
  const root0 = ctx.trailerInfo.Root instanceof PDFRef ? ctx.lookup(ctx.trailerInfo.Root) : null;
  if (root0 instanceof PDFDict) climb(root0.get(N('Pages')));
  const inTree = new Set(leaves.map(([r]) => r.toString()));
  const ops = [];                                       // 되돌리기 기록
  // 트리 밖 쪽(지운 쪽)으로 가는 링크 주석은 쪽의 /Annots 에서 뺀다
  for (const [, node] of leaves) {
    const a = node.lookup(N('Annots'));
    if (!(a instanceof PDFArray)) continue;
    for (let j = a.size() - 1; j >= 0; j--) {
      const r = a.get(j), an = a.lookup(j);
      if (!(an instanceof PDFDict) || an.get(N('Subtype')) !== N('Link')) continue;
      const hd = destHolder(an), d = hd && hd[0].lookup(N(hd[1]));
      const t = d instanceof PDFArray ? d.get(0) : null;
      if (t instanceof PDFRef && isPageDict(ctx.lookup(t)) && !inTree.has(t.toString())) { ops.push(() => a.insert(j, r)); a.remove(j); }
    }
  }
  const onPage = new Set();
  for (const [, node] of leaves) { const a = node.lookup(N('Annots')); if (a instanceof PDFArray) for (const r of a.asArray()) if (r instanceof PDFRef) onPage.add(r.toString()); }
  const seen = new Set(), stack = [];
  // 끊을 참조인가: 쪽 트리 밖 쪽, 또는 어느 쪽 /Annots 에도 없는 주석(지운 쪽의 양식 칸·메모 등)
  const dead = (v, t) => (isPageDict(t) && !inTree.has(v.toString())) || (isAnnotDict(t) && !onPage.has(v.toString()));
  const walk = o => {
    if (o instanceof PDFStream) o = o.dict;
    if (o instanceof PDFDict) {
      for (const [k, v] of o.entries()) {
        if (v instanceof PDFRef) {
          const t = ctx.lookup(v);
          if (dead(v, t)) { ops.push(() => o.set(k, v)); o.delete(k); continue; }
          if (!seen.has(v.toString())) { seen.add(v.toString()); if (t !== undefined) stack.push(t); }
        } else if (v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFStream) stack.push(v);
      }
    } else if (o instanceof PDFArray) {
      for (let i = o.size() - 1; i >= 0; i--) {
        const v = o.get(i);
        if (v instanceof PDFRef) {
          const t = ctx.lookup(v);
          if (dead(v, t)) {
            if (isPageDict(t)) { ops.push(() => o.set(i, v)); o.set(i, PDFNull); }      // 목적지 배열 [쪽 /XYZ …] 은 자리를 지킨다
            else { ops.push(() => o.insert(i, v)); o.remove(i); }                         // 주석 목록(/Fields·/Kids 등)에서는 뺀다
            continue;
          }
          if (!seen.has(v.toString())) { seen.add(v.toString()); if (t !== undefined) stack.push(t); }
        } else if (v instanceof PDFDict || v instanceof PDFArray || v instanceof PDFStream) stack.push(v);
      }
    }
  };
  const ti = ctx.trailerInfo;
  // 양식: 칸(위젯)이 모두 쪽에 없는 필드는 /Fields·/Kids 에서 뺀다 (지운 쪽의 입력값 /V 가 남지 않게)
  const af = ti.Root instanceof PDFRef ? ctx.lookup(ti.Root)?.lookup?.(N('AcroForm')) : null;
  const pruneFields = arr => {
    if (!(arr instanceof PDFArray)) return 0;
    let alive = 0;
    for (let i = arr.size() - 1; i >= 0; i--) {
      const r = arr.get(i), f = r instanceof PDFRef ? ctx.lookup(r) : r;
      if (!(f instanceof PDFDict)) { alive++; continue; }
      let live;
      if (isAnnotDict(f)) live = r instanceof PDFRef && onPage.has(r.toString());
      else { const kids = f.lookup(N('Kids')); const had = kids instanceof PDFArray && kids.size() > 0; live = !had || pruneFields(kids) > 0; }
      if (live) alive++; else { ops.push(() => arr.insert(i, r)); arr.remove(i); }
    }
    return alive;
  };
  if (af instanceof PDFDict) {
    pruneFields(af.lookup(N('Fields')));
    // 계산 순서(/CO)가 지워진 칸을 붙잡지 않게, 남은 칸만 남긴다
    const co = af.lookup(N('CO'));
    if (co instanceof PDFArray) {
      const live = new Set();
      const collect = arr => { if (arr instanceof PDFArray) for (const r of arr.asArray()) { if (live.has(String(r))) continue; live.add(String(r)); const f = ctx.lookup(r); if (f instanceof PDFDict) collect(f.lookup(N('Kids'))); } };
      collect(af.lookup(N('Fields')));
      for (let i = co.size() - 1; i >= 0; i--) { const r = co.get(i); if (!live.has(String(r))) { ops.push(() => co.insert(i, r)); co.remove(i); } }
    }
  }
  for (const r of [ti.Root, ti.Info, ti.Encrypt]) if (r instanceof PDFRef) { seen.add(r.toString()); const t = ctx.lookup(r); if (t !== undefined) stack.push(t); }
  while (stack.length) walk(stack.pop());
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.toString())) { ops.push(() => ctx.assign(ref, obj)); ctx.delete(ref); }
  return () => { for (let i = ops.length - 1; i >= 0; i--) ops[i](); };
}
// 모든 PDF 저장의 마무리: 닿지 않는 개체 정리 → 저장 → 다시 열리는지 확인.
// strict(교정 경로): 정리·확인이 실패하면 저장을 멈추고 오류를 낸다(원본이 남을 수 있으므로).
// 그 밖: 실패하면 정리 없이 저장하고 콘솔에만 남긴다(저장 실패가 더 나쁘다).
export async function finalizeSave(doc, opts = {}, { strict = false, message } = {}) {
  // 양식 외형은 고치는 곳(core2 fill·addFormFields)에서 한글 글꼴로 직접 만든다. 저장 때 다시 만들면
  // 쓰지 않는 기본 글꼴(Helvetica) 개체가 정리 뒤에 생겨 고아로 남는다
  opts = { updateFieldAppearances: false, ...opts };
  const STRICT_ERR = message || '가린 내용을 파일에서 완전히 지우는 정리에 실패해 저장을 멈췄습니다. 다시 시도하거나 다른 방식으로 교정해 주세요';
  let undo = null;
  try { undo = await pruneUnreachable(doc); }
  catch (e) { if (strict) { console.error(e); throw new Error(STRICT_ERR); } console.warn('PDF 정리 생략', e); return doc.save(opts); }
  try {
    const out = await doc.save(opts);
    await PDFDocument.load(out, { ignoreEncryption: true, updateMetadata: false });
    return out;
  } catch (e) {
    if (strict) { console.error(e); throw new Error(STRICT_ERR); }
    console.warn('PDF 정리 결과를 다시 열 수 없어 정리 없이 저장', e);
    try { undo(); } catch { /* 되돌리기 실패 */ }
    return doc.save(opts);
  }
}
// 여러 쪽을 한 번에 복사(공유 글꼴·그림을 한 벌만). 링크는 복사 전에 쪽 번호로 바꿔 둔다
async function copyMany(out, src, indices) {
  return indices.length ? out.copyPages(src, indices) : [];
}

// 선택한 페이지를 그림으로 다시 만들어 문서를 재구성 (압축·배경 정리·암호 해제용)
export async function rasterRebuild(bytes, pdf, { indices = null, scale = 1.5, quality = 0.7, filter = null }, prog) {
  const sel = indices ? new Set(indices) : null;
  const n = pdf.numPages;
  const out = await PDFDocument.create();
  const slots = new Array(n).fill(null);            // 쪽 자리: 복사한 쪽 또는 새 그림 쪽
  let stopAt = n;
  for (let i = 0; i < n; i++) {
    const pr = prog ? prog(i / n, `${i + 1} / ${n} 페이지 처리 중`) : true;
    if (pr === false) throw new Error('취소되었습니다');
    if (pr === 'stop') { stopAt = i; break; }       // 중지: 여기까지 처리한 쪽 + 남은 쪽은 원본 그대로
    if (sel && !sel.has(i)) continue;
    const page = await pdf.getPage(i + 1);
    const v1 = page.getViewport({ scale: 1 });
    const cv = await renderCanvas(pdf, i + 1, scale);
    if (filter) filter(cv);
    const jpg = await out.embedJpg(await canvasBytes(cv, quality));
    cv.width = 0;
    slots[i] = { size: [v1.width, v1.height], jpg };
    await new Promise(r => setTimeout(r));
  }
  const keep = [];
  for (let i = 0; i < n; i++) if (!slots[i] || i >= stopAt) { slots[i] = null; keep.push(i); }
  let copied = [];
  if (keep.length) {                                // 암호 문서(전체를 그림으로)는 원본을 pdf-lib 로 열지 않는다
    const src = await PDFDocument.load(bytes);
    detachPageLinks(src);
    copied = await copyMany(out, src, keep);
  }
  let c = 0;
  for (let i = 0; i < n; i++) {
    if (!slots[i]) { out.addPage(copied[c++]); continue; }
    const np = out.addPage(slots[i].size);
    np.drawImage(slots[i].jpg, { x: 0, y: 0, width: slots[i].size[0], height: slots[i].size[1] });
  }
  relinkPageLinks(out);
  return finalizeSave(out);
}

// ---------- 배경 정리 필터 ----------
export function cleanCanvas(cv, { mode = 'color', strength = 50 }) {
  const w = cv.width, h = cv.height, ctx = cv.getContext('2d');
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  const k = 16, sw = Math.max(2, Math.ceil(w / k)), sh = Math.max(2, Math.ceil(h / k));
  const sm = document.createElement('canvas'); sm.width = sw; sm.height = sh;
  const sc = sm.getContext('2d'); sc.drawImage(cv, 0, 0, sw, sh);
  const s = sc.getImageData(0, 0, sw, sh).data;
  const maxf = (src, r) => {          // 분리형 최대값 필터 (종이 밝기 추정)
    const t = new Uint8ClampedArray(src.length), o = new Uint8ClampedArray(src.length);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) for (let c = 0; c < 3; c++) {
      let m = 0; for (let dx = -r; dx <= r; dx++) { const xx = Math.min(sw - 1, Math.max(0, x + dx)); m = Math.max(m, src[(y * sw + xx) * 4 + c]); }
      t[(y * sw + x) * 4 + c] = m;
    }
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) for (let c = 0; c < 3; c++) {
      let m = 0; for (let dy = -r; dy <= r; dy++) { const yy = Math.min(sh - 1, Math.max(0, y + dy)); m = Math.max(m, t[(yy * sw + x) * 4 + c]); }
      o[(y * sw + x) * 4 + c] = m; o[(y * sw + x) * 4 + 3] = 255;
    }
    return o;
  };
  const bgSmall = new ImageData(maxf(s, 3), sw, sh);
  sc.putImageData(bgSmall, 0, 0);
  const big = document.createElement('canvas'); big.width = w; big.height = h;
  const bc = big.getContext('2d'); bc.imageSmoothingEnabled = true; bc.imageSmoothingQuality = 'high'; bc.drawImage(sm, 0, 0, w, h);
  const bg = bc.getImageData(0, 0, w, h).data;
  const hi = 255 - strength * 0.9, lo = strength * 0.3, span = Math.max(20, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    let r = Math.min(255, 255 * d[i] / Math.max(40, bg[i])), g = Math.min(255, 255 * d[i + 1] / Math.max(40, bg[i + 1])), b = Math.min(255, 255 * d[i + 2] / Math.max(40, bg[i + 2]));
    if (mode !== 'color') { r = g = b = 0.299 * r + 0.587 * g + 0.114 * b; }
    if (mode === 'bw') { const v = r > (hi + lo) / 2 ? 255 : 0; r = g = b = v; }
    else { r = (r - lo) / span * 255; g = (g - lo) / span * 255; b = (b - lo) / span * 255; }
    d[i] = r < 0 ? 0 : r > 255 ? 255 : r; d[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g; d[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  }
  ctx.putImageData(img, 0, 0);
  big.width = 0; sm.width = 0;
}

// 흰 배경을 투명하게 (서명·도장 이미지용)
export function whiteToAlpha(cv, thr = 235) {
  const ctx = cv.getContext('2d'), img = ctx.getImageData(0, 0, cv.width, cv.height), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const m = Math.min(d[i], d[i + 1], d[i + 2]);
    if (m >= thr) d[i + 3] = 0;
    else if (m > thr - 40) d[i + 3] = Math.round(255 * (thr - m) / 40);
  }
  ctx.putImageData(img, 0, 0);
}

// ---------- 텍스트 추출 ----------
export async function pageText(pdf, num) {
  const page = await pdf.getPage(num);
  const tc = await page.getTextContent();
  let out = '', lastY = null, lastEnd = null, lastH = 10;
  for (const it of tc.items) {
    if (!it.str && !it.hasEOL) continue;
    const y = it.transform[5], x = it.transform[4], hgt = Math.abs(it.transform[3]) || lastH;
    if (lastY !== null) {
      const dy = Math.abs(y - lastY);
      if (dy > hgt * 1.7) out += '\n\n';
      else if (dy > hgt * 0.5) out += '\n';
      else if (x - lastEnd > hgt * 0.25) out += ' ';
    }
    out += it.str;
    lastY = y; lastEnd = x + it.width; lastH = hgt;
    if (it.hasEOL) { out += '\n'; lastY = null; }
  }
  page.cleanup();
  return out.replace(/[ \t]+\n/g, '\n').trim();
}

// ---------- DOCX (글자만) ----------
export async function makeDocx(pagesText) {
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const rpr = '<w:rPr><w:rFonts w:ascii="맑은 고딕" w:hAnsi="맑은 고딕" w:eastAsia="맑은 고딕"/><w:sz w:val="21"/></w:rPr>';
  const paras = [];
  pagesText.forEach((t, i) => {
    t.split(/\n/).forEach(line => paras.push(`<w:p><w:r>${rpr}<w:t xml:space="preserve">${esc(line)}</w:t></w:r></w:p>`));
    if (i < pagesText.length - 1) paras.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  });
  const z = new window.JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  z.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  z.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return z.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

// ---------- OCR 글자를 보이지 않는 텍스트로 얹기 (검색 가능한 PDF) ----------
export async function addInvisibleText(bytes, results) {
  const doc = await PDFDocument.load(bytes);
  const font = await embedKR(doc, false, results.map(r => r.words.map(w => w.text).join('')).join(''));
  const pages = doc.getPages();
  for (const r of results) {
    const page = pages[r.index], g = geom(page);
    const k = g.dw / r.cw;                                // 캔버스 px -> pt
    for (const w of r.words) {
      const t = (w.text || '').trim();
      if (!t) continue;
      const size = Math.max(4, (w.y1 - w.y0) * k * 0.85);
      const [px, py] = g.d2p(w.x0 * k, w.y1 * k - (w.y1 - w.y0) * k * 0.2);
      try { page.drawText(t, { x: px, y: py, size, font, opacity: 0, rotate: degrees(g.r) }); } catch { /* 지원하지 않는 글자 건너뜀 */ }
    }
  }
  return finalizeSave(doc);
}

// ======================== 원본 글자 실제 제거 (본문 수정 · 교정) ========================
// 콘텐츠 스트림을 읽어 지정한 영역에서 시작하는 글자 출력 명령(Tj/TJ/'/")을 지운다.
const WS = ' \t\r\n\f\0';
const DELIM = '()<>[]{}/%';
function tokenize(str) {
  const toks = [];
  let i = 0;
  const n = str.length;
  while (i < n) {
    const c = str[i];
    if (WS.includes(c)) { i++; continue; }
    const s = i;
    if (c === '%') { while (i < n && str[i] !== '\n' && str[i] !== '\r') i++; continue; }
    if (c === '(') {
      let depth = 1; i++;
      while (i < n && depth) { const d = str[i]; if (d === '\\') i += 2; else { if (d === '(') depth++; else if (d === ')') depth--; i++; } }
      toks.push({ t: 'str', s, e: i }); continue;
    }
    if (c === '<' && str[i + 1] === '<') { i += 2; toks.push({ t: 'dict<', s, e: i }); continue; }
    if (c === '>' && str[i + 1] === '>') { i += 2; toks.push({ t: 'dict>', s, e: i }); continue; }
    if (c === '<') { i++; while (i < n && str[i] !== '>') i++; i++; toks.push({ t: 'str', s, e: i }); continue; }
    if (c === '[') { i++; toks.push({ t: '[', s, e: i }); continue; }
    if (c === ']') { i++; toks.push({ t: ']', s, e: i }); continue; }
    if (c === '/') { i++; while (i < n && !WS.includes(str[i]) && !DELIM.includes(str[i])) i++; toks.push({ t: 'name', s, e: i }); continue; }
    if (c === '{' || c === '}' || c === ')' || c === '>') { i++; continue; }
    while (i < n && !WS.includes(str[i]) && !DELIM.includes(str[i])) i++;
    const w = str.slice(s, i);
    if (/^[-+]?(\d+\.?\d*|\.\d+)$/.test(w)) toks.push({ t: 'num', s, e: i, v: parseFloat(w) });
    else {
      toks.push({ t: 'op', s, e: i, v: w });
      if (w === 'BI') {                               // 인라인 이미지: ID 뒤 이진 데이터는 건너뜀
        const idp = str.indexOf('ID', i);
        if (idp < 0) break;
        let k = idp + 3, found = -1;
        for (;;) { k = str.indexOf('EI', k); if (k < 0) break; if (WS.includes(str[k - 1] || ' ') && (k + 2 >= n || WS.includes(str[k + 2]))) { found = k; break; } k += 2; }
        if (found < 0) break;
        toks.push({ t: 'op', s: found, e: found + 2, v: 'EI' }); i = found + 2;
      }
    }
  }
  return toks;
}
const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];

// rects: [{x,y,w,h, by?, size?}] 화면 좌표(pt). by 가 있으면 "그 줄"만, 없으면 영역 안의 모든 글자
export function stripTextOps(src, rects, u2d) {
  const toks = tokenize(src);
  const out = [];
  let last = 0, dropped = 0;
  let ctm = [1, 0, 0, 1, 0, 0]; const stack = [];
  let tm = [1, 0, 0, 1, 0, 0], tlm = [1, 0, 0, 1, 0, 0], tl = 0, rise = 0, tfs = 1;
  let args = [];
  const inRect = () => {
    const m = mul([1, 0, 0, 1, 0, rise], mul(tm, ctm));
    const [dx, dy] = u2d(m[4], m[5]);
    return rects.some(r => r.by != null
      ? Math.abs(dy - r.by) < Math.max(2, 0.32 * (r.size || 10)) && dx >= r.x - 2 && dx <= r.x + r.w + 2
      : dx >= r.x - 1 && dx <= r.x + r.w + 1 && dy >= r.y - 1 && dy <= r.y + r.h + 1);
  };
  for (let ti = 0; ti < toks.length; ti++) {
    const tk = toks[ti];
    if (tk.t !== 'op') { args.push(tk); continue; }
    const op = tk.v, nums = args.filter(a => a.t === 'num').map(a => a.v);
    const startPos = args.length ? args[0].s : tk.s;
    const drop = repl => { out.push(src.slice(last, startPos), repl); last = tk.e; dropped++; };
    switch (op) {
      case 'q': stack.push(ctm.slice()); break;
      case 'Q': if (stack.length) ctm = stack.pop(); break;
      case 'cm': if (nums.length === 6) ctm = mul(nums, ctm); break;
      case 'BT': tm = [1, 0, 0, 1, 0, 0]; tlm = tm.slice(); break;
      case 'Td': if (nums.length === 2) { tlm = mul([1, 0, 0, 1, nums[0], nums[1]], tlm); tm = tlm.slice(); } break;
      case 'TD': if (nums.length === 2) { tl = -nums[1]; tlm = mul([1, 0, 0, 1, nums[0], nums[1]], tlm); tm = tlm.slice(); } break;
      case 'Tm': if (nums.length === 6) { tm = nums.slice(); tlm = nums.slice(); } break;
      case 'T*': tlm = mul([1, 0, 0, 1, 0, -tl], tlm); tm = tlm.slice(); break;
      case 'TL': if (nums.length) tl = nums[0]; break;
      case 'Ts': if (nums.length) rise = nums[0]; break;
      case 'Tf': if (nums.length) tfs = nums[nums.length - 1]; break;
      case 'Tj': case 'TJ': if (inRect()) drop(''); break;
      case "'": tlm = mul([1, 0, 0, 1, 0, -tl], tlm); tm = tlm.slice(); if (inRect()) drop('T*'); break;
      case '"': {
        tlm = mul([1, 0, 0, 1, 0, -tl], tlm); tm = tlm.slice();
        if (inRect()) drop(nums.length >= 2 ? `${nums[0]} Tw ${nums[1]} Tc T*` : 'T*');
        break;
      }
      default: break;
    }
    void tfs;
    args = [];
  }
  out.push(src.slice(last));
  return { text: out.join(''), dropped };
}

const lat1 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return s; };
const unlat1 = s => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; };

// 한 쪽의 글자 출력을 영역별로 지운다. 지운 개수를 돌려준다
export function stripPageText(doc, page, rects) {
  const b = page.getCropBox();
  const r = ((page.getRotation().angle % 360) + 360) % 360;
  const { x: x0, y: y0, width: W, height: H } = b;
  const u2d = (ux, uy) => r === 0 ? [ux - x0, y0 + H - uy] : r === 90 ? [uy - y0, ux - x0] : r === 180 ? [x0 + W - ux, uy - y0] : [y0 + H - uy, x0 + W - ux];
  const c = page.node.Contents();
  let streams = [];
  if (c instanceof PDFRawStream) streams = [c];
  else if (c instanceof PDFArray) streams = c.asArray().map(ref => doc.context.lookup(ref)).filter(s => s instanceof PDFRawStream);
  else return 0;
  if (!streams.length) return 0;
  const joined = streams.map(s => lat1(decodePDFRawStream(s).decode())).join('\n');
  const res = stripTextOps(joined, rects, u2d);
  if (!res.dropped) return 0;
  const ref = doc.context.register(doc.context.flateStream(unlat1(res.text)));
  page.node.set(PDFName.of('Contents'), ref);
  return res.dropped;
}
