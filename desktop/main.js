// PDF 공작소 데스크톱 앱 (Electron) - (c) 2026 GLORY KIM
const { app, BrowserWindow, protocol, Menu, shell, ipcMain, net, dialog, session } = require('electron');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');

const root = path.join(__dirname, 'app');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.gz': 'application/gzip', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream' };
const pdfArg = argv => argv.slice(1).find(a => /\.pdf$/i.test(a) && fs.existsSync(a));
const readPdf = p => { try { return { name: path.basename(p), data: fs.readFileSync(p) }; } catch { return null; } };

// Windows 「설정 → 기본 앱」 목록에 PDF 공작소가 나타나도록 사용자 영역(HKCU)에 등록한다 (관리자 권한 불필요)
const regRun = args => new Promise(res => execFile('reg.exe', args, { windowsHide: true }, () => res()));
async function registerAssociations(force) {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const exe = process.execPath, marker = path.join(app.getPath('userData'), 'assoc.json');
  if (!force) { try { const m = JSON.parse(fs.readFileSync(marker, 'utf8')); if (m.exe === exe && m.v === app.getVersion()) return; } catch { /* 처음 등록 */ } }
  const S = 'HKCU\\Software\\';
  const def = (key, val) => regRun(['add', S + key, '/ve', '/d', val, '/f']);
  const val = (key, name, v) => regRun(['add', S + key, '/v', name, '/d', v, '/f']);
  const prog = 'PDFGongjakso.pdf', cap = 'PDFGongjakso\\Capabilities', base = path.basename(exe);
  await def('Classes\\' + prog, 'PDF 문서');
  await def('Classes\\' + prog + '\\DefaultIcon', '"' + exe + '",0');
  await def('Classes\\' + prog + '\\shell\\open\\command', '"' + exe + '" "%1"');
  await val('Classes\\.pdf\\OpenWithProgids', prog, '');
  await def('Classes\\Applications\\' + base + '\\shell\\open\\command', '"' + exe + '" "%1"');
  await val('Classes\\Applications\\' + base, 'FriendlyAppName', 'PDF 공작소');
  await val('Classes\\Applications\\' + base + '\\SupportedTypes', '.pdf', '');
  await val(cap, 'ApplicationName', 'PDF 공작소');
  await val(cap, 'ApplicationDescription', 'PDF 편집·변환·서명·압축 프로그램');
  await val(cap, 'ApplicationIcon', exe + ',0');
  await val(cap + '\\FileAssociations', '.pdf', prog);
  await val('RegisteredApplications', 'PDF 공작소', 'Software\\' + cap);
  try { fs.writeFileSync(marker, JSON.stringify({ exe, v: app.getVersion() })); } catch { /* 기록 실패는 무시 */ }
}
process.on('uncaughtException', err => console.error('uncaught', err));
const wins = new Set();                       // 열려 있는 모든 PDF 공작소 창
let lastWin = null;                           // 마지막으로 활성이었던 창 (외부 파일 열기·second-instance 대상)
const pending = new Map();                    // webContents.id → 그 창이 시작할 때 가져갈 문서 {name, data, dirty}
const MAX_WINDOWS = 8;
const liveWin = () => (lastWin && !lastWin.isDestroyed() ? lastWin : [...wins].find(w => !w.isDestroyed()) || null);
let initial = (() => { const p = pdfArg(process.argv); return p ? readPdf(p) : null; })();

