#!/usr/bin/env python3
"""Cut the JDF shield out of the master Brandon supplied on 19 Nov 2026.

Source: images/logo/src/jdf-shield-master-white-bg.png (1079x1458, complete
shield on white with a faint halo). Nothing is redrawn: the pixels are the
source, with a new alpha matte.

The mask is built from the OUTSIDE in: near-white pixels connected to the image
border are background, everything else (holes filled) is shield, so a white
highlight inside the outline can never turn transparent. Edge pixels take their
colour from the nearest interior pixel, so there is no white fringe on dark
backgrounds and no dark fringe on light ones.

Run from the repo root:  py tools/build-shield.py
Writes images/logo/jdf-shield-master.png (full size) and the web sizes
images/jdf-shield-{800,400,160}.png and .webp.
"""
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

SRC = 'images/logo/src/jdf-shield-master-white-bg.png'
TOL = 12        # how far from pure white still counts as backdrop
PAD = 0.04      # transparent padding, share of the longer side

im = Image.open(SRC).convert('RGB')
a = np.asarray(im).astype(np.uint8)
whiteish = (255 - a.min(axis=2).astype(int)) <= TOL
lab, _ = ndi.label(whiteish)
edge = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
bg = np.isin(lab, list(edge))
fg = ndi.binary_fill_holes(~bg)
fg = ndi.binary_opening(fg, iterations=2)                        # shave halo whiskers and specks
lab, n = ndi.label(fg)
sizes = ndi.sum(fg, lab, range(1, n + 1))
fg = ndi.binary_fill_holes(lab == (1 + int(np.argmax(sizes))))   # drop stray specks

# matte: tuck in one pixel (the mixed anti-aliased ring), feather about 1px
solid = ndi.binary_erosion(fg, iterations=1)
alpha = np.clip(ndi.gaussian_filter(solid.astype(float), sigma=0.8), 0, 1)
# colours: anything outside the safe interior copies its nearest interior pixel
inner = ndi.binary_erosion(fg, iterations=2)
idx = ndi.distance_transform_edt(~inner, return_distances=False, return_indices=True)
rgb = a[idx[0], idx[1]]
rgba = np.dstack([rgb, (alpha * 255).round().astype(np.uint8)])

ys, xs = np.nonzero(rgba[..., 3] > 0)
cut = Image.fromarray(rgba, 'RGBA').crop((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1))
pad = round(max(cut.size) * PAD)
master = Image.new('RGBA', (cut.width + 2 * pad, cut.height + 2 * pad), (0, 0, 0, 0))
master.paste(cut, (pad, pad))
master.save('images/logo/jdf-shield-master.png', optimize=True)
print('master', master.size, 'aspect', round(master.width / master.height, 4))

pm = master.convert('RGBa')                      # resize premultiplied: no fringe
for h in (800, 400, 160):
    w = round(master.width * h / master.height)
    s = pm.resize((w, h), Image.LANCZOS).convert('RGBA')
    s.save('images/jdf-shield-%d.png' % h, optimize=True)
    s.save('images/jdf-shield-%d.webp' % h, quality=90, method=6)
    print(h, s.size)
