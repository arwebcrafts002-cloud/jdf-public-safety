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

The darker band under "COMMUNITY PROTECTION" originally read "GREATER LOS ANGELES"
with a thin line either side (decision D4, 20 Nov 2026: that line is dropped). A scripted
step fills the text zone from the band's own colours: for every column it blends the clean
rows just above and just below the text (smoothed along x), so the band's gradient, border
and bevel are untouched and nothing is drawn by hand. See clear_band_text().

Run from the repo root:  py tools/build-shield.py
Writes images/logo/jdf-shield-master.png (full size) and the web sizes
images/jdf-shield-{800,400,160}.png and .webp.
"""
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

SRC = 'images/logo/src/jdf-shield-v2-white-bg.png'   # v2 (Brandon, 20 Nov 2026): no lower band, no 'Greater Los Angeles'
OLD_SRC = 'images/logo/src/jdf-shield-master-white-bg.png'
TOL = 12        # how far from pure white still counts as backdrop
PAD = 0.04      # transparent padding, share of the longer side

# Text zone of the "GREATER LOS ANGELES" band, in source pixels (letters x 277-804, side lines x 202-875,
# rows 1164-1209 with their shadow). The band's slanted silver bevel is NOT touched: the fill stops
# BEVEL_GAP pixels short of it on every row.
BAND_Y = (1162, 1215)     # first and last row filled (inclusive)
REF = 6                   # clean reference rows used above the text
REF_BOT = 3               # and below it (rows 1216-1218; the band's black border starts at 1219)
REF_X = (216, 856)        # columns whose reference rows are free of the bevel; outside it the nearest is reused
BEVEL_GAP = 6


def _left_edge(y):        # inner edge of the left bevel at row y (measured: 143 at row 1155, 198 at 1211; the slope is 1 beyond)
    return 143 + (y - 1155) * (198 - 143) / (1211 - 1155)


def _right_edge(y):       # inner edge of the right bevel (913 at row 1175, 877 at 1211)
    return 913 - (y - 1175) * (913 - 877) / (1211 - 1175)


def clear_band_text(a):
    assert a.shape[:2] == (1458, 1079), 'source changed: re-measure the band constants'
    y0, y1 = BAND_Y
    f = a.astype(float)
    W = a.shape[1]
    cols = np.clip(np.arange(W), REF_X[0], REF_X[1])          # clamp reference columns away from the bevel
    top = f[y0 - REF:y0].mean(axis=0)[cols]                     # (W, 3) clean rows above the text
    bot = f[y1 + 1:y1 + 1 + REF_BOT].mean(axis=0)[cols]             # clean rows below the text
    top = ndi.gaussian_filter1d(top, 4, axis=0, mode='nearest')
    bot = ndi.gaussian_filter1d(bot, 4, axis=0, mode='nearest')
    out = a.copy()
    n = y1 - y0 + 1
    for i, y in enumerate(range(y0, y1 + 1)):
        t = (i + 1) / (n + 1)
        row = top * (1 - t) + bot * t
        xl = int(np.ceil(_left_edge(y))) + BEVEL_GAP
        xr = int(np.floor(_right_edge(y))) - BEVEL_GAP
        out[y, xl:xr + 1] = np.clip(row[xl:xr + 1].round(), 0, 255).astype(np.uint8)
    return out


im = Image.open(SRC).convert('RGB')
a = np.asarray(im).astype(np.uint8)
if SRC == OLD_SRC: a = clear_band_text(a)   # only the old artwork had the band text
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

# email shield: the master fitted and centred on a transparent 168 x 227 canvas
fit = min(168 / master.width, 227 / master.height)
ew, eh = max(1, round(master.width * fit)), max(1, round(master.height * fit))
e = pm.resize((ew, eh), Image.LANCZOS).convert('RGBA')
canvas = Image.new('RGBA', (168, 227), (0, 0, 0, 0))
canvas.paste(e, ((168 - ew) // 2, (227 - eh) // 2))
canvas.save('images/email-shield.png', optimize=True)
print('email-shield', canvas.size)
