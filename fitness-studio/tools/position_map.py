import json
from PIL import Image, ImageDraw, ImageFont

O = 'tests/render/out/'
OUT = 'docs/'
FONT = '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc'
F = lambda n: ImageFont.truetype(FONT, n)
d = json.load(open(O + 'blocks.json'))
E = d['equip']

INK, CREAM, YEL = (23, 52, 58), (255, 248, 234), (255, 201, 60)

# 整個場地：（大門這頭往裡看，左邊鏡子牆，右邊草皮，底牆大窗）
im = Image.open(O + 'scene-gstage2.png').convert('RGB')
im.save(O + '整個場地.png')

# 編號圖
iso = Image.open(O + 'scene-empty.png').convert('RGBA')
ov = Image.new('RGBA', iso.size, (0, 0, 0, 0))
g = ImageDraw.Draw(ov)
for b in d['blocks']:
    p = [(q['x'], q['y']) for q in b['pts']]
    g.line(p + [p[0]], fill=(255, 255, 255, 210), width=3)
for b in d['blocks']:
    p = b['pts']
    cx, cy = sum(q['x'] for q in p) / 4, sum(q['y'] for q in p) / 4
    r = 21
    g.ellipse((cx - r, cy - r, cx + r, cy + r), fill=YEL + (255,), outline=INK + (255,), width=3)
    g.text((cx, cy), str(b['n']), font=F(24), fill=INK + (255,), anchor='mm')
iso = Image.alpha_composite(iso, ov).convert('RGB')

W = iso.width
S = 88  # 平面圖一格
x0, y0 = 60, iso.height + 230
PH = 8 * S
page = Image.new('RGB', (W, y0 + PH + 170), CREAM)
page.paste(iso, (0, 90))
g = ImageDraw.Draw(page)
g.rectangle((0, 0, W, 90), fill=INK)
g.text((40, 45), '位置編號圖：說「幾號放什麼」就可以', font=F(40), fill=CREAM, anchor='lm')
g.text((40, iso.height + 145), '從正上方看（左邊是大門，右邊是大窗）', font=F(34), fill=INK, anchor='lm')

# 平面：橫向是長邊。y 大的那頭在左，x 小（鏡子牆）在上
H = 18
px = lambda y: x0 + (H + 0.5 - y) * S      # 格線座標 → 畫面 x
py = lambda x: y0 + (x - 0.5) * S
rect = lambda xa, ya, xb, yb, **k: g.rectangle((px(yb), py(xa), px(ya), py(xb)), **k)
rect(0.5, 0.5, 4.5, 14.5, fill=(78, 86, 92))
rect(4.5, 0.5, 8.5, 14.5, fill=(95, 182, 72))
rect(0.5, 14.5, 8.5, 18.5, fill=(233, 230, 223))
rect(0.5, 14.5, 2.5, 18.5, fill=(217, 200, 169))
g.line((px(5.3), py(0.5) - 8, px(14.7), py(0.5) - 8), fill=(120, 170, 180), width=12)
g.line((px(0.5) + 8, py(2.5), px(0.5) + 8, py(8.3)), fill=(110, 180, 225), width=12)
g.text((px(10), py(0.5) - 36), '鏡子牆', font=F(26), fill=INK, anchor='mm')
g.multiline_text((px(0.5) + 20, py(5.4)), '大\n窗', font=F(28), fill=INK, anchor='lm')


def item(xa, ya, xb, yb, name, col, txt=(255, 255, 255), size=22):
    box = (px(yb) + 3, py(xa) + 3, px(ya) - 3, py(xb) - 3)
    g.rounded_rectangle(box, 10, fill=col, outline=INK, width=2)
    g.multiline_text(((box[0] + box[2]) / 2, (box[1] + box[3]) / 2), name, font=F(size), fill=txt, anchor='mm', align='center', spacing=2)


