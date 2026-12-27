"""動作對照圖：每個動作四格，照按鈕順序排兩欄。"""
import re
from PIL import Image, ImageDraw, ImageFont
F = lambda n: ImageFont.truetype('/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc', n)
src = open('src/domain/gear.ts').read()
M = re.findall(r"id: '(\w+)', gear: '([^']+)', name: '([^']+)'", src)
NEW = ('ROW', 'CURL')
PICK = dict(SQUAT=(0, 2, 3, 7), DUMBBELL=(0, 1, 2, 3), BENCH=(0, 1, 2, 3), ROW=(0, 1, 2, 3), CURL=(0, 1, 2, 3), PULLDOWN=(0, 1, 2, 3), KETTLEBELL=(0, 1, 2, 3), HEXBAR=(0, 1, 2, 3), PLATE=(0, 1, 2, 3), RINGS=(0, 1, 2, 3), TRX=(0, 1, 2, 3),
            BALL=(1, 3, 4, 5), SLED=(0, 2, 4, 6), BOX=(1, 3, 4, 5), ROPE=(0, 2, 4, 6), BAG=(0, 2, 4, 6), BIKE=(0, 2, 4, 6), ROLL=(0, 2, 4, 6), STRETCH=(0, 2, 4, 7), PLANK=(0, 2, 4, 6), CORE=(0, 2, 4, 6), YOGABALL=(0, 1, 2, 3), BALLPLANK=(0, 2, 4, 6))
O, W, H, T = 'tests/render/out/gear/', 236, 200, 44
half = (len(M) + 1) // 2
im = Image.new('RGB', ((W * 4 + 40) * 2 + 40, 110 + half * (H + T + 14)), (255, 248, 234)); g = ImageDraw.Draw(im)
g.text((40, 55), f'器材檢視：{len(M)} 個動作', font=F(44), fill=(23, 52, 58), anchor='lm')
g.text((im.width - 40, 55), '黃色標籤是這次新加的', font=F(28), fill=(82, 104, 108), anchor='rm')
for n, (k, gear, name) in enumerate(M):
    x0, y0 = 40 + (n // half) * (W * 4 + 40), 110 + (n % half) * (H + T + 14)
    t = f'{n + 1}. {gear}・{name}'
    w = g.textlength(t, font=F(28))
    if k in NEW: g.rounded_rectangle((x0 - 6, y0 + 3, x0 + w + 12, y0 + T - 3), 10, fill=(255, 201, 60))
    g.text((x0 + 3, y0 + T / 2), t, font=F(28), fill=(23, 52, 58), anchor='lm')
    for j, i in enumerate(PICK[k]):
        s = Image.open(f'{O}{k}-{i}.png').convert('RGB'); cx, cy = s.width // 2, s.height // 2
        w2, h2 = 755, 640
        im.paste(s.crop((cx - w2 // 2, cy - h2 // 2, cx + w2 // 2, cy + h2 // 2)).resize((W - 4, H), Image.LANCZOS), (x0 + j * W, y0 + T))
im.save('tests/render/out/動作對照圖.png'); print(im.size, len(M))
