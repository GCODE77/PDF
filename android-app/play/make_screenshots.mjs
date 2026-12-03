// Google Play 스크린샷 만들기 (가상 데이터만 사용). 사용: node make_screenshots.mjs  (개발 서버 http://localhost:8772 가 떠 있어야 함)
// 크롬을 따로 띄워 CDP 로 1080x2160(긴 변이 짧은 변의 2배) 휴대전화 화면을 찍는다. 쓰는 앱·브라우저는 건드리지 않는다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'screenshots');
fs.mkdirSync(outDir, { recursive: true });
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
const PORT = 9333, BASE = process.env.BASE || 'http://localhost:8772/';
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfg-shot-'));
const proc = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${ud}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
const wait = ms => new Promise(r => setTimeout(r, ms));

let ws, id = 0; const pend = new Map();
async function connect() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const t = list.find(x => x.type === 'page'); if (t) { ws = new WebSocket(t.webSocketDebuggerUrl); break; }
    } catch { /* 아직 안 뜸 */ }
    await wait(500);
  }
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
}
const send = (method, params = {}) => new Promise(res => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails)); return r.result?.result?.value; };
const shot = async name => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(outDir, name), Buffer.from(r.result.data, 'base64')); console.log('저장', name); };
const clickText = t => ev(`(()=>{const b=[...document.querySelectorAll('button,a,[role=button],.card,li')].find(e=>e.offsetParent&&e.textContent.trim().startsWith(${JSON.stringify(t)}));if(!b)return 'none';b.click();return 'ok'})()`);

const DOC = `# 견적서

수신: 바다상회 귀중
발신: 한솔상사
견적일: 2026-12-01

## 견적 내역

1. 사무용 의자      10개     48,000원     480,000원
2. 접이식 테이블     4개     65,000원     260,000원
3. 서류 보관함       6개     32,000원     192,000원
4. 화이트보드        2개     54,000원     108,000원

합계 금액: 1,040,000원 (부가세 별도)

## 비고

납기: 발주 후 7일 이내
결제 조건: 납품 후 30일
유효 기간: 견적일로부터 30일

위와 같이 견적합니다.`;

try {
  await connect();
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 720, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36' });
  await send('Page.navigate', { url: BASE + '?shot=' + Date.now() });
  await wait(3500);
  await ev(`document.head.append(Object.assign(document.createElement('style'),{textContent:'#heroInstall,#btnInstall{display:none!important}'})); true`);   // 안드로이드 앱에서는 설치 안내가 숨겨지므로 같은 모습으로
  await ev(`document.querySelector('#updbar')?.remove(); true`);
  await shot('01_home.png');

  await ev(`(async()=>{const {S}=await import('/js/state.js');const C=await import('/js/core2.js');const b=await C.textToPdf(${JSON.stringify(DOC)},{size:12});await S.openBytes(b,'견적서_한솔상사.pdf');return 1})()`);
  await wait(2500);
  await ev(`document.querySelector('#updbar')?.remove(); document.getElementById('zFitW')?.click(); true`);
  await wait(1500);
  console.log('폭 진단', await ev(`JSON.stringify({vw:document.getElementById('viewer').clientWidth,pw:document.querySelector('.page')?.getBoundingClientRect().width,iw:innerWidth,dpr:devicePixelRatio})`));
  await shot('02_viewer.png');

  console.log('도구 열기', await clickText('도구'));
  await wait(1200);
  await shot('03_tools.png');
  await ev(`(()=>{const x=[...document.querySelectorAll('[aria-label="닫기"]')].filter(e=>e.offsetParent).pop();x?.click();return 1})()`);
  await wait(500);

  // 스탬프 만들기
  await ev(`(async()=>{const T=await import('/js/tools.js');T.stampDialog();return 1})()`);
  await wait(700);
  await ev(`(()=>{const ta=document.querySelector('.m-wrap textarea');ta.value='확인 완료';ta.dispatchEvent(new Event('input'));document.querySelectorAll('.stamp-sw .sw')[2].click();const s=document.querySelector('.m-wrap select');s.value='double';s.dispatchEvent(new Event('change'));const b=document.querySelector('.m-body');const h=[...b.querySelectorAll('h3')].find(e=>e.textContent==='직접 만들기');b.scrollTop=h.offsetTop-8;return 1})()`);
  await wait(600);
  await ev(`[...document.querySelectorAll('.m-foot button')].find(b=>b.textContent==='내 스탬프로 저장').click(); true`);
  await wait(300);
  await ev(`document.querySelector('#toasts')?.replaceChildren(); document.querySelector('.m-body').scrollTop+=250; true`);
  await shot('04_stamp_maker.png');
  await ev(`[...document.querySelectorAll('.m-foot button')].find(b=>b.textContent==='찍기').click(); true`);
  await wait(900);
  await ev(`(async()=>{const V=await import('/js/viewer.js');V.setTool('hand');V.setTool('select');return 1})()`);
  await ev(`document.querySelector('#toasts')?.replaceChildren(); true`);
  await shot('05_stamp_placed.png');

  // 양식 칸 만들기
  await ev(`(async()=>{const V=await import('/js/viewer.js');const {S}=await import('/js/state.js');S.style.fieldKind='text';V.setTool('field');const ov=document.querySelector('.ovl');const r=ov.getBoundingClientRect();const f=(t,x,y)=>ov.dispatchEvent(new PointerEvent(t,{clientX:r.left+x,clientY:r.top+y,bubbles:true,button:0,pointerId:1}));const y0=r.height*0.74;f('pointerdown',r.width*0.12,y0);f('pointermove',r.width*0.72,y0+r.height*0.05);f('pointerup',r.width*0.72,y0+r.height*0.05);return 1})()`);
  await wait(700);
  await ev(`(()=>{const fe=document.querySelector('.ofield');fe.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));const i=fe.querySelector('.finp');i.value='담당자 이름';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));return 1})()`);
  await wait(300);
  await ev(`(async()=>{const V=await import('/js/viewer.js');V.setTool('hand');V.setTool('select');return 1})()`);
  await wait(300);
  await ev(`document.querySelector('#toasts')?.replaceChildren(); true`);
  await shot('06_form_field.png');
  console.log('완료:', outDir);
} catch (e) { console.error('실패', e.message); process.exitCode = 1; }
finally { try { ws?.close(); } catch { /* 무시 */ } proc.kill(); setTimeout(() => { try { fs.rmSync(ud, { recursive: true, force: true }); } catch { /* 무시 */ } process.exit(); }, 1500); }
