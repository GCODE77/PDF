# PDF 공작소 안드로이드 APK 만들기 (Capacitor, 웹 파일을 APK 안에 넣는 완전 내장 방식)
#   사용: python build_apk.py [작업폴더, 기본 %TEMP%/pdfg-apk] [--build N]
#   - 한글 경로에서는 Gradle·Capacitor 가 깨지므로 영문 임시 폴더에서 빌드하고 결과를 android-app/dist/ 로 복사한다.
#   - 서명 키는 저장소 밖 C:\Users\<사용자>\Documents\PDFGongjakso_signing\ (없으면 새로 만들고, 있으면 재사용). 비밀번호는 그 폴더의 signing.properties 에만 둔다.
#   - 키스토어를 잃어버리면 이후 업데이트가 같은 앱으로 설치되지 않는다. 그 폴더를 백업할 것.
#
# versionCode 규칙(정수 증가): major*1_000_000 + minor*10_000 + patch*100 + build   (build 는 0~99, 같은 버전을 다시 낼 때 --build 1, 2 ...)
#   예) 1.9.1 -> 1090100, 1.9.1 두 번째 빌드 -> 1090101, 2.0.0 -> 2000000. 이미 낸 값보다 항상 커야 한다.
import json, os, re, secrets, shutil, subprocess, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
WEB = HERE.parent
APP_ID = 'io.github.gcode77.pdfgongjakso'
APP_NAME = 'PDF 공작소'
MIN_SDK = 24            # Capacitor 7 기본은 23, 하나 올려 둔다
TARGET_SDK = 36         # Google Play 신규 앱·업데이트는 2026-08-31부터 API 36 이상 필요(설치된 platforms android-36, compileSdk 도 36)
SIGN_DIR = Path.home() / 'Documents' / 'PDFGongjakso_signing'
KEYSTORE = SIGN_DIR / 'pdfgongjakso-release.p12'
PROPS = SIGN_DIR / 'signing.properties'
ALIAS = 'pdfgongjakso'
IS_WIN = os.name == 'nt'
NPM = 'npm.cmd' if IS_WIN else 'npm'
NPX = 'npx.cmd' if IS_WIN else 'npx'

# 웹 파일 중 APK 에 넣는 것(허용 목록 방식: 새 폴더가 생겨도 자동으로 들어가지 않는다)
WEB_FILES = ['index.html', 'manifest.webmanifest', 'version.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md']
WEB_DIRS = ['css', 'js', 'vendor', 'icons']
SKIP_NAMES = shutil.ignore_patterns('candidates', '*.map', 'Thumbs.db', '.DS_Store')
# sw.js 는 일부러 넣지 않는다: 앱 파일이 이미 APK 안에 있어 오프라인 캐시가 필요 없고, APK 를 새로 깔았을 때 옛 캐시가 남는 문제를 피한다(main.js 의 register 는 실패해도 무시된다)


def run(cmd, cwd, **kw):
    print('>', ' '.join(str(c) for c in cmd))
    subprocess.check_call([str(c) for c in cmd], cwd=str(cwd), **kw)


def version_info(build):
    v = json.loads((WEB / 'version.json').read_text(encoding='utf-8'))['version']
    ma, mi, pa = (int(x) for x in v.split('.'))
    assert 0 <= build <= 99
    return v, ma * 1_000_000 + mi * 10_000 + pa * 100 + build


