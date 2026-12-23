# Makes every icon of the apps from the logo. Usage: python apps/icons.py <output folder>   Needs Pillow.
import os, sys
from PIL import Image
here = os.path.dirname(os.path.abspath(__file__)); out = sys.argv[1]
logo = Image.open(os.path.join(here, '../backend/assets/logo.png')).convert('RGBA'); logo = logo.crop(logo.getbbox())
def icon(size, share, back=(255, 255, 255, 255)):
    im = Image.new('RGBA', (size, size), back); k = size * share / max(logo.size)
    l = logo.resize((round(logo.width * k), round(logo.height * k)), Image.LANCZOS)
    im.alpha_composite(l, ((size - l.width) // 2, (size - l.height) // 2)); return im
def save(im, *path):
    p = os.path.join(out, *path); os.makedirs(os.path.dirname(p), exist_ok=True); im.save(p, optimize=True)
os.makedirs(out, exist_ok=True)
icon(256, .96, (0, 0, 0, 0)).save(os.path.join(out, 'GatePass.ico'), sizes=[(s, s) for s in (16, 24, 32, 48, 64, 256)])
for name, px in (('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)):
    save(icon(px, .8), 'res', f'mipmap-{name}', 'icon.png')
    save(icon(px * 9 // 4, .5, (0, 0, 0, 0)), 'res', f'mipmap-{name}', 'icon_front.png')
assets = os.path.join(here, '../frontend/src/assets')
icon(192, .86).save(os.path.join(assets, 'icon-192.png'), optimize=True)
icon(512, .86).save(os.path.join(assets, 'icon-512.png'), optimize=True)
icon(512, .6).save(os.path.join(assets, 'icon-maskable.png'), optimize=True)
