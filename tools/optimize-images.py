#!/usr/bin/env python3
"""Shrink the site's images (QA L10). Needs Pillow:  python3 -m pip install Pillow

  python3 tools/optimize-images.py            re-encode now
  python3 tools/optimize-images.py --dry-run  show what would change, write nothing

What it does
  * images/*.jpg  -> at most 1600 px wide (never enlarged), quality 75, progressive, metadata dropped.
                     A file is replaced only if the result is smaller, so running it twice changes nothing.
  * the shield logo (several byte-identical PNG copies in images/) -> 168 px wide PNG, which is 2x the largest
    size the site shows it at (84 px). Every copy that is still referenced keeps its file name; the same smaller
    bytes are written to each one. Nothing is deleted. Files are named in LOGO_COPIES below.
Run from the repository root. Originals stay in git history.
"""
import hashlib
import os
import sys

try:
    from PIL import Image, ImageOps
except ImportError:
    sys.exit('Pillow is not installed. Run: python3 -m pip install Pillow')

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'images')
MAX_W = 1600
QUALITY = 75
LOGO_W = 168
LOGO_COPIES = ['jdf-official-badge.png', 'logo.png', 'jdf-badge.png', 'jdf-badge-new.png',
               'jdf-logo-badge.png', 'jdf-shield-logo.png', 'jdf-shield-official.png']
dry = '--dry-run' in sys.argv


def kb(n):
    return '%d KB' % round(n / 1024)


def jpegs():
    saved = before = after = 0
    for name in sorted(os.listdir(ROOT)):
        if not name.lower().endswith(('.jpg', '.jpeg')):
            continue
        path = os.path.join(ROOT, name)
        old = os.path.getsize(path)
        with Image.open(path) as im:
            im = ImageOps.exif_transpose(im).convert('RGB')
            if im.width > MAX_W:
                im = im.resize((MAX_W, round(im.height * MAX_W / im.width)), Image.LANCZOS)
            tmp = path + '.tmp'
            im.save(tmp, 'JPEG', quality=QUALITY, optimize=True, progressive=True)
        new = os.path.getsize(tmp)
        before += old
        if new < old * 0.95:   # a re-run over files already done changes nothing
            after += new
            print('%-42s %8s -> %8s' % (name, kb(old), kb(new)))
            if dry:
                os.remove(tmp)
            else:
                os.replace(tmp, path)
        else:
            after += old
            os.remove(tmp)
            print('%-42s %8s (already small, kept)' % (name, kb(old)))
    print('JPEG total: %s -> %s' % (kb(before), kb(after)))


def logo():
    present = [n for n in LOGO_COPIES if os.path.exists(os.path.join(ROOT, n))]
    if not present:
        return
    src = os.path.join(ROOT, present[0])
    with Image.open(src) as im:
        if im.width <= LOGO_W:
            print('logo: already %d px wide, nothing to do' % im.width)
            return
        im = im.convert('RGBA')
        im = im.resize((LOGO_W, round(im.height * LOGO_W / im.width)), Image.LANCZOS)
        tmp = os.path.join(ROOT, '.logo.tmp.png')
        # 256 colours with alpha keeps a flat-colour logo visually identical at this size and cuts it to about 13 KB.
        im = im.quantize(256, method=Image.FASTOCTREE, dither=Image.NONE)
        im.save(tmp, 'PNG', optimize=True)
    data = open(tmp, 'rb').read()
    os.remove(tmp)
    print('logo: %s -> %s (%d px wide), written to %d file(s)' % (kb(os.path.getsize(src)), kb(len(data)), LOGO_W, len(present)))
    if dry:
        return
    for n in present:
        with open(os.path.join(ROOT, n), 'wb') as f:
            f.write(data)


if __name__ == '__main__':
    jpegs()
    logo()
