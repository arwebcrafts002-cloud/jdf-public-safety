# Lane D: header and footer change (DRAFT, apply only after Brandon and David approve the logo)

For the orchestrator to apply with `tools/hygiene.py` to every page. Nothing here has been applied.
Assets are in `images/logo/`, styles in `css/brand.css` (a new stylesheet, one more `<link>` per page).

## 1. Add one stylesheet link (in `<head>`, after `css/motion.css`)

```html
<link rel="stylesheet" href="css/brand.css">
```

## 2. Header brand, before

```html
        <a href="index.html" class="brand" aria-label="JDF Public Safety Home">
        <img src="images/jdf-official-badge.png?v=140" alt="JDF Public Safety" class="brand-logo" width="74" height="74">
        <div class="brand-text">
          <strong>JDF Public Safety</strong>
          <span>Prepared. Vigilant. United.</span>
        </div>
      </a>
```

## 2. Header brand, after

The icon is an SVG with a fixed 200:220 aspect ratio, so it can never be squashed. The name stays live text in the site font (the same `.brand-text` rules as today).

```html
        <a href="index.html" class="brand brand-lockup" aria-label="JDF Public Safety Home">
        <img src="images/logo/jdf-icon.svg" alt="" class="brand-mark" width="56" height="62">
        <div class="brand-text">
          <strong>JDF Public Safety</strong>
          <span>Prepared. Vigilant. United.</span>
        </div>
      </a>
```

`alt=""` is deliberate: the link already has `aria-label` and the text beside it names the organization.

## 3. Footer brand, before

```html
        <img src="images/jdf-official-badge.png?v=140" alt="JDF Public Safety" class="footer-logo" width="84" height="84">
```

## 3. Footer brand, after

```html
        <img src="images/logo/jdf-icon.svg" alt="JDF Public Safety" class="footer-mark" width="65" height="72">
```

## 4. Head icons, before

```html
  <link rel="icon" type="image/png" href="images/jdf-official-badge.png">
```

## 4. Head icons, after

```html
  <link rel="icon" href="favicon.ico" sizes="48x48">
  <link rel="icon" href="favicon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="apple-touch-icon.png">
```

`og:image` and `twitter:image` already point at `/images/og-share.jpg`, which now exists (1200x630).

## 5. Old CSS that stays harmless

`.brand-logo` and `.footer-logo` rules in `css/style.css` simply stop matching. Do not edit them. `css/motion.css` has the matching `.brand-mark` scroll rule already.

## 6. Dark header note

The header background is navy (`#0b1329`). The full-color icon has a royal-blue shield (`#12307a`) with a white rim, so it reads on navy. If David prefers the outlined variant, use `images/logo/jdf-icon-white-on-navy.svg` (same dimensions).

## 7. Email

`images/logo/jdf-email-header.png` is 1200x240 for a 600 px wide header (`<img width="600" height="120">`). Lane B owns the email templates; it is not wired in.
