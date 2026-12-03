# Google Play 홍보 그림(1024x500) 만들기. 사용: python make_feature.py
from PIL import Image, ImageDraw, ImageFont
from pathlib import Path
here = Path(__file__).resolve().parent
icon = Image.open(here.parent.parent / 'icons' / 'icon-512.png').convert('RGBA').resize((300, 300))
W, H = 1024, 500
im = Image.new('RGB', (W, H), '#1473e6')
d = ImageDraw.Draw(im)
for y in range(H):                                   # 위에서 아래로 살짝 어두워지는 바탕
    c = int(20 + 40 * y / H); d.line([(0, y), (W, y)], fill=(20, 115 - c // 2, 230 - c))
im.paste(icon, (70, 100), icon)
fp = next((p for p in ['C:/Windows/Fonts/malgunbd.ttf', 'C:/Windows/Fonts/malgun.ttf'] if Path(p).exists()), None)
f1 = ImageFont.truetype(fp, 64); f2 = ImageFont.truetype(fp, 30)
d.text((410, 150), 'PDF 공작소', font=f1, fill='white')
d.text((410, 245), '열고 · 고치고 · 서명하고 · 변환', font=f2, fill='#e8f1fd')
d.text((410, 300), '파일은 이 기기 안에서만 처리됩니다', font=f2, fill='#e8f1fd')
im.save(here / 'feature-graphic-1024x500.png')
print('ok', im.size)
