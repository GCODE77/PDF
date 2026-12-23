# PDF 공작소 — 세션 인수인계 (HANDOFF)

> 마지막 정리: 2026-12-23 · 현재 버전 **v2.1.2** · 이 문서만 읽어도 이어서 작업할 수 있도록 작성.
> 사용자와의 대화는 **항상 한국어**로 한다(영어로 답했다가 지적받은 적 있음). 사용자는 비개발자 관점에서 화면·동작을 캡처로 알려 주는 방식으로 피드백한다.

## 1. 한눈에
- 위치: `03_개인앱\PDF편집기` (프로젝트 루트) (빌드 없는 정적 PWA + Electron 설치본)
- 저장소: https://github.com/GCODE77/PDF (공개, Pages 배포 = https://gcode77.github.io/PDF/ , 릴리스에 설치 파일만, ZIP은 v1.8.0부터 배포 중단)
- 보조 저장소: `GCODE77/GCODE77.github.io` (공개, **사용자 승인으로 생성**) — 소문자 `/pdf` 등 잘못된 주소를 `/PDF/` 로 이동시키는 안내 페이지만 있음
- 앱 이름 「PDF 공작소」, 저작권 「© 2026 GLORY KIM」, 아이콘은 사용자가 고른 3번(겹친 문서 + PDF 글자)
- 대상: 폰(안드로이드·아이폰, PWA) + PC(웹 / Windows 설치 앱). 모든 처리는 기기 안에서만(파일 업로드 없음)
- 개발 서버: `.claude/launch.json`의 `pdf-studio` (python http.server, 포트 8772). 브라우저 패널로 확인
- 공개 저장소 규칙(사용자 지시): **중요한 PDF·업무 문서는 절대 올리지 않는다**(`tests/pdf/`·`research.md`·`plan.md` 는 `.gitignore`), 사용자 PC 이름·회사 메일이 공개 파일·커밋에 남으면 안 된다(작성자 이메일은 `GCODE77@users.noreply.github.com`, 과거 이력은 한 번 다시 써서 지움). ZIP 배포는 하지 않는다(설치 파일만).
- 소개서(공유용 A4 1장 PDF): `03_개인앱\PDF공작소_소개자료\` (저장소 밖). `PDF공작소_소개.pdf`가 최종본(시작하기·링크 없음), 원본은 HTML, 화면 사진은 가상 데이터(한솔상사·바다상회)만 사용. 기능이 바뀌면 이 소개서도 갱신을 제안한다.

## 2. 지금까지 만든 것 (버전별)
| 버전 | 내용 |
|---|---|
| 1.0 | 편집·변환·서명·압축·OCR·페이지 정리·검색·워터마크·암호 등 기본 기능, PWA, GitHub 공개 배포, 이름/아이콘 확정 |
| 1.1.0~1.1.2 | 홈(최근 파일·별표)·메뉴 막대, Electron 설치 앱, 새 버전 알림·자동 업데이트, 작업표시줄 아이콘(rcedit), 업데이트 EBUSY 수정 |
| 1.2.0 | 변환기(Word·PPT·엑셀·HTML·MD·TXT·CSV), **본문 글자 수정**, 교정, 양식, 도형·밑줄·취소선, 서명 글꼴, 1/2/4쪽 보기, Adobe식 메뉴·도구 패널, 문서 탭(닫기·이동), 기본 PDF 앱 안내 |
| 1.2.1 | 자동 업데이트 실행 실패(파일 잠김) 수정, Windows 기본 앱 목록 등록(HKCU Capabilities) |
| 1.3.0~1.3.1 | 본문 수정 서식(글꼴·크기·굵게·기울임·밑줄·취소선·색), 무료 글꼴 38종 |
| 1.3.2~1.3.3 | 구형 폰 브라우저 호환(최상위 await 제거)·시작 실패 안내, 창 닫기 버그(beforeunload), 서명 굵기 막대, Esc 대화상자 닫기, 404 안내 |
| 1.3.4~1.3.5 | 자동 업데이트 안정화(재시도·이유 안내·수동 설치 폴더), 설치 프로그램 한국어 문구 보정(OK→확인) |
| 1.3.6~1.3.7 | 홈 큰 버튼 「PDF ↔ 사진 변환」, **빈 페이지 찾기·삭제 + 파일철 구멍 자국 지우기** |
| 1.4.0 | 진행창 수정(대화상자 뒤에 가려져 있었음)·N/M장·퍼센트·남은 시간, **뒤집힌 쪽 자동 바로잡기**, **중복 쪽 제거**(합치기 옵션), 페이지 정리 확대(Ctrl 돋보기·휠·더블클릭) |
| 1.5.0 | **OCR 백그라운드 작업**(다른 문서 열어 작업 가능·병렬·임시저장·중지/취소), 쪽 패널 글자/그림 표시, 모든 긴 작업에 「중지·지금까지 적용」, 회전 후 보던 위치 유지 |
| 1.6.0 | **AI용 마크다운 변환**(구조·머리글/쪽번호 제거·스캔 OCR·나누기·여러 파일·클립보드) |
| 1.6.1 | 회전·삭제 등 다시 그릴 때 화면 깜빡임 제거(새 그림을 따로 그려 바꿔치기, 썸네일 유지) |
| 1.6.2 | 서명·사진을 마우스로 자유롭게 회전(위쪽 손잡이, Shift=15°, 「똑바로」), 저장 PDF에도 반영 |
| 1.6.3 | 회전 손잡이에 회전 모양 마우스 커서 |
| 1.6.4 | 빈 곳에서 시작하는 글자 드래그 선택 보정(`initBlankDragSelect`) |
| 1.6.5 | 본문 수정에서 누른 자리에 커서 표시(전체 선택은 Ctrl+A) |
| 1.7.0 | 변환기 개선: 도면·벡터 그림을 사진으로 가져오기(`layout.js` findFigures/renderRegion, 쪽 전체 사진 옵션), 엑셀 위치·칸크기 격자 재작성+그림, Word 「원본 위치 그대로」 배치(틀·떠 있는 표·고정 그림), 글자 상자 회전 |
| 1.8.0 | **저장 완료 창**(`state.js savedDialog`, `desktop/main.js` will-download 추적·`open-path`/`show-in-folder`, 열기 허용 목록), **표 인식 개선**(`layout.js` gridLines로 4.5pt 틈새 열 병합, 폼 XObject 행렬 처리, 겹친 표는 가장 작은 표 우선, 엑셀 열·병합 축소), **「애매한 표는 그림으로」**(`tableConfidence`, `opts.tableImage`). 설계·측정 기록: research.md, plan.md, tests/pdf/측정기록.md |
| 1.8.1 | 홈 최근 파일: 위쪽 「전체 지우기」(별표는 기본 유지)와 「선택」(체크박스 선택 삭제, `home.js` selecting/selected, `recent.js` removeMany·clearRecent(includeStar)) |
| 1.9.0 | **모자이크 가리기**(교정 도구의 가리는 방식 선택, `pdfcore.js` pixelate·mosaicTile), **저장 때 원본 잔존 수정**(`finalizeSave`·`pruneUnreachable`·`detachPageLinks`로 모든 저장 경로 정리, 쪽 삭제·추출·순서·합치기·교정에서 고아 쪽이 남던 문제), OCR·교정 경합 잠금(`D.withDocLock`), 「글자만 제거」 기본값을 그림 방식으로 |
| 1.9.1 | **복합기 스캔 PDF(CCITT·JBIG2) 글자·표가 안 보이던 문제 수정**: pdf.js 6.x 는 해독기를 wasm 으로 따로 받아 쓰므로 `vendor/pdfjs/wasm/`(jbig2·openjpeg·qcms)를 추가하고 `doc.js`에서 `wasmUrl`·`cMapUrl`·`standardFontDataUrl`을 절대 주소(`PJS`)로 넘김(상대 경로는 작업 스레드 기준으로 풀려 못 찾음) |
| **2.0.0(2026-11-30)** | **분할 확장**(`split.js`: 6방식·가위 미리보기), **책 보기**(`viewer.js` layout book·rtl), **인쇄 고도화**(`printcore.js` 사본 엔진·타일, `printdlg.js` 대화상자), **새 창·탭 분리**(`winlink.js`, `desktop/main.js`·`preload.js`). 설계: plan.md·research.md, 현황: progress.md. 릴리스함 |
| 2.0.1~2.0.2 | 도장 만들기, 양식 칸 글자 편집, 메모 겹침 수정, 자동 업데이트 내려받기 4방식, Play 스토어 준비(AAB·개인정보 안내·아이콘·스크린샷) |
| 2.1.0 | 본문·글자 서식 막대 상시 표시, 같은 서식 찾기, 고친 글자 다시 고치기, 영역 선택·복사·붙여넣기, 단축키와 툴팁 |
| 2.1.1 | 메모 배경색·투명도 |
| 2.1.2 | **설치 앱 인쇄를 앱 안 「프린터 선택」 + 무대화상자 인쇄로 교체**(`js/printnative.js`, `desktop/main.js` `list-printers`·`print-pages`·`cancel-print`), 진행창 취소 버튼은 취소를 처리하는 호출에만(`busy(msg,{cancellable|stoppable|onCancel})`), 암호창 가림·글자 재편집 이력·영역 복사(교정 노출)·업데이트 취소 등 수정 |

## 3. 코드 지도 (`js/`)
- `main.js` 진입점. **문서 탭 관리**(`docs[]`, `activeId`, `stashActive/switchTo/closeTab`), `S.docId()`, `S.applyToDoc(docId, fn, {pages})`(보고 있지 않은 탭에도 결과 적용), 홈 카드, 저장/공유, 기본 앱 안내 대화상자, 단축키
- `state.js` 전역 상태 `S`, `h()`(DOM 헬퍼), `modal()`(Esc 닫기·스택), `busy(msg,{stoppable})`(진행창: N/M장 자동 파싱·퍼센트·ETA·중지/취소), `toast`
- `doc.js` 열기(암호 문서→이미지 사본), 실행 취소 이력, `applyBytes/flush/currentBytes`(편집 개체를 PDF에 굽는 `flat()`; 양식 필드는 `core2.addFormFields`)
- `viewer.js` 페이지 표시·6가지 보기 방식(single/scroll/two/twoscroll/four/fourscroll, 표지·간격), 편집 개체(텍스트·이미지·형광펜·밑줄·도형·교정·양식 칸·펜), **본문 수정 모드**(`buildEditLayer/startLineEdit`), 서식 막대, `build()`가 보던 쪽·위치 유지
- `side.js` 쪽 패널(썸네일+글자/그림 표시), 목차, 검색, **페이지 정리 화면**(돋보기·크기·더블클릭)
- `tools.js` 변환/OCR/압축/보안/워터마크/서명 등 대화상자 + `TOOLS`·`PANEL`(Adobe 구성). `tools2.js` 교정·양식·머리글·나누기·자르기·속성·이미지 추출·만들기·서명 요청 등 + `TOOLS2`
- `pdfcore.js` pdf-lib 래퍼: `flatten`(개체→PDF), `applyPlan`, `rasterRebuild`(중지 시 남은 쪽 원본 유지), 자체 `subsetFont`, `stripTextOps`(콘텐츠 스트림에서 글자 출력 명령 제거 = 본문 수정/교정의 핵심), `addInvisibleText`
- `core2.js` 머리글·자르기·나누기·속성·양식(listFormFields/fill/create)·`rasterizePages`
- `layout.js` **페이지 분석기**(글줄·문단·표(선/정렬)·그림, 글꼴 이름/굵기) — 변환기·본문 수정·AI 마크다운이 공유. `exporters.js` DOCX/PPTX/XLSX/HTML/MD/TXT/CSV 작성기, `analyzeAll`
- `aimd.js` AI용 마크다운(`convertPdfToMd`, `assemble`, 대화상자). `ocrjob.js` OCR 작업 관리(워커 풀 `makePool`, IndexedDB 임시저장, 작업 상자 UI, `pageHasText`)
- `blank.js` 빈 쪽/구멍 분석(`analyzeBlank`: 잉크 연결요소 + 가장자리 원형 덩어리=구멍), `orient.js` 방향(글자 방향 즉시 + 스캔은 OCR 비교), `dup.js` 중복(글자 해시 + 잉크 겹침)
- `textfonts.js`(문서 글자용 글꼴: 표시·저장·기준선 `baseOf`), `sigfonts.js`(서명용), `menubar.js`(Acrobat식 메뉴·하위 메뉴·테마·읽기 모드), `update.js`, `home.js`, `recent.js`
- `desktop/main.js` Electron 메인: `app://pdf/` 프로토콜, **자동 업데이트**(`install-update`: 3회 재시도·MZ 검사·spawn 재시도→openPath→cmd start→폴더 열기, `update.log`), `registerAssociations`(HKCU 기본 앱 등록), 창 닫기 확인(`will-prevent-unload`), 단일 인스턴스
- **v2.0**: `split.js` 분할 계획 계산(planOne·planFixed·planEven·planRange·planBookmarks·planBySize)과 새 대화상자 `splitDialog`(가위 미리보기). `tools2.js splitDialog`/`printDoc` 은 이제 `split.js`/`printdlg.js` 를 동적 import 하는 얇은 진입점이고 옛 구현은 `splitDialogLegacy`·`printDocLegacy`(롤백·폴백용, printdlg.js 불러오기 실패 시 자동 폴백). `printcore.js` 인쇄 사본 엔진(설정 → 인쇄용 PDF 바이트 + 쪽 지도, 인터페이스는 tests/v2/print/INTERFACE.md), `printdlg.js`(+`css/printdlg.css`) 인쇄 대화상자 `printDialog`. `winlink.js`(+`css/winlink.css`) 새 창 전달·탭 끌어내기·창 동기, `main.js moveToNewWindow`(`tabs` 객체로 메뉴에 노출), `desktop/main.js`·`preload.js` 새 창 IPC. 책 보기는 `viewer.js`(`isBook`, `setLayoutOpt('rtl')`, layout 키 `book`)와 `css/book.css`, 키 처리는 `main.js`.

