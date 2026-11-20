"""Builds images/og-share.jpg (1200x630), the preview shown when a link is shared (WhatsApp, iMessage, social).
Uses the main shield (images/logo/jdf-shield-master.png) and the site's fonts (tools/fonts, SIL Open Font Licence).
Run: py tools/build-og.py
"""
from PIL import Image, ImageDraw, ImageFont

W, H = 1200, 630
NAVY_TOP, NAVY_BOT = (11, 19, 41), (16, 34, 84)
GOLD = (229, 154, 14)
WHITE = (255, 255, 255)
SOFT = (200, 210, 230)


def font(path, size, weight):
    f = ImageFont.truetype(path, size)
    try:
        f.set_variation_by_axes([weight] if 'Outfit' in path else [14, weight])
    except Exception:
        pass
    return f


img = Image.new('RGB', (W, H), NAVY_TOP)
d = ImageDraw.Draw(img)
for y in range(H):                                    # quiet vertical gradient
    t = y / (H - 1)
    d.line([(0, y), (W, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(NAVY_TOP, NAVY_BOT)))
d.rectangle([0, H - 10, W, H], fill=GOLD)

shield = Image.open('images/logo/jdf-shield-master.png').convert('RGBA')
sh = 520
shield = shield.resize((round(shield.width * sh / shield.height), sh), Image.LANCZOS)
img.paste(shield, (70, (H - 10 - sh) // 2), shield)

x = 70 + shield.width + 56
f_tag = font('tools/fonts/Outfit.ttf', 26, 700)
f_big = font('tools/fonts/Outfit.ttf', 84, 800)
f_sub = font('tools/fonts/Inter.ttf', 32, 500)
d.text((x, 150), 'PREPARED.  VIGILANT.  UNITED.', font=f_tag, fill=GOLD)
d.text((x, 196), 'JDF Public', font=f_big, fill=WHITE)
d.text((x, 286), 'Safety', font=f_big, fill=WHITE)
d.text((x, 404), 'Community public safety', font=f_sub, fill=SOFT)
d.text((x, 446), 'in Los Angeles', font=f_sub, fill=SOFT)
img.save('images/og-share.jpg', quality=88, optimize=True, progressive=True)
print('og-share', img.size)