def ensure_keystore():
    """키스토어가 없으면 만든다. 이미 있으면 절대 덮어쓰지 않는다. 비밀번호는 화면·로그에 쓰지 않는다."""
    SIGN_DIR.mkdir(parents=True, exist_ok=True)
    if KEYSTORE.exists():
        if not PROPS.exists():
            sys.exit('키스토어는 있는데 signing.properties 가 없습니다. 백업에서 복원하세요: ' + str(SIGN_DIR))
        return
    pw = secrets.token_urlsafe(24)
    pwfile = SIGN_DIR / '.pw.tmp'
    pwfile.write_text(pw, encoding='ascii')
    try:
        # 비밀번호는 명령줄 대신 파일로 넘긴다(프로세스 목록에 안 보이게). PKCS12 는 키 비밀번호가 저장소 비밀번호와 같다.
        subprocess.check_call(['keytool', '-genkeypair', '-v', '-keystore', str(KEYSTORE), '-storetype', 'PKCS12', '-alias', ALIAS,
                               '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=PDF Gongjakso',
                               '-storepass:file', str(pwfile), '-keypass:file', str(pwfile)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    finally:
        try: pwfile.unlink()
        except OSError: pass
    PROPS.write_text('storeFile=%s\nstorePassword=%s\nkeyAlias=%s\nkeyPassword=%s\n' % (str(KEYSTORE).replace('\\', '/'), pw, ALIAS, pw), encoding='ascii')
    print('새 서명 키스토어를 만들었습니다(경로·비밀번호는 출력하지 않음)')


def copy_web(www):
    shutil.rmtree(www, ignore_errors=True)
    www.mkdir(parents=True)
    for f in WEB_FILES:
        if (WEB / f).exists(): shutil.copy2(WEB / f, www / f)
    for d in WEB_DIRS:
        shutil.copytree(WEB / d, www / d, ignore=SKIP_NAMES)
    # js/native.js 가 처음 쓸 때 불러오는 Capacitor 런타임(@capacitor/core, MIT). 웹 저장소에는 없고 APK 에만 넣는다
    cap = www.parent / 'node_modules' / '@capacitor' / 'core' / 'dist' / 'capacitor.js'
    (www / 'vendor' / 'capacitor').mkdir(parents=True, exist_ok=True)
    shutil.copy2(cap, www / 'vendor' / 'capacitor' / 'capacitor.js')
    n = sum(1 for _ in www.rglob('*') if _.is_file())
    print('웹 파일 %d개 복사' % n)


def make_icons(res):
    """icons/ 의 기존 3번 아이콘으로 적응형 아이콘 생성: 배경=단색(아이콘 가장자리색), 앞=icon-maskable-512(안전 영역에 맞춰 71% 로 줄임), 옛 기기용 사각·원형"""
    from PIL import Image, ImageDraw
    mask_src = Image.open(WEB / 'icons' / 'icon-maskable-512.png').convert('RGBA')
    bg = mask_src.getpixel((2, 2))[:3]
    hexcol = '#%02X%02X%02X' % bg
    dens = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}
    for d, k in dens.items():
        out = res / ('mipmap-' + d)
        out.mkdir(parents=True, exist_ok=True)
        fg_px = int(108 * k)
        canvas = Image.new('RGBA', (fg_px, fg_px), (0, 0, 0, 0))
        inner = int(fg_px * 0.71)
        canvas.paste(mask_src.resize((inner, inner), Image.LANCZOS), ((fg_px - inner) // 2, (fg_px - inner) // 2))
        canvas.save(out / 'ic_launcher_foreground.png')
        px = int(48 * k)
        sq = mask_src.resize((px, px), Image.LANCZOS)
        sq.save(out / 'ic_launcher.png')
        m = Image.new('L', (px * 4, px * 4), 0)
        ImageDraw.Draw(m).ellipse((0, 0, px * 4 - 1, px * 4 - 1), fill=255)
        rd = Image.new('RGBA', (px, px), (0, 0, 0, 0))
        rd.paste(sq, (0, 0), m.resize((px, px), Image.LANCZOS))
        rd.save(out / 'ic_launcher_round.png')
    any26 = res / 'mipmap-anydpi-v26'
    any26.mkdir(parents=True, exist_ok=True)
    xml = ('<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
           '    <background android:drawable="@color/ic_launcher_background"/>\n    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>\n</adaptive-icon>\n')
    (any26 / 'ic_launcher.xml').write_text(xml, encoding='utf-8')
    (any26 / 'ic_launcher_round.xml').write_text(xml, encoding='utf-8')
    (res / 'values').mkdir(parents=True, exist_ok=True)
    (res / 'values' / 'ic_launcher_background.xml').write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">%s</color>\n</resources>\n' % hexcol, encoding='utf-8')
    # 템플릿이 만든 기본 아이콘 중 쓰지 않는 것(drawable 의 안드로이드 로봇 등)은 남겨 둬도 매니페스트가 참조하지 않는다
    print('아이콘 생성 완료 (배경색 %s)' % hexcol)


def patch_native(proj, ver, vcode):
    app = proj / 'android' / 'app'
    # 1) minSdk·targetSdk·compileSdk
    vg = proj / 'android' / 'variables.gradle'
    t = vg.read_text(encoding='utf-8')
    t = re.sub(r'minSdkVersion = \d+', 'minSdkVersion = %d' % MIN_SDK, t)
    t = re.sub(r'targetSdkVersion = \d+', 'targetSdkVersion = %d' % TARGET_SDK, t)
    t = re.sub(r'compileSdkVersion = \d+', 'compileSdkVersion = %d' % TARGET_SDK, t)
    vg.write_text(t, encoding='utf-8')
    # 2) 버전 + 서명 설정(signing.properties 를 읽는다. 값은 빌드 로그에 나오지 않는다)
    bg = app / 'build.gradle'
    t = bg.read_text(encoding='utf-8')
    t = re.sub(r'versionCode \d+', 'versionCode %d' % vcode, t)
    t = re.sub(r'versionName "[^"]*"', 'versionName "%s"' % ver, t)
    signing = '''
    signingConfigs {
        release {
            def p = new Properties()
            def pf = new File(System.getenv("PDFG_SIGNING_PROPS") ?: "")
            if (pf.isFile()) { pf.withInputStream { p.load(it) } }
            if (p.getProperty("storeFile")) {
                storeFile file(p.getProperty("storeFile"))
                storePassword p.getProperty("storePassword")
                keyAlias p.getProperty("keyAlias")
                keyPassword p.getProperty("keyPassword")
            }
        }
    }
'''
    assert 'buildTypes {' in t
    t = t.replace('    buildTypes {', signing + '    buildTypes {', 1)
    t = t.replace('        release {\n            minifyEnabled', '        release {\n            signingConfig signingConfigs.release\n            minifyEnabled', 1)
    assert 'signingConfig signingConfigs.release' in t, 'release 블록을 못 찾았습니다(템플릿이 바뀜)'
    bg.write_text(t, encoding='utf-8')
    # 3) 매니페스트: 자동 백업 끄기(최근 파일이 클라우드 백업으로 나가지 않게)
    mf = app / 'src' / 'main' / 'AndroidManifest.xml'
    t = mf.read_text(encoding='utf-8')
    t = t.replace('android:allowBackup="true"', 'android:allowBackup="false"')
    mf.write_text(t, encoding='utf-8')
    # 4) Android 15 이상의 가장자리까지 그리기 강제를 끈다(상태 표시줄 밑으로 화면이 들어가지 않게). 안전 영역 CSS 가 없는 웹 화면용
    v35 = app / 'src' / 'main' / 'res' / 'values-v35'
    v35.mkdir(parents=True, exist_ok=True)
    (v35 / 'styles.xml').write_text('''<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:background">@null</item>
        <item name="android:windowOptOutEdgeToEdgeEnforcement">true</item>
    </style>
</resources>
''', encoding='utf-8')
    make_icons(app / 'src' / 'main' / 'res')


def sdk_dir():
    return os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or str(Path.home() / 'AppData' / 'Local' / 'Android' / 'Sdk')


def check_sdk_visible():
    """Microsoft Store 별칭(WindowsApps 의 python.exe)으로 실행한 파이썬은 AppData 의 Local 폴더가 가상화되어 Android SDK 가 안 보이고,
    그 아래에서 돌린 Gradle 은 「SDK location not found」로 실패한다(이 PC 에서 겪음). 실제 python.exe 경로로 직접 실행해야 한다."""
    if os.path.isdir(sdk_dir()): return
    sys.exit('Android SDK 폴더가 이 파이썬에서 안 보입니다: ' + sdk_dir() + '\n'
             'Microsoft Store 별칭의 python 이면 AppData 가 가상화된 것입니다. 실제 경로로 직접 실행하세요. 예)\n'
             '  "%LOCALAPPDATA%\\Python\\pythoncore-3.14-64\\python.exe" build_apk.py')


def main():
    check_sdk_visible()
    args = [a for a in sys.argv[1:]]
    build = 0
    if '--build' in args:
        i = args.index('--build'); build = int(args[i + 1]); del args[i:i + 2]
    work = Path(args[0]) if args else Path(os.environ.get('TEMP', '.')) / 'pdfg-apk'
    ver, vcode = version_info(build)
    print('버전 %s, versionCode %d, 작업 폴더 %s' % (ver, vcode, work))
    if re.search(r'[^\x00-\x7f]', str(work)): sys.exit('작업 폴더는 영문 경로여야 합니다')
    ensure_keystore()
    work.mkdir(parents=True, exist_ok=True)
    for f in ('package.json', 'capacitor.config.json'): shutil.copy2(HERE / f, work / f)
    if not (work / 'node_modules' / '@capacitor' / 'cli').exists():
        run([NPM, 'install', '--no-audit', '--no-fund'], work)
    copy_web(work / 'www')
    shutil.rmtree(work / 'android', ignore_errors=True)
    run([NPX, 'cap', 'add', 'android'], work)
    run([NPX, 'cap', 'sync', 'android'], work)
    patch_native(work, ver, vcode)
    # Capacitor 7 은 자바 21 로 컴파일하도록 적혀 있다. 이 PC 는 JDK 17 이라 작업 폴더 안의 복사본에서만 17 로 낮춘다(소스에 21 전용 문법이 없을 때만 통함, 안 되면 JDK 21 설치)
    for g in list((work / 'node_modules' / '@capacitor').glob('*/android/**/build.gradle')) + list((work / 'node_modules' / '@capacitor' / 'android' / 'capacitor').glob('build.gradle')) + list((work / 'android').glob('**/*.gradle')):
        t = g.read_text(encoding='utf-8')
        t2 = t.replace('VERSION_21', 'VERSION_17').replace('jvmToolchain(21)', 'jvmToolchain(17)')
        if t2 != t: g.write_text(t2, encoding='utf-8')
    sdk = sdk_dir()
    (work / 'android' / 'local.properties').write_text('sdk.dir=' + sdk.replace('\\', '/') + '\n', encoding='ascii')
    env = dict(os.environ, PDFG_SIGNING_PROPS=str(PROPS))
    gradlew = str(work / 'android' / ('gradlew.bat' if IS_WIN else 'gradlew'))
    run([gradlew, '--no-daemon', '--console=plain', 'assembleRelease', 'bundleRelease'], work / 'android', env=env)
    apk = work / 'android' / 'app' / 'build' / 'outputs' / 'apk' / 'release' / 'app-release.apk'
    if not apk.exists():
        cands = list((work / 'android' / 'app' / 'build' / 'outputs' / 'apk' / 'release').glob('*.apk'))
        sys.exit('APK 를 찾지 못했습니다: ' + str(cands))
    dist = HERE / 'dist'
    dist.mkdir(exist_ok=True)
    out = dist / 'PDF-Gongjakso.apk'
    shutil.copy2(apk, out)
    print('완료:', out, '(%.1f MB)' % (out.stat().st_size / 1048576))
    aab = work / 'android' / 'app' / 'build' / 'outputs' / 'bundle' / 'release' / 'app-release.aab'   # Google Play 업로드용
    if not aab.exists(): sys.exit('AAB 를 찾지 못했습니다: ' + str(aab))
    out2 = dist / 'PDF-Gongjakso.aab'
    shutil.copy2(aab, out2)
    print('완료:', out2, '(%.1f MB)' % (out2.stat().st_size / 1048576))


if __name__ == '__main__':
    main()