- **2.1.x 추가**: `printnative.js`(설치 앱 인쇄: pdf.js 로 200dpi JPEG → 메인의 숨은 창 → `print({silent:true})`). 안드로이드 빌드는 `android-app/build_apk.py`(APK+AAB, 서명 키는 저장소 밖), Play 자료는 `android-app/play/`.

## 4. 핵심 설계 메모
- **설치 앱 인쇄**: Windows 인쇄 창은 Electron 앱의 미리보기를 지원하지 않아 쓰지 않는다. 미리보기는 `printdlg.js` 화면이 담당. 첫 쪽과 가로·세로가 다른 쪽은 90도 돌려 같은 용지에 맞춘다. 용지함·인쇄 품질 선택은 없다(프린터 기본값).
- **편집 모델**: 편집은 페이지 좌표(pt, 왼쪽 위 원점) 오버레이 개체(`S.overlays[pageIndex]`)로 쌓고 저장/구조 변경 때 `flatten`으로 PDF에 굽는다. 이력 스냅숏 `{bytes, ov}`.
- **본문 수정** = 화이트박스(`whiteout.edit`) + 새 텍스트 개체. flatten 때 `stripPageText`가 원본 글자 출력(Tj/TJ)을 실제 제거(글자가 줄 안에서 시작하는 것만). 교정(`redact`)도 같은 경로.
- **모자이크 교정**(1.9.0 출시) = `redact` 개체에 `mosaic:1|2|3`(약하게·보통·강하게). `doc.js flattenAll`이 모자이크를 뺀 개체를 굽고 그 쪽을 `core2.rasterizePages(…, mos)`로 그림으로 다시 만들며 `pdfcore.pixelate`(칸 = max(최소 5·7·10pt, 짧은 변/4·3·2), 칸 평균색)로 픽셀화한다. 저장·flush·다른 탭 적용(`main.js applyToDoc`)도 같은 경로라 적용 전 저장해도 원본이 남지 않는다. 화면 미리보기는 `viewer.js mosaicPreview`(쪽 캔버스에서 떠서 같은 칸 크기). 교정 적용은 `D.bake`로 실행 취소 한 번에 돌아간다.
- **교정 저장 안전장치**: pdf-lib `copyPages`는 링크(/Dest)·양식 칸(/Parent→/Kids)·주석 /P를 따라 다른 쪽을 쪽 트리 밖 「고아 쪽」으로 통째로 복사한다(그림으로 바꾼 쪽 원본이 남던 결함, 1.8.1 이전 배포본에도 있음). `pdfcore.detachPageLinks`(복사 전 참조 끊기, 링크는 쪽 번호로 바꿨다가 `relinkPageLinks`로 다시 연결) + `pruneUnreachable`(Root·Info에서 닿지 않는 개체 삭제, 트리 밖 쪽 참조는 null)를 `rasterizePages`·`rasterRebuild`·`flatten`(글자 제거가 있을 때)에 건다. 교정을 굽는 순간(`D.flush/bake`, 다른 탭 `applyToDoc`) 그 문서의 OCR 작업은 `ocrjob.cancelForRedact`로 취소하고 임시저장을 버린다. 검색 표시는 굽지 않고 원본 글자 층에서 pdf.js 조각 실제 폭 + 렌더 잉크 맞춤(`tools2.findRedactBoxes`)으로 찾으며 세로·회전 글자도 포함한다.
- **분석기**: pdf.js `getOperatorList`로 선/사각형/이미지 위치, `getTextContent`로 글줄. pdf.js가 끼워 넣는 공백 조각은 버리고 간격으로 재계산. 글꼴 이름은 `fontExtraProperties:true` 문서에서만 읽힌다.
- **OCR 작업**: 스냅숏 바이트를 별도 pdf.js 문서로 열어 워커 풀(최대 4, 폰 1)이 쪽 단위로 처리 → 쪽마다 IndexedDB 저장 → 끝나면 `S.applyToDoc`. 취소는 임시저장 유지, 중지는 그때까지 적용. 쪽 수가 바뀌면 적용 거부.
- **busy**: `#busy`는 z-index 90(모달 60보다 위). `{stoppable:true}`면 `b.stopped`를 작업이 확인해 부분 결과를 낸다(변환·압축·배경정리·빈쪽·중복·방향·이미지 추출).

