#!/usr/bin/env python3
"""Lane P: write the shared public header, footer and head links once, apply to every public page.
Public pages = every *.html in the repo root except admin*.html, account.html, trainings.html.
Idempotent. Run from the repo root:  python3 tools/apply-shell.py [--check]
"""
import glob, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP = ('account.html', 'trainings.html', 'give.html', 'flyer.html', 'ambassador-join.html', 'sample.html')
MOTION_V = 2

def chev():
    return '<svg class="dropdown-chevron" width="10" height="6" viewBox="0 0 10 6" fill="none" aria-hidden="true"><path d="M1 1L5 5L9 1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'

MENU = [
    ('link', 'Home', 'index.html'),
    ('drop', 'About', [
        ('About', 'about.html', 'Who we are and who we serve'),
        ('Advisory Board', 'advisory-board.html', 'Professional guidance and oversight'),
        ('Technology', 'technology.html', 'Dispatch, intel and early warning'),
        ('Photos and Press', 'gallery.html', 'Pictures from the field and news coverage'),
    ]),
    ('drop', 'Programs', [
        ('Programs', 'programs.html', 'Everything JDF runs for the community'),
        ('Classes &amp; Training', 'training.html', 'Preparedness and self-defense classes'),
        ('Self-Defense &amp; Combat Training', 'self-defense.html', 'New program with IDF veterans. Register now'),
        ('Community &amp; Partners', 'community-network.html', 'Synagogues, schools and partners'),
    ]),
    ('drop', 'Get Involved', [
        ('Donate', 'donate.html', 'Fund patrols, training and equipment'),
        ('Founders Club', 'founders.html', 'Eighteen founding seats'),
        ('Create an account', 'join.html', 'Register for classes as a member'),
        ('Member sign in', 'account.html', 'Already have an account?'),
        ('Newsletter', './index.html#newsletter', 'Updates by email, confirm first'),
        ('Merch', 'merch.html', 'Supporter shirts, hats and more'),
        ('Volunteer', 'contact.html', 'Write to us about helping out'),
    ]),
    ('drop', 'Contact', [
        ('Contact', 'contact.html', 'Write or call JDF'),
        ('Report a Concern', 'report-concern.html', 'Tell us what you saw. Emergency: 911 first'),
    ]),
]

def href(p, h):
    """'./x' keeps the leading ./ on relative pages (so js/main.js does not mark the hash link as the current page); absolute on 404."""
    return p + h[2:] if h.startswith('./') and p else (h if h.startswith('./') else p + h)

def header(p):
    out = []
    out.append(f'''<a class="skip-link" href="#main">Skip to content</a>
  <header class="site-header">
    <div class="container">
      <div class="navbar">
        <a href="{p}index.html" class="brand" aria-label="JDF Public Safety, home">
          <img src="{p}images/icon-shield.png" alt="JDF Public Safety" class="brand-logo" width="76" height="76" fetchpriority="high" decoding="async">
        </a>

        <nav class="main-nav" aria-label="Main navigation">''')
    for i, m in enumerate(MENU):
        if m[0] == 'link':
            out.append(f'          <a href="{p}{m[2]}" class="nav-item">{m[1]}</a>')
        else:
            out.append(f'''          <div class="nav-dropdown">
            <button class="dropdown-toggle" type="button" aria-expanded="false" aria-haspopup="true" aria-controls="menu-{i}">
              <span>{m[1]}</span>
              {chev()}
            </button>
            <div class="dropdown-menu" id="menu-{i}">''')
            for t, h, d in m[2]:
                out.append(f'''              <a href="{href(p, h)}" class="dropdown-link"><span class="dropdown-title">{t}</span><span class="dropdown-desc">{d}</span></a>''')
            out.append('            </div>\n          </div>')
    out.append(f'''        </nav>

        <div class="nav-right">
          <a href="{p}account.html" class="nav-signin">Sign in</a>
          <a href="{p}give.html" class="top-cta">Donate</a>
        </div>

        <button class="hamburger" type="button" aria-label="Toggle menu" aria-expanded="false" aria-controls="mobile-nav">
          <span></span><span></span><span></span>
        </button>
      </div>
    </div>

    <nav class="mobile-nav" id="mobile-nav" aria-label="Mobile navigation">
      <a href="tel:911" class="mobile-911">Emergency: Call 911</a>
      <div class="mobile-nav-group">
        <a href="{p}index.html">Home</a>
      </div>''')
    for m in MENU:
        if m[0] == 'drop':
            out.append(f'      <div class="mobile-nav-category">{m[1]}</div>\n      <div class="mobile-nav-group">')
            for t, h, d in m[2]:
                out.append(f'        <a href="{href(p, h)}">{t}</a>')
            out.append('      </div>')
    out.append(f'''      <div class="mobile-nav-cta">
        <a href="{p}account.html" class="nav-signin">Sign in or create an account</a>
        <a href="{p}give.html" class="top-cta">Donate</a>
      </div>
    </nav>
  </header>
''')
    return '\n'.join(out)

