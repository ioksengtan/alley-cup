"""把逐格截圖拼起來：python3 tools/gear_sheet.py 輸出檔 動作,動作,…（不給就全部）"""
import sys
from PIL import Image
O = 'tests/render/out/gear/'
ids = sys.argv[2].split(',')
W, H, N = 250, 225, 8
im = Image.new('RGB', (W * N, H * len(ids)))
for j, k in enumerate(ids):
    for i in range(N):
        s = Image.open(f'{O}{k}-{i}.png').convert('RGB')
        cx, cy = s.width // 2, s.height // 2
        w, h = 880, 792
        im.paste(s.crop((cx - w // 2, cy - h // 2, cx + w // 2, cy + h // 2)).resize((W, H), Image.LANCZOS), (i * W, j * H))
im.save(sys.argv[1])