## 5. 개발·검증 방법과 함정 (중요)
- **브라우저 패널이 숨겨지면** pdf.js 렌더·타이머가 멈춘다 → 검증 스크립트 첫 줄 `window.requestAnimationFrame = cb => setTimeout(cb,0)`, 긴 대기 전에 `tabs_select`, 한 호출은 45초 이내로 쪼갠다.
- **모듈 캐시**: 로컬에서 JS를 고친 뒤 같은 origin에서 reload 해도 이전 모듈이 남는 일이 잦다 → 서비스워커 해제·`caches` 삭제·`fetch(url,{cache:'reload'})` 후 **다른 URL(`?t=…` 또는 127.0.0.1)로 이동**해서 다시 열기. 그래도 안 되면 `import('/js/x.js?v='+Date.now())`로 직접 시험.
- 셸 도구의 **큰 heredoc(≈8KB↑)은 잘리고 `\\`가 `\`로 줄어든다**(정규식 `\n`이 실제 줄바꿈이 되어 문법 오류가 난 적 있음) → 긴 패치는 Write 도구로 `.py`를 만든 뒤 실행하고, 정규식 있는 JS는 Edit 도구로 고친다. JS 수정 뒤에는 항상 `node --input-type=module --check < 파일`.
- pdf-lib 최소화 빌드는 클래스 이름이 난독화돼 `constructor.name` 비교 불가 → `instanceof`.
- pdf.js constructPath 인자는 `[paintOp, [path데이터], minMax]`. pdf.js 5+의 `Uint8Array.toHex` 문제로 호환(legacy) 빌드를 vendor에 둠.
- 기존 CSS 클래스 충돌 주의: `.tn`(썸네일 번호, absolute), `.sw`(색 견본)와 새 요소가 겹친 적 있음.
- 변환 결과 Word/PPT/엑셀은 python-docx/python-pptx/openpyxl로 **구조만** 검증(실제 Office 렌더링은 못 봄).
- Electron 시험: `desktop/tests/`의 CDP 스크립트(`cdpcheck.mjs`, `regcheck.mjs`, `updtest.mjs`)가 설치본(win-unpacked)을 띄워 업데이트 흐름·기본 앱 등록을 확인(경로 수정 필요). **시험 때 사용자가 쓰는 앱을 죽이지 말 것**(`taskkill /IM` 대신 자신이 띄운 PID만 `/T`로 종료). 기본 앱 등록 시험 후엔 HKCU 흔적을 지운다.
- **pdf.js 6.x 해독기 wasm**: CCITT·JBIG2·JPEG2000 그림은 `vendor/pdfjs/wasm/`(jbig2·openjpeg·qcms)이 있어야 풀린다. `wasmUrl`·`cMapUrl`·`standardFontDataUrl` 은 **절대 주소**로 넘겨야 한다(`doc.js`의 `PJS`). 증상: 복합기 스캔 PDF 에서 글자·표가 거의 안 보이고 콘솔에 「JBig2 failed to initialize」/「ignoring XObject」. 진단은 `page.getOperatorList()` 에 `paintImageMaskXObject` 가 있는지, 작업 스레드 경고는 브라우저 콘솔(`read_console_messages`)에서 본다. pdf.js 를 올릴 때 같은 버전의 `pdfjs-dist` 의 `wasm/` 폴더와 `legacy/build/` 해시를 맞춰 함께 갱신할 것.
- **실제 문서로 시험할 때**: 업무 PDF 는 복사하지 말고 `127.0.0.1` 전용 임시 CORS 서버(`python cors_server.py <폴더> <포트>`)로 읽게 하고 끝나면 그 프로세스만 종료한다. 모듈 캐시를 피하려면 `?t=` 다른 주소 + `import('/js/x.js?v='+Date.now())`.
- **Electron 설치본 시험 방법**: 빌드(`desktop/build.py`)가 `%TEMP%\pdfg-build` 에 electron 을 두므로 `dist/win-unpacked/PDF 공작소.exe` 를 `--user-data-dir=임시폴더 --remote-debugging-port=9342 [PDF 경로]` 로 띄우고, Node 의 `WebSocket` 으로 CDP(`Runtime.evaluate`, `Page.captureScreenshot`)를 쓴다. PDF 경로를 인자로 주면 앱이 그 파일을 자동으로 연다. 네이티브 저장 대화상자는 자동화가 안 돼 「저장→완료 창」 흐름은 못 봤다.
- 릴리스 직전 점검표는 README 「새 버전 내는 방법」 참고. 설치 빌드 실패 시 **릴리스 금지**.
- **v2.0 함정**: (1) `sw.js` 의 `cache.addAll(CORE)` 는 목록의 파일이 하나라도 없으면 설치 전체가 실패하므로, 새 JS·CSS 를 목록에 넣으면 파일이 실제로 있어야 한다. (2) 인쇄는 웹이 프린터 설정(양면·매수)을 제어하지 못하고, 브라우저 인쇄 창의 「배율」이 사본의 실제 용지 크기를 줄일 수 있어 안내 문구가 필수. (3) `printcore` 의 방향 강제는 용지 방향만 바꾸고 내용은 돌리지 않는다. 외부 주석은 Print 표시 있는 것만 굽는다. (4) `desktop/build.py` 는 프로젝트 폴더를 통째로 복사하므로 `tests`(합성 100MB PDF 포함)를 제외하도록 했다(`skip`). 새 폴더를 만들면 설치본에 들어가는지 확인. (5) 새 창으로 옮긴 탭은 실행 취소 이력이 넘어가지 않고, 창마다 업데이트 안내가 중복될 수 있다. (6) 메뉴 「새 창에서 열기」는 PC 폭(820px 초과)에서만 보인다.

- **APK 빌드**: MS Store 별칭 python 은 AppData 가 가상화돼 SDK 를 못 찾는다 → `%LOCALAPPDATA%\Python\pythoncore-*\python.exe` 를 직접 쓴다. 임시 작업 폴더가 지워진 뒤 첫 빌드는 10분을 넘길 수 있으니 백그라운드로 돌린다. C: 여유가 1GB 아래면 gradle 이 실패한다.
- **Electron 인쇄를 무대화상자로 시험**: 설치 폴더를 임시 폴더에 복사해 `resources/app` 에 감싸는 main 을 넣고 `webContents.print` 를 `printToPDF` 로 바꿔치기한다(종이·창 없음). `app.isPackaged` 와 `reg.exe` 호출은 막아야 레지스트리를 건드리지 않는다.

## 6. 사용자 요구·결정 사항 (대화에서 나온 것)
- 어도비 아크로벳처럼 직관적이고 폰·PC 둘 다. 사용자가 보낸 아크로벳 캡처(도구 목록, 보기→페이지 표시 등)는 **그대로 구현**하는 것이 원칙(도구 패널 순서·메뉴 구성).
- 공개 저장소 `PDF` 생성·Pages·릴리스 배포는 사용자 승인 사항. 추가 저장소(안내용)도 승인받고 만들었다. **새 저장소·외부 공개는 다시 확인**할 것.
- 서명 요청/주석 요청은 서버가 없어 「파일 주고받기」 방식임을 밝혔다(진행 추적 불가). 구글 드라이브 직접 연동은 OAuth 클라이언트 ID가 필요해 미구현(사용자에게 안내함, 보류).
- 단톡방 공유용 한 장 소개글을 만들어 준 적 있음(기능 변경 시 갱신 요청 가능).
- 사용자 PC 사정: 회사 PC(보안 프로그램·네트워크 차단 가능성). 자동 업데이트 실패 원인은 확정 못 함 → 실패 이유·`update.log`·수동 설치 폴더 열기로 대응.
- 문구 규칙: 버튼 이름은 실제 이름 그대로(「확인」, 「다시 시도」). 사용자가 짚어 준 사례: 설치 문구 「OK」.
- 사용자는 설치 파일을 따로 공유한다 → 소개서에는 웹 주소·설치 링크를 넣지 않는다. ZIP 배포 중단. 웹 「앱 설치 · 다운로드」 창은 설치 파일(.exe)과 웹앱 설치를 항상 함께 보여 준다(크롬 설치창이 바로 뜨며 .exe 안내가 가려졌던 문제 수정).
- 보안 민감 기능(교정·모자이크)은 독립 검증자 2회 + 기계 검사(`leakcheck.py`: 고아 객체·여러 인코딩 문자열 검색·고아 쪽 재부착 공격)로 확인했고, 중요한 정보에는 검은 상자(그림 방식)를 권장한다는 안내를 앱에 넣었다.
- 사용자는 비용이 드는 유료 서비스·API 를 원하지 않는다(무료만).

## 7. 아직 확인하지 못했거나 열려 있는 것
- 사용자 PC의 **실제 대용량 스캔 문서(36쪽·462쪽·685쪽)**로 OCR·방향·중복·빈 쪽·AI 마크다운을 돌려 본 적 없음(시험용 문서로만 검증). 쪽당 처리 시간·정확도는 미확인.
- 설치 앱의 **실제 자동 업데이트 설치**, Windows 알림 토스트, 기본 앱 목록에 앱이 뜨는 화면, 폰(안드로이드·아이폰) 실기기 동작은 직접 못 봄.
- AI 마크다운의 목록 기호(•, 1.)·「제N조」 규칙, 표 머리행 판단은 실제 문서 검증 필요.
- 큰 문서에서 쪽 회전은 문서 전체를 다시 저장해 몇 초 걸림(메타 회전만 바꾸는 가벼운 방식은 미구현).
- 변환(DOCX 등)·압축 같은 긴 작업은 아직 화면을 막는다(OCR만 백그라운드). 다른 작업도 백그라운드화할지는 사용자 요구가 있으면 검토.
- 다음 후보: OCR 결과로 한 번에 「OCR→방향→빈쪽→중복」 정리 마법사, 구글 드라이브 연동(클라이언트 ID 필요), 대용량 문서 성능 측정.
- **Electron 설치 빌드 확인 범위**: 1.9.1 빌드를 별도 프로필로 띄워 시작·버전·새 API 연결·열기 요청 거부·스캔 PDF 열기(argv)까지 확인했다. **저장 대화상자에서 저장 → 「저장 완료」 창이 뜨는지**, 저장 취소·중단, 실제 자동 업데이트 설치는 못 봤다. 저장이 중단(interrupted)되면 안내 없이 끝난다.
- **스캔 PDF**: 1.9.1 로 복합기(KONICA MINOLTA, CCITT G4 + JPEG 배경) 스캔 27쪽 표시는 확인했다. 이 문서의 변환(DOCX/XLSX)·OCR·표 인식 결과, JBIG2·JPEG2000 압축 스캔 PDF 는 못 봤다. 글자 비율은 PyMuPDF 기준 렌더의 약 75% 수준(앤티앨리어싱 차이).
- 「애매한 표는 그림으로」 임계값(`layout.js TABLE_Q`)은 오너 샘플의 정상 표 분포에 여유를 둔 값이라 실제 애매한 문서에서 맞는지 미검증. 합성 PDF(`tests/pdf/f_애매합성.pdf`)로만 확인.
- `/Rotate=90`만 걸린 쪽은 글자가 세로로 읽혀 글이 빠짐(미해결, 난이도 중간: 회전 없는 뷰포트로 분석하고 색 표본·renderRegion·쪽 크기까지 맞춰야 하며 출력 방향 결정 필요). 칸 안에 사진이 든 표가 그림으로 바뀔 때 사진 중복 여부, 폼 XObject가 실문서에 얼마나 있는지 미확인.
- 엑셀은 한 시트에 열 격자가 하나라 병합이 여전히 많다. 가운데 정렬 제목이 최대 약 20pt 옮겨질 수 있다. 실제 Office 화면은 못 봤다.
- 교정 「글자만 제거 (일부만 지워질 수 있음)」는 글자 출력 명령이 상자 안에서 시작할 때만 지운다. 긴 글줄 속 글자(검색 표시가 만드는 단어 상자가 이 경우), XObject 안 글자, 목차·문서 정보가 남는다(시험으로 확인). 상자 아래 주석·양식 칸이 있는 쪽은 자동으로 그림으로 바꾼다(`tools2.pagesWithAnnotUnderBox`). 「교정 적용」 없이 저장·공유·변환·구조 변경으로 굽는 경로(`doc.flattenAll` 기본값)는 교정 상자가 있는 쪽을 항상 그림으로 굽는다. 글자만 제거는 사용자가 대화상자에서 고를 때만(`bake(…, {boxText:true})`).
- 저장 마무리 `pdfcore.finalizeSave`: 모든 pdf-lib 저장이 거친다. `pruneUnreachable`(뿌리에서 닿지 않는 개체 삭제, 트리 밖 쪽·쪽에 없는 주석 참조 끊기, 위젯이 모두 사라진 양식 필드 제거) 뒤 저장하고 다시 열어 본다. 교정 경로(strict)는 실패 시 저장 중단, 그 밖은 정리 없이 저장(콘솔 경고). 지운 쪽으로 가는 링크 주석은 없애고, 목차 항목은 제목이 남고 목적지만 끊긴다(PyMuPDF 등은 1쪽으로 해석). `removePage` 뒤 `doc.getPages()`는 지운 쪽을 계속 돌려주므로 prune 은 쪽 트리를 직접 따라간다. 저장 때 양식 외형 재생성은 끈다(`updateFieldAppearances:false`, 외형은 core2 가 한글 글꼴로 직접 만든다). 시험용 기계 검사는 scratchpad 의 v3/leakcheck.py(작성자 자체 판정). OCR 결과 넣기(`S.applyToDoc`)와 교정 굽기(`D.bake`)는 `D.withDocLock` 문서별 잠금으로 차례로 실행하고, 넣기 직전 바이트가 바뀌었으면 결과를 버린다.
- 독립 검증: 변환·표 인식(1~3단계)은 독립 검증자 1회, 교정·모자이크는 2회 거쳤고 그 뒤 수정은 기계 검사(작성자 자체 판정)로 닫았다. 모자이크 안내 화면 사진(소개서)은 최종 문구 수정 전에 찍은 것이다.
- **v2.0 못 본 것**: 실제 프린터 출력, 브라우저 인쇄 창의 축소 여부(크롬·엣지·설치본), 짧은 변 뒤집기가 프린터에서 맞는지. 폰·설치본·수백 쪽에서의 분할 성능, 분할 결과로 하위 책갈피 이동·ZIP 선택. 책 보기: 실제 터치·폰, 쪽 크기가 서로 다른 문서. 새 창: 실제 창 밖 끌기, 닫기 확인창, 실제 휠 스크롤, 편집 개체 있는 탭 이동, 설치본 Electron 실행(빌드 안 함). 모든 담당의 자체 시험은 판정 전이며 독립 검증 대기. 인쇄 안내 문구는 Opus 검증 전.

- **2.1.2 못 본 것**: 실제 종이 출력(크기·방향·여백), 양면·흑백 옵션의 실제 적용, 폰의 손가락 확대·키보드. 도형 복사 후 창을 다녀오면 예전 시스템 클립보드가 먼저 붙던 문제는 표식(`clip.sys`, 보이지 않는 글자)으로 고쳤다(배포 전, 가짜 클립보드로만 확인). 취소 경로(추출·나누기·교정 검색·새 창·압축·배경 정리)는 화면 없는 Edge 로 확인했고 작성자 자체 판정이다. 설치 앱의 새 창 취소는 실행하지 못했다.

## 8. 자주 쓰는 명령
```bash
# 문법 확인(JS 수정 후)
node --input-type=module --check < js/파일.js   # node --check js/파일.js 는 ES 모듈 오류를 통과시킬 수 있다
# 설치 파일 빌드(영문 임시 폴더에서) — 실패 시 몇 초 뒤 재시도
python desktop/build.py
# 릴리스(빌드·버전 확인 후)
gh release create vX.Y.Z /tmp/PDF-Gongjakso-Setup.exe --repo GCODE77/PDF --title "PDF 공작소 vX.Y.Z" --latest --notes "..."
```

## v2.2.0 (2026-12-23)
- 「AI에게 물어보기」: js/askai.js. 앱은 문서를 보내지 않고, 사용자가 복사하거나 .md 로 저장해 AI에 넣는다. 확인 창 뒤에만 AI 주소를 연다(주소에 글, 질문, 파일 이름 금지). 웹, 설치 앱, 안드로이드. 안드로이드 실기기 미확인.
- 저장 취소 판정, 입력 중 저장, OCR 중 추가 개체 유지, 쪽 순서 변경 시 책갈피·입력칸 유지, 암호 PDF 는 최근 파일 제외, 권한 암호 처리.
- 파일 합치기와 삽입: 책갈피, 입력칸, 링크, 문서 정보, 레이어, 문서 스크립트 유지. 남지 않는 것: 전자서명 유효성, XFA, 태그, 뒤 파일의 첨부. 삭제·삽입 시 쪽 번호 표기 제거. (앞 절의 「목차 제목은 남는다」류 설명은 삭제한 쪽의 책갈피를 지우는 것으로 바뀜)
- 미확인: 실제 AI 사이트 붙여넣기, 설치 앱 저장 창, Acrobat, 안드로이드 기기.