def footer(p):
    return f'''<footer class="site-footer">
    <div class="container">
      <div class="footer-top">
        <div class="footer-brand">
          <a href="{p}index.html" aria-label="JDF Public Safety, home"><img src="{p}images/icon-shield.png" alt="JDF Public Safety" class="footer-logo" width="72" height="72" loading="lazy" decoding="async"></a>
          <div class="footer-brand-text">
            <strong>JDF Public Safety</strong>
            <p>A community public safety nonprofit serving Los Angeles.</p>
            <p><a href="tel:2132600061">(213) 260-0061</a> &middot; <a href="mailto:info@lajdf.com">info@lajdf.com</a></p>
          </div>
        </div>
        <nav class="footer-cols" aria-label="Footer">
          <div class="footer-col">
            <h4>About</h4>
            <a href="{p}about.html">About</a>
            <a href="{p}advisory-board.html">Advisory Board</a>
            <a href="{p}technology.html">Technology</a>
            <a href="{p}gallery.html">Photos and Press</a>
          </div>
          <div class="footer-col">
            <h4>Programs</h4>
            <a href="{p}programs.html">Programs</a>
            <a href="{p}training.html">Classes &amp; Training</a>
            <a href="{p}community-network.html">Community &amp; Partners</a>
          </div>
          <div class="footer-col">
            <h4>Get involved</h4>
            <a href="{p}donate.html">Donate</a>
            <a href="{p}founders.html">Founders Club</a>
            <a href="{p}join.html">Create an account</a>
            <a href="{p}index.html#newsletter">Newsletter</a>
            <a href="{p}merch.html">Merch</a>
            <a href="{p}account.html">Member sign in</a>
          </div>
          <div class="footer-col">
            <h4>Contact</h4>
            <a href="{p}contact.html">Contact</a>
            <a href="{p}report-concern.html">Report a Concern</a>
          </div>
        </nav>
      </div>
      <div class="smallprint">
        <span>In an emergency, call <a href="tel:911">911</a> first.</span>
        <span>Armed response by KD Security, PPO# 120677</span>
        <span>&copy; 2026 JDF Public Safety &nbsp;&middot;&nbsp; <a href="{p}privacy.html">Privacy</a> &nbsp;&middot;&nbsp; <a href="{p}terms.html">Terms</a> &nbsp;&middot;&nbsp; <a class="staff-link" href="{p}admin.html" rel="nofollow">Staff sign in</a></span>
      </div>
    </div>
  </footer>'''

FONTS = ('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800;900&family=Outfit:wght@500;600;700;800;900&display=swap')

def perf_head(h, p):
    """Lane U: fonts as a <link> (not a render-blocking CSS @import), preconnect, and a hero image preload sized for the screen."""
    out = [f'  <link rel="preconnect" href="https://fonts.googleapis.com">',
           f'  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
           f'  <link rel="stylesheet" href="{FONTS}">']
    m = re.search(r'class="hero"[^>]*background-image:url\(\'([^\'?]+)(\?[^\']*)?\'\)', h)
    if m:
        src, q = m.group(1), m.group(2) or ''
        small = src.replace('images/', 'images/sm/')
        out.append(f'  <link rel="preload" as="image" href="{p}{small}" media="(max-width: 600px)" fetchpriority="high">')
        out.append(f'  <link rel="preload" as="image" href="{p}{src}{q}" media="(min-width: 601px)" fetchpriority="high">')
    return '  <!-- u:perf -->\n' + '\n'.join(out) + '\n  <!-- /u:perf -->\n'

def public_pages():
    for f in sorted(glob.glob(os.path.join(ROOT, '*.html'))):
        b = os.path.basename(f)
        if b.startswith('admin') or b in SKIP:
            continue
        yield f

def apply(f):
    b = os.path.basename(f)
    p = '/' if b == '404.html' else ''
    h = open(f, encoding='utf-8').read()
    # head: shell stylesheet last among head stylesheets, after the other css links
    h = re.sub(r'[ \t]*<link rel="stylesheet" href="/?css/site-shell\.css[^"]*">\n', '', h)
    head_end = h.index('</head>')
    head = h[:head_end]
    last = list(re.finditer(r'[ \t]*<link rel="stylesheet" href="[^"]+">\n', head))[-1]
    h = h[:last.end()] + f'  <link rel="stylesheet" href="{p}css/site-shell.css?v=6">\n' + h[last.end():]
    # cache-busters for the shared motion layer (bump MOTION_V when css/motion.css or js/motion.js changes)
    h = re.sub(r'(href="/?css/motion\.css)(\?v=\d+)?"', lambda m: '%s?v=%d"' % (m.group(1), MOTION_V), h)
    h = re.sub(r'(src="/?js/motion\.js)(\?v=\d+)?"', lambda m: '%s?v=%d"' % (m.group(1), MOTION_V), h)
    # perf head block (fonts, preconnect, hero preload), placed before the first stylesheet
    h = re.sub(r'[ \t]*<!-- u:perf -->.*?<!-- /u:perf -->\n', '', h, flags=re.S)
    first = re.search(r'[ \t]*<link rel="stylesheet" href="[^"]+">\n', h)
    h = h[:first.start()] + perf_head(h, p) + h[first.start():]
    # header
    s = h.index('<a class="skip-link"')
    e = h.index('</header>') + len('</header>')
    h = h[:s] + header(p).rstrip() + h[e:]
    # footer
    s = h.index('<footer class="site-footer">')
    e = h.index('</footer>') + len('</footer>')
    h = h[:s] + footer(p) + h[e:]
    # ticker (moving bar) removed from page bodies
    h = re.sub(r'[ \t]*<!-- =+ TICKER =+ -->\n', '', h)
    h = re.sub(r'[ \t]*<div class="x-ticker"[^>]*>\s*<div class="x-ticker-track">.*?</div>\s*</div>\n\n?', '', h, flags=re.S)
    return h

if __name__ == '__main__':
    check = '--check' in sys.argv
    bad = 0
    for f in public_pages():
        new = apply(f)
        old = open(f, encoding='utf-8').read()
        if new != old:
            if check:
                bad += 1; print('would change', os.path.basename(f))
            else:
                open(f, 'w', encoding='utf-8', newline='\n').write(new); print('updated', os.path.basename(f))
    sys.exit(1 if bad else 0)
