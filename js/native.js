// 안드로이드 앱(Capacitor) 전용 연결부. 웹·Electron 에서는 아무것도 하지 않는다(isNative=false, 가져오기만 해도 부작용 없음).
// 번들러가 없으므로 플러그인 패키지는 import 하지 않는다. APK 안에 들어가는 vendor/capacitor/capacitor.js(@capacitor/core 런타임, 빌드 스크립트가 복사)를
// 처음 쓸 때 불러오고, 네이티브가 알려 주는 플러그인 목록(PluginHeaders)에 대해 registerPlugin(이름)으로 연결한다. 웹·Electron 에서는 이 파일을 아예 불러오지 않는다.
//  - nativeSave(data,name,mime): 앱 캐시 폴더에 쓰고 「공유/저장」 시트를 연다 (blob 앵커 다운로드가 WebView 에서 안 되므로)
//  - navigator.share / canShare 보완: WebView 에는 파일 공유가 없어 공유 단추(main.js)·인쇄용 PDF 공유(printdlg.js)가 숨거나 저장으로 빠진다
//  - window.open 감싸기: http·https 는 시스템 브라우저, mailto·tel 은 기본 앱
//  - 뒤로 가기: 열린 대화상자 닫기 → 문서 화면이면 홈 → 홈이면 두 번 눌러 종료
const cap = typeof window !== 'undefined' ? window.Capacitor : undefined;
export const isNative = !!(cap && cap.isNativePlatform && cap.isNativePlatform());

let rt;
const ensure = () => rt || (rt = new Promise((res, rej) => {
  if (cap.registerPlugin) return res();
  const sc = document.createElement('script'); sc.src = 'vendor/capacitor/capacitor.js';
  sc.onload = () => res(); sc.onerror = () => rej(new Error('앱 연결 모듈을 불러오지 못했습니다'));
  document.head.append(sc);
}));
const proxies = {};
// 주의: registerPlugin 이 돌려주는 프록시는 어떤 속성 이름이든 함수로 답하므로(then 포함) await 하거나 async 함수에서 반환하면 영원히 멈춘다. 항상 호출 시점에 꺼내 쓴다.
const call = async (plugin, method, ...args) => { await ensure(); const p = proxies[plugin] || (proxies[plugin] = cap.registerPlugin(plugin)); return p[method](...args); };
const CHUNK = 3 * 1024 * 1024;            // 3MB 단위(3의 배수라 base64 조각 이음이 맞는다)
const DIR = 'share';

const note = msg => {                      // state.js 를 가져오면 순환 참조가 되므로 같은 모양의 토스트를 직접 만든다
  const box = document.getElementById('toasts'); if (!box) return;
  const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
  box.append(t); setTimeout(() => t.remove(), 2600);
};

const safeName = n => (String(n || 'document.pdf').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim() || 'document.pdf').slice(0, 120);

function b64(u8) {                         // 큰 배열을 스택 넘침 없이 base64 로
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

// 캐시 폴더에 파일을 써서 content/file URI 를 돌려준다
async function writeCache(blob, name) {
  const path = DIR + '/' + Date.now().toString(36) + '/' + safeName(name);
  let uri = '';
  for (let off = 0, first = true; first || off < blob.size; off += CHUNK, first = false) {
    const part = new Uint8Array(await blob.slice(off, off + CHUNK).arrayBuffer());
    const args = { path, data: b64(part), directory: 'CACHE' };
    if (first) { const r = await call('Filesystem', 'writeFile', { ...args, recursive: true }); uri = r.uri; }
    else await call('Filesystem', 'appendFile', args);
  }
  return uri;
}

const isCancel = e => /cancel/i.test(String(e?.message || e));

export async function nativeSave(data, name, mime, onWritten) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const file = safeName(name);
  const uri = await writeCache(blob, file);
  try { onWritten && onWritten(); } catch { /* 무시 */ }
  try {
    await call('Share', 'share', { title: file, files: [uri], dialogTitle: '저장 또는 공유: ' + file });
    note('「파일에 저장」을 고르면 이 기기에 저장됩니다');
  } catch (e) {
    if (isCancel(e)) return false;         // 사용자가 시트를 닫음
    throw e;
  }
  return true;
}

if (isNative) {
  // 지난 번 임시 파일 정리(실패해도 무시)
  call('Filesystem', 'rmdir', { path: DIR, directory: 'CACHE', recursive: true }).catch(() => {});

  // navigator.share / canShare 보완 (WebView 는 파일 공유를 지원하지 않는다)
  try {
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: d => !!d && (!!d.files?.length || !!d.text || !!d.url || !!d.title) });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async d => {
        const files = [];
        for (const f of d?.files || []) files.push(await writeCache(f, f.name));
        try { await call('Share', 'share', { title: d?.title, text: d?.text, url: d?.url, files: files.length ? files : undefined, dialogTitle: d?.title || '공유' }); }
        catch (e) { throw isCancel(e) ? new DOMException('공유를 취소했습니다', 'AbortError') : e; }
      },
    });
  } catch (e) { console.warn('공유 연결 실패', e); }

  // 바깥 링크: window.open 을 가로챈다 (viewer.js·update.js 가 부름)
  const origOpen = window.open.bind(window);
  window.open = function (url, ...rest) {
    const u = String(url || '');
    if (/^https?:\/\//i.test(u)) { call('Browser', 'open', { url: u }).catch(() => note('링크를 열지 못했습니다')); return null; }
    else if (/^(mailto|tel|sms):/i.test(u)) { location.href = u; return null; }
    return origOpen(url, ...rest);
  };

  // 인쇄: WebView 는 iframe 의 PDF 를 그리지도 인쇄하지도 못한다. printdlg.js·tools2.js 가 만드는 숨은 iframe(blob PDF)을 가로채 「인쇄용 PDF 저장·공유」로 바꾼다
  new MutationObserver(list => {
    for (const m of list) for (const n of m.addedNodes) {
      if (n.nodeName !== 'IFRAME') continue;
      const src = n.getAttribute('src') || '';
      if (!src.startsWith('blob:')) continue;
      n.remove();
      fetch(src).then(r => r.blob()).then(b => nativeSave(b, '인쇄용.pdf', 'application/pdf'))
        .then(() => note('이 기기는 바로 인쇄할 수 없어 PDF 를 저장·공유합니다. 프린터 앱을 고르세요'))
        .catch(e => note('인쇄용 PDF 를 만들지 못했습니다: ' + (e?.message || e)));
    }
  }).observe(document.body, { childList: true });

  // 뒤로 가기
  let lastBack = 0;
  call('App', 'addListener', 'backButton', () => {
    const vis = id => { const e = document.getElementById(id); return !!e && !e.hidden; };
    if (vis('busy')) return;                                                // 진행 중에는 무시(중지 단추를 쓰게)
    if (vis('modal-root')) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return; }
    if (vis('editor')) { document.getElementById('brand')?.click(); return; }   // 문서 화면 → 홈(탭은 그대로 남는다)
    const now = Date.now();
    if (now - lastBack < 2200) { call('App', 'exitApp').catch(() => {}); return; }
    lastBack = now; note('한 번 더 누르면 종료합니다');
  }).catch(e => console.warn('뒤로 가기 연결 실패', e));
}