const WEB_PREFS = () => ({ preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true });
// 앱이 만든 모든 창(createWindow 와 window.open 으로 열린 앱 내부 창)에 같은 처리를 붙인다: 창 목록 등록·닫기 확인·활성 추적·하위 창 처리
function hookWindow(w) {
  wins.add(w); lastWin = w;
  const wcId = w.webContents.id;
  w.setMenuBarVisibility(false);
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('app://pdf/')) return { action: 'allow', overrideBrowserWindowOptions: { width: 1360, height: 880, minWidth: 900, minHeight: 600, icon: path.join(root, 'icons', 'icon-512.png'), backgroundColor: '#f5f6f8', title: 'PDF 공작소', webPreferences: WEB_PREFS() } };
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);   // 웹 주소와 메일 주소만 바깥 프로그램으로. javascript:, file: 등 나머지는 거부
    return { action: 'deny' };
  });
  w.webContents.on('did-create-window', child => hookWindow(child));   // 메뉴 「창 > 새 창」 처럼 window.open 으로 연 창도 목록에 넣는다
  w.webContents.on('will-prevent-unload', e => {
    const r = dialog.showMessageBoxSync(w, {
      type: 'question', buttons: ['저장하지 않고 닫기', '취소'], defaultId: 1, cancelId: 1, title: 'PDF 공작소',
      message: '저장하지 않은 변경 사항이나 진행 중인 작업이 있습니다.', detail: '지금 닫으면 저장하지 않은 편집 내용이 사라지고, 진행 중인 작업은 멈춥니다 (문자 인식 결과는 임시저장됩니다). 닫을까요?',
    });
    if (r === 0) e.preventDefault();          // 닫기 허용
  });
  w.on('focus', () => { lastWin = w; });
  w.on('closed', () => { wins.delete(w); pending.delete(wcId); if (lastWin === w) lastWin = null; });
  return wcId;
}
function createWindow(file, from) {
  const opt = {
    width: 1360, height: 880, minWidth: 900, minHeight: 600, backgroundColor: '#f5f6f8', title: 'PDF 공작소',
    icon: path.join(root, 'icons', 'icon-512.png'),
    webPreferences: WEB_PREFS(),
  };
  if (from && !from.isDestroyed()) {            // 새 창은 보낸 창과 같은 크기로 조금 비껴서
    const b = from.getBounds(); Object.assign(opt, { x: b.x + 40, y: b.y + 40, width: b.width, height: b.height });
  }
  const w = new BrowserWindow(opt);
  const wcId = hookWindow(w);
  if (file) pending.set(wcId, file);
  w.loadURL('app://pdf/index.html');
  return w;
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_e, argv) => {
    const win = liveWin();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const p = pdfArg(argv);
    if (p) win.webContents.send('open-file', readPdf(p));
  });
  // 새 버전 설치 파일을 내려받아 실행 (이 저장소의 릴리스 주소만 허용)
  let updating = false;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const logFile = () => path.join(app.getPath('userData'), 'update.log');
  const log = msg => { try { fs.appendFileSync(logFile(), new Date().toISOString() + ' ' + msg + '\n'); } catch { /* 기록 실패는 무시 */ } };
  // 오래된 임시 설치 파일 정리
  const cleanOld = () => { try { for (const n of fs.readdirSync(os.tmpdir())) if (n.startsWith('pdfg-update-')) { const p = path.join(os.tmpdir(), n); if (Date.now() - fs.statSync(p).mtimeMs > 864e5) fs.rmSync(p, { recursive: true, force: true }); } } catch { /* 무시 */ } };
  // 내려받기: 방식을 바꿔 가며 시도한다(Chromium fetch → Chromium request → Node https(HTTP/1.1) → curl.exe).
  // 회사망·프록시·HTTP2 오류로 한 방식이 막혀도 다른 방식은 되는 경우가 많다.
  const toFile = (stream, file, total, e, signal) => new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file); let got = 0;
    signal.addEventListener('abort', () => { stream.destroy?.(); out.destroy(); reject(signal.reason); }, { once: true });
    out.on('error', reject); out.on('close', () => resolve(got));
    stream.on('data', c => { got += c.length; if (!out.write(c)) { stream.pause(); out.once('drain', () => stream.resume()); } if (total) e.sender.send('update-progress', got / total); });
    stream.on('end', () => out.end());
    stream.on('error', err => { out.destroy(); reject(err); });
    stream.on('aborted', () => { out.destroy(); reject(new Error('연결이 끊겼습니다')); });
  });
  const dlFetch = async (url, e, file, signal) => {
    const res = await net.fetch(url, { signal });
    if (!res.ok) throw new Error('서버가 파일을 주지 않았습니다 (HTTP ' + res.status + ')');
    const total = +res.headers.get('content-length') || 0;
    const { Readable } = require('stream');
    return { got: await toFile(Readable.fromWeb(res.body), file, total, e, signal), total };
  };
  const dlRequest = (url, e, file, signal) => new Promise((resolve, reject) => {
    const rq = net.request({ url, redirect: 'follow', useSessionCookies: false });
    signal.addEventListener('abort', () => { rq.abort(); reject(signal.reason); }, { once: true });
    rq.on('response', r => {
      if (r.statusCode !== 200) { rq.abort(); return reject(new Error('서버가 파일을 주지 않았습니다 (HTTP ' + r.statusCode + ')')); }
      const total = +r.headers['content-length'] || 0;
      toFile(r, file, total, e, signal).then(got => resolve({ got, total }), reject);
    });
    rq.on('error', reject); rq.end();
  });
  const dlHttps = (url, e, file, signal) => new Promise((resolve, reject) => {
    const https = require('https');
    const go = (u, n) => https.get(u, { signal, headers: { 'User-Agent': 'PDF-Gongjakso-Updater' } }, r => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && n < 6) { r.resume(); return go(new URL(r.headers.location, u).href, n + 1); }
      if (r.statusCode !== 200) { r.resume(); return reject(new Error('서버가 파일을 주지 않았습니다 (HTTP ' + r.statusCode + ')')); }
      const total = +r.headers['content-length'] || 0;
      toFile(r, file, total, e, signal).then(got => resolve({ got, total }), reject);
    }).on('error', reject);
    go(url, 0);
  });
  const dlCurl = (url, e, file, signal) => new Promise((resolve, reject) => {
    const exe = path.join(process.env.SystemRoot || 'C:\Windows', 'System32', 'curl.exe');
    if (!fs.existsSync(exe)) return reject(new Error('curl 없음'));
    const c = spawn(exe, ['-L', '-f', '-sS', '--retry', '2', '-o', file, url], { windowsHide: true });
    signal.addEventListener('abort', () => { c.kill(); reject(signal.reason); }, { once: true });
    let msg = ''; c.stderr.on('data', d => { msg += d; });
    const t = setInterval(() => { try { e.sender.send('update-progress', Math.min(0.99, fs.statSync(file).size / 114e6)); } catch { /* 아직 없음 */ } }, 500);
    c.on('error', err => { clearInterval(t); reject(err); });
    c.on('close', code => { clearInterval(t); code === 0 ? resolve({ got: fs.statSync(file).size, total: 0 }) : reject(new Error('curl 실패 ' + code + ' ' + msg.trim().slice(0, 120))); });
  });
  const DL_MODES = [['fetch', dlFetch], ['request', dlRequest], ['https', dlHttps], ['curl', dlCurl]];
  // 60초 동안 한 바이트도 늘지 않으면 그 방식은 끊고 다음 방식으로. 사용자가 취소하면(cancel) 바로 끊는다
  const STALL_MS = 60000;
  async function download(url, e, file, mode, cancel) {
    const [name, fn] = DL_MODES[mode % DL_MODES.length];
    try { fs.rmSync(file, { force: true }); } catch { /* 무시 */ }
    let r;
    const ac = new AbortController();
    const onCancel = () => ac.abort(new Error('취소'));
    cancel.addEventListener('abort', onCancel, { once: true });
    let last = 0, since = Date.now();
    const watch = setInterval(() => {
      let size = 0; try { size = fs.statSync(file).size; } catch { /* 아직 없음 */ }
      if (size !== last) { last = size; since = Date.now(); } else if (Date.now() - since > STALL_MS) ac.abort(new Error('응답이 없습니다'));
    }, 2000);
    try { cancel.throwIfAborted(); r = await fn(url, e, file, ac.signal); }
    catch (err) { throw new Error('[' + name + '] ' + (ac.signal.reason?.message || err.message || err)); }
    finally { clearInterval(watch); cancel.removeEventListener('abort', onCancel); }
    if (r.total && r.got !== r.total) throw new Error('[' + name + '] 내려받은 파일이 완전하지 않습니다 (' + r.got + '/' + r.total + ')');
    log('downloaded via ' + name + ' ' + r.got + ' bytes');
    return r.got;
  }
  // 설치 파일 실행: 직접 실행 → 셸 실행 → cmd start 순서로 시도 (잠김은 기다렸다 재시도)
  async function launch(file) {
    const errs = [];
    for (let i = 0; i < 40; i++) {
      await wait(i ? 1000 : 300);
      if (!fs.existsSync(file)) throw new Error('설치 파일이 사라졌습니다. 보안 프로그램(백신)이 지웠을 수 있습니다');
      try {
        const child = spawn(file, [], { detached: true, stdio: 'ignore' });
        await new Promise((res, rej) => { child.once('error', rej); child.once('spawn', res); });
        child.unref(); log('launch spawn ok'); return;
      } catch (e2) {
        errs.push(e2.code || String(e2));
        if (e2.code !== 'EBUSY' && e2.code !== 'ETXTBSY' && e2.code !== 'EPERM') break;   // 잠김만 기다렸다 재시도
      }
    }
    log('spawn failed: ' + errs.join(','));
    const err = await shell.openPath(file);                       // 권한 상승이 필요한 경우 등
    if (!err) { log('launch openPath ok'); return; }
    errs.push(err);
    try {
      const c = spawn('cmd.exe', ['/c', 'start', '', file], { detached: true, stdio: 'ignore', windowsHide: true });
      await new Promise((res, rej) => { c.once('error', rej); c.once('spawn', res); });
      c.unref(); log('launch cmd start'); return;
    } catch (e3) { errs.push(e3.code || String(e3)); }
    throw new Error('설치 파일을 실행하지 못했습니다 (' + errs.join(' / ') + ')');
  }
  let updateCancel = null;
  ipcMain.handle('cancel-update', () => { updateCancel?.abort(); });
  ipcMain.handle('install-update', async (e, url) => {
    if (!/^https:\/\/github\.com\/GCODE77\/PDF\/releases\//.test(String(url))) throw new Error('허용되지 않은 주소');
    if (updating) throw new Error('이미 내려받는 중입니다');
    updating = true;
    updateCancel = new AbortController();
    const cancel = updateCancel.signal;
    cleanOld();
    let file = '';
    try {
      // 매번 새 임시 폴더를 써서 이전 시도의 잠긴 파일과 겹치지 않게 한다
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfg-update-'));
      file = path.join(dir, 'PDF-Gongjakso-Setup.exe');
      log('start v=' + app.getVersion() + ' url=' + url);
      let got = 0, lastErr = null;
      for (let t = 1; t <= 8; t++) {                               // 방식을 바꿔 가며 최대 8번
        file = path.join(dir, 't' + t, 'PDF-Gongjakso-Setup.exe');   // 끊은 시도가 늦게 써도 섞이지 않게
        fs.mkdirSync(path.dirname(file), { recursive: true });
        try { got = await download(url, e, file, t - 1, cancel); lastErr = null; break; }
        catch (err) { if (cancel.aborted) return { cancelled: true }; lastErr = err; log('download try ' + t + ' failed: ' + (err.message || err)); await wait(800 * Math.min(t, 3)); }
      }
      if (lastErr) throw new Error('내려받지 못했습니다: ' + String(lastErr.message || lastErr).replace(/^net::/, ''));
      // 회사 보안 장치가 안내 페이지로 바꿔치기한 경우를 걸러낸다
      const head = Buffer.alloc(2); const fd = fs.openSync(file, 'r'); fs.readSync(fd, head, 0, 2, 0); fs.closeSync(fd);
      if (got < 5e6 || head.toString('latin1') !== 'MZ') throw new Error('내려받은 파일이 설치 파일이 아닙니다 (회사 보안 장치·프록시가 막았을 수 있음)');
      if (process.env.PDFG_TEST_FAKE_EXE) fs.copyFileSync(process.env.PDFG_TEST_FAKE_EXE, file);   // 시험용: 실제 설치 대신 가짜 실행 파일
      if (process.env.PDFG_TEST_NO_LAUNCH) return { file, size: got };
      if (cancel.aborted) return { cancelled: true };
      try { await launch(file); }
      catch (err) {
        // 자동 실행이 끝내 안 되면, 내려받은 설치 파일이 있는 폴더를 열어 직접 실행하게 한다
        log('launch failed: ' + (err.message || err));
        try { shell.showItemInFolder(file); } catch { /* 무시 */ }
        throw new Error('MANUAL|' + (err.message || err) + '|' + file);
      }
      setTimeout(() => app.quit(), 800);
      return { started: true };
    } catch (err) {
      log('error: ' + (err.message || err));
      if (!String(err.message).startsWith('MANUAL|')) throw new Error(String(err.message || err) + '|LOG|' + logFile());
      throw err;
    } finally { updating = false; updateCancel = null; }
  });
  // 저장 결과 알림: 완료·취소·중단을 모두 렌더러에 알린다. 경로는 실제로 끝난 저장(completed)에만 담는다
  const saved = [];                                             // 방금 저장된 경로(최근 20개) - 열기 요청은 여기 있는 것만 허용
  const norm = p => path.normalize(String(p || '')).toLowerCase();
  const isSaved = p => typeof p === 'string' && p && saved.includes(norm(p));
  const OPENABLE = /\.(pdf|png|jpe?g|docx|pptx|xlsx|txt|html?|md|csv|zip)$/i;   // 이 앱이 만드는 형식만 열기 허용(허용 목록)
  const RISKY = { test: p => !OPENABLE.test(String(p)) };
  const trackDownloads = () => session.defaultSession.on('will-download', (_e, item, wc) => {
    const origin = (wc && BrowserWindow.fromWebContents(wc)) || null;      // 저장을 시작한 창에 완료 알림을 보낸다
    const url = item.getURL();                                   // 렌더러가 저장 요청을 알아보는 열쇠(blob 주소)
    item.once('done', (_ev, state) => {
      const p = state === 'completed' ? item.getSavePath() : '';
      let size = 0;
      if (p) {
        try { size = fs.statSync(p).size; } catch { /* 없으면 0 */ }
        saved.push(norm(p)); if (saved.length > 20) saved.shift();
      }
      const target = origin && !origin.isDestroyed() ? origin : liveWin();
      const result = p ? 'completed' : state === 'completed' ? 'interrupted' : state;
      if (target) target.webContents.send('download-done', { state: result, url, path: p, name: p ? path.basename(p) : item.getFilename(), size });
    });
  });
  ipcMain.handle('open-path', async (_e, p) => {
    if (!isSaved(p) || RISKY.test(p) || !fs.existsSync(p)) return '허용되지 않았거나 없는 파일입니다';
    return shell.openPath(p);                                   // 빈 문자열이면 성공, 아니면 오류 문구
  });
  ipcMain.handle('show-in-folder', (_e, p) => {
    if (!isSaved(p) || !fs.existsSync(p)) return false;
    shell.showItemInFolder(p); return true;
  });
  ipcMain.handle('open-default-apps', async () => { await registerAssociations(true); return shell.openExternal('ms-settings:defaultapps'); });
  ipcMain.handle('initial-file', e => {
    if (pending.has(e.sender.id)) { const f = pending.get(e.sender.id); pending.delete(e.sender.id); return f; }
    if (initial && wins.size <= 1) { const f = initial; initial = null; return f; }   // 명령줄로 받은 파일은 첫 창만
    return null;
  });
  // 탭을 새 창으로: 문서 바이트를 받아 BrowserWindow 를 하나 더 만들고, 새 창이 시작하며 initial-file 로 가져간다
  const MAX_PRINT_BYTES = 500 * 1024 * 1024;                    // 인쇄·새 창으로 보낼 PDF 크기 상한
  const NEW_WIN_MS = 15000;                                     // 새 창이 시작하며 문서를 가져가기를 기다리는 최대 시간
  const newWins = new Map();                                    // 보내기 토큰 → { w, wcId } (취소 처리용)
  ipcMain.handle('open-in-new-window', async (e, a) => {
    const from = BrowserWindow.fromWebContents(e.sender);
    if (!from || !wins.has(from) || !String(e.senderFrame?.url || '').startsWith('app://pdf/')) throw new Error('허용되지 않은 요청');
    const data = a && a.bytes;
    if (!(data instanceof Uint8Array) || !data.length) throw new Error('문서 데이터가 비어 있습니다');
    if (data.length > MAX_PRINT_BYTES) throw new Error('문서가 너무 커서 새 창으로 보낼 수 없습니다');
    if (Buffer.from(data.buffer, data.byteOffset, Math.min(data.length, 1024)).indexOf('%PDF-') < 0) throw new Error('PDF 파일이 아닙니다');
    if (wins.size >= MAX_WINDOWS) throw new Error('창은 최대 ' + MAX_WINDOWS + '개까지 열 수 있습니다');
    const name = path.basename(String(a.name || '문서.pdf')).slice(0, 200) || '문서.pdf';
    const token = String(a.token || '').slice(0, 40);
    const w = createWindow({ name, data, dirty: !!a.dirty, locked: !!a.locked }, from);
    const wcId = w.webContents.id;
    if (token) newWins.set(token, { w, wcId, owner: from });
    // 새 창이 문서를 가져갈 때까지(pending 에서 사라질 때까지) 기다린다. 시간이 지나도 안 가져가면 그 창을 닫고 실패로 알린다 (원래 탭 유지)
    const t0 = Date.now();
    try {
      for (;;) {
        if (w.isDestroyed()) throw new Error('새 창이 닫혔습니다');
        if (!pending.has(wcId)) break;
        if (Date.now() - t0 > NEW_WIN_MS) { try { w.destroy(); } catch { /* 무시 */ } throw new Error('새 창이 ' + NEW_WIN_MS / 1000 + '초 안에 문서를 받지 못했습니다'); }
        await new Promise(r => setTimeout(r, 100));
      }
    } finally { if (token) newWins.delete(token); }
    return { ok: true, windows: wins.size };
  });
  // 처리 중 창에서 「취소」를 눌렀을 때: 아직 문서를 가져가지 않은 새 창은 닫는다
  ipcMain.handle('cancel-new-window', (e, token) => {
    const from = BrowserWindow.fromWebContents(e.sender);
    const n = newWins.get(String(token || ''));
    if (!from || !wins.has(from) || !n || n.owner !== from) return false;
    newWins.delete(String(token));
    if (!n.w.isDestroyed()) n.w.destroy();                      // 대기 중인 open-in-new-window 는 「새 창이 닫혔습니다」로 끝난다
    return true;
  });
  // 인쇄: Windows 인쇄 창은 미리보기를 지원하지 않아 쓰지 않는다. 화면(렌더러)이 고른 프린터로, 쪽 그림을 숨은 창에 띄워 바로 인쇄한다.
  // 그림은 메모리에만 두고 app://printjob/<토큰>/ 로 내보낸다(임시 파일 없음). 결과는 {status:'printed'|'cancelled'|'failed', reason}. 동시에 한 건만.
  const PRINT_LOAD_MS = 60000;                                  // 숨은 창이 그림을 불러오기를 기다리는 최대 시간
  const printJobs = new Map();                                  // 토큰 → { html, pages: Buffer[] }
  let printing = null;                                          // { from, cancel }
  const trusted = e => {
    const from = BrowserWindow.fromWebContents(e.sender);
    if (!from || !wins.has(from) || !String(e.senderFrame?.url || '').startsWith('app://pdf/')) throw new Error('허용되지 않은 요청');
    return from;
  };
  ipcMain.handle('list-printers', async e => {
    trusted(e);
    return (await e.sender.getPrintersAsync()).map(p => ({ name: p.name, displayName: p.displayName, isDefault: !!p.isDefault }));
  });
  ipcMain.handle('cancel-print', e => { const from = trusted(e); if (printing?.from === from) printing.cancel(); });
  ipcMain.handle('print-pages', async (e, job) => {
    const from = trusted(e);
    const { pages, widthMm, heightMm, deviceName, copies, duplexMode, color } = job || {};
    if (!Array.isArray(pages) || !pages.length || !pages.every(p => p instanceof Uint8Array && p.length)) throw new Error('인쇄할 쪽이 없습니다');
    if (pages.reduce((n, p) => n + p.length, 0) > MAX_PRINT_BYTES) throw new Error('문서가 너무 커서 인쇄할 수 없습니다. 쪽 범위를 나눠 주세요');
    if (!(widthMm > 10 && widthMm < 2000 && heightMm > 10 && heightMm < 2000)) throw new Error('용지 크기가 올바르지 않습니다');
    if (printing) throw new Error('이미 인쇄 중입니다');
    let pw = null, finish = null;
    const done = new Promise(res => { finish = res; });
    printing = { from, cancel: () => finish({ status: 'cancelled' }) };
    const onFromClosed = () => finish({ status: 'cancelled' });
    const token = require('crypto').randomUUID();
    try {
      const imgs = pages.map((_, i) => `<img src="${token}/${i}.jpg">`).join('');
      const html = `<!doctype html><meta charset="utf-8"><style>@page{size:${widthMm}mm ${heightMm}mm;margin:0}html,body{margin:0;padding:0}` +
        `img{display:block;width:${widthMm}mm;height:${heightMm - 0.5}mm;object-fit:contain;break-after:page}img:last-child{break-after:auto}</style>${imgs}`;
      printJobs.set(token, { html, pages: pages.map(p => Buffer.from(p.buffer, p.byteOffset, p.length)) });
      from.once('closed', onFromClosed);
      pw = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
      const win = pw;
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', ev => ev.preventDefault());
      const timer = setTimeout(() => finish({ status: 'failed', reason: '쪽을 불러오는 데 시간이 너무 오래 걸립니다' }), PRINT_LOAD_MS);
      win.webContents.once('did-fail-load', (_ev, code, desc) => finish({ status: 'failed', reason: '쪽을 불러오지 못했습니다 (' + desc + ')' }));
      win.webContents.once('did-finish-load', () => {           // 그림까지 모두 읽힌 뒤에 불린다
        clearTimeout(timer);
        win.webContents.print({
          silent: true, deviceName: String(deviceName || ''), copies: Math.max(1, Math.min(99, copies | 0 || 1)), collate: true,
          duplexMode: ['simplex', 'longEdge', 'shortEdge'].includes(duplexMode) ? duplexMode : 'simplex', color: !!color, printBackground: true,
          margins: { marginType: 'none' }, pageSize: { width: Math.round(widthMm * 1000), height: Math.round(heightMm * 1000) },
        }, (success, reason) => finish(success ? { status: 'printed' } : { status: /cancel/i.test(String(reason)) ? 'cancelled' : 'failed', reason: String(reason || '') }));
      });
      win.loadURL('app://printjob/' + token + '.html').catch(() => {});   // 실패는 did-fail-load 로 처리
      const r = await done;
      clearTimeout(timer);
      return r;
    } catch (err) {
      return { status: 'failed', reason: String(err.message || err) };
    } finally {
      from.removeListener('closed', onFromClosed);
      printJobs.delete(token);
      if (pw && !pw.isDestroyed()) pw.destroy();
      printing = null;
    }
  });
  app.setAppUserModelId('kim.glory.pdfgongjakso');
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    protocol.handle('app', async req => {
      const u0 = new URL(req.url);
      if (u0.host === 'printjob') {                             // 인쇄 중인 쪽(메모리): 토큰을 아는 요청에만, 인쇄가 끝나면 사라진다
        const [head, file] = u0.pathname.replace(/^\//, '').split('/');
        const job = printJobs.get(head.replace(/\.html$/, ''));
        if (job && !file) return new Response(job.html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
        const img = job && job.pages[parseInt(file, 10)];
        return img ? new Response(img, { headers: { 'content-type': 'image/jpeg' } }) : new Response('Not found', { status: 404 });
      }
      let rel = decodeURIComponent(u0.pathname);
      if (rel === '/' || rel === '') rel = '/index.html';
      const f = path.normalize(path.join(root, rel));
      if (!f.startsWith(root)) return new Response('Forbidden', { status: 403 });
      try {
        const data = await fs.promises.readFile(f);
        return new Response(data, { headers: { 'content-type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream' } });
      } catch { return new Response('Not found', { status: 404 }); }
    });
    trackDownloads();
    createWindow(initial); initial = null;
    registerAssociations(false).catch(() => {});
  });
  app.on('window-all-closed', () => app.quit());
}