for b in d['blocks']:
    xa, yb = b['c'] * 2 + 0.5, d['front'] - 0.5 - b['r'] * 2
    rect(xa, yb - 2, xa + 2, yb, outline=(255, 255, 255), width=3)


c = lambda k: (E[k]['x'], E[k]['y'])
BL, DK, RD, WH = (47, 111, 214), (32, 40, 44), (200, 67, 45), (250, 250, 250)
for k in ('RACK_0', 'RACK_1'):
    x, y = c(k)
    item(x - .45, y - .75, x + .5, y + .75, '深蹲架', BL, size=26)
x, y = c('DUMBBELLS'); item(x - .45, y - .5, x + .4, y + 2.5, '啞鈴架', DK, size=26)
for k in ('BENCH_0', 'BENCH_1'):
    x, y = c(k); item(x - .5, y - .3, x + .5, y + .3, '臥\n推\n椅', DK, size=20)
x, y = c('COOLER'); item(x - .45, y - .45, x + .4, y + .45, '飲水機', WH, INK)
x, y = c('LOCKER'); item(x - .42, y - .25, x + 1.42, y + .25, '置\n物\n櫃', WH, INK, 22)
for k, n, col, t in (('PULLEY', '滑輪架', DK, WH), ('RINGS', '吊環\n懸吊帶', YEL, INK), ('BAG', '沙包', DK, WH), ('BIKE', '腳踏車', DK, WH), ('BALLS', '瑜伽球', BL, WH), ('KETTLEBELLS', '壺鈴', DK, WH), ('ROLLERS', '滾筒', RD, WH), ('PLATES', '槓片車', DK, WH), ('HEXBAR', '六角槓', (150, 162, 166), INK), ('SLED', '推雪橇', RD, WH)):
    x, y = c(k); item(x - .43, y - .45, x + .43, y + .45, n, col, t, 21)
for i, m in enumerate(d['mats']['list'][:d['mats']['fixed']]):
    item(m['x'] - .31, m['y'] - .95, m['x'] + .31, m['y'] + .95, '瑜伽墊', ((106, 95, 181), (47, 138, 131), (217, 100, 138))[i], size=24)
x, y = c('BOXES')
for i, col in enumerate((DK, (240, 86, 61), BL, (47, 158, 91), (74, 86, 92))):
    y1 = y - 0.46 + i * .79
    item(x - .4, y1, x + .42, y1 + .78, '跳箱' if i == 2 else '', col, size=22)
item(1.7, 15.6, 2.3, 18.4, '櫃檯', (183, 123, 69), size=24)
for y in (16, 18):
    item(5.6, y - .25, 8.4, y + .25, '長\n椅', (224, 173, 114), INK, 22)
g.text((px(18), py(3)), '出口', font=F(24), fill=(176, 58, 38), anchor='mm')
g.text((px(18), py(5)), '入口', font=F(24), fill=(31, 122, 115), anchor='mm')

for b in d['blocks']:
    xa, yb = b['c'] * 2 + 0.5, d['front'] - 0.5 - b['r'] * 2
    cx, cy = px(yb) + 26, (py(xa + 2) - 26 if b['c'] == 0 else py(xa) + 26)
    g.ellipse((cx - 23, cy - 23, cx + 23, cy + 23), fill=YEL, outline=INK, width=3)
    g.text((cx, cy), str(b['n']), font=F(25), fill=INK, anchor='mm')
rect(0.5, 0.5, 8.5, 18.5, outline=INK, width=5)
g.text((x0, y0 + PH + 50), '一塊是 2 × 2 格。1 到 14 號是黑地墊，15 到 28 號是草皮；號碼越大的那一端越靠窗。', font=F(27), fill=INK, anchor='lm')
g.text((x0, y0 + PH + 98), '每一塊都可以改放別的器材。', font=F(27), fill=INK, anchor='lm')
page.save(OUT + '位置編號圖.png')
print(page.size)
