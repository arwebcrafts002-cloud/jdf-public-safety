# JDF Public Safety brand notes (DRAFT for approval)

Status: drafts for Brandon and David to approve. Nothing is wired into the live pages yet (see `docs/lanes/D-header.md`). Open `brand-preview.html` to see every mark.

## Why a new mark
The current logo (`images/logo/src/current-site-logo.png`) is glossy, has fine lettering that is unreadable below about 150 px, and sat in a square box on the site, which squashed it. The new set keeps the same composition (shield, spread wings with an eagle at the center, one gold band) but flat and simple, hand-written as SVG.

## Colors
| Use | Hex |
|---|---|
| Shield blue | `#12307a` |
| Page navy / text on light | `#0b1329` |
| Gold (mark, large text) | `#e59a0e` |
| Gold (small text, as in style.css) | `#d97706` |
| White | `#ffffff` |

## Type
Names are live text: Outfit 900 for "JDF Public Safety", Inter 700 for the tagline "Prepared. Vigilant. United." (both already loaded by `css/style.css`). Do not convert the name to an image on the site.

## Files in `images/logo/`
| File | Use |
|---|---|
| `jdf-icon.svg` | Primary full-color icon. Transparent. |
| `jdf-icon-onecolor.svg` | One color (`#12307a`, with white knockout). For single-ink print, stamps, fax. Change the fill to any single color; the white parts should be the paper. |
| `jdf-icon-white-on-navy.svg` | White mark on a solid navy square, gold band. For navy backgrounds. |
| `jdf-lockup.svg`, `jdf-lockup-light.svg` | Horizontal icon plus name, for light and dark backgrounds. The text is live `<text>`. When the SVG is used as an `<img>`, browsers cannot load web fonts, so it falls back to a system sans. On the site use the HTML lockup in `css/brand.css` instead. |
| `jdf-icon-440.png`, `jdf-icon-onecolor-440.png` | Transparent PNG renders at 440 px tall (about 2x a 220 px display). |
| `jdf-shield-full-466.png` | The ORIGINAL detailed shield (skyline, palms, ribbon) as a clean transparent cutout, for print and large uses. |
| `jdf-email-header.png` | 1200x240, shown at 600x120 in email. |
| `../og-share.jpg` | 1200x630 social card: shield, name, "Zone 1: Pico-Robertson and Beverlywood". No people. |
| `../../favicon.ico` (16, 32, 48), `favicon.svg`, `apple-touch-icon.png` (180) | Browser icons. |

## Resolution limits
The detailed shield source is 466 px wide. It is NOT upscaled: `jdf-shield-full-466.png` is the source resolution (a stray credit word at the bottom-left corner of the source file was removed). For a poster or banner, the SVG icon scales to any size; a true high-resolution original of the detailed art would have to come from whoever made it.

## Clear space and minimum size
Keep clear space around the mark equal to twice the gold band thickness (about 15 percent of the icon height). Minimum: icon 16 px tall (favicon), lockup 28 px tall. Never stretch, recolor the shield outside the palette, or add shadows or gloss.
