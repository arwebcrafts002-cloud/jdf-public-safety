# Lane I: header change for 911 on phones (QA M2). DRAFT, NOT APPLIED

For the orchestrator to apply to every page that has the shared header (use the same tool as lane D's change).
The sticky bar change (Call 911 | Hotline | Donate) is already done in `js/motion.js` and needs no page edit.
The style for the new button, `.mobile-nav-cta .mobile-911`, is already in `css/motion.css` (lane I), which every page loads.

Why: at 1080 px and below the header "Call 911" button is hidden (`css/style.css`, `.nav-right .emergency-call-btn { display: none }`),
and the mobile menu offers the hotline but not 911. 911 must come first.

## Before (inside `<nav class="mobile-nav">`, the last block of the menu)

```html
      <div class="mobile-nav-cta">
        <a href="donate.html" class="btn gold" style="display:block;margin-bottom:10px;text-align:center;font-weight:900;letter-spacing:.06em;">Donate Now</a>
        <a href="tel:2132600061" class="btn outline" style="display:block;text-align:center;color:#D68C04;border-color:#D68C04;">(213) 260-0061</a>
      </div>
```

## After

```html
      <div class="mobile-nav-cta">
        <a href="tel:911" class="mobile-911" aria-label="Emergency: call 911">Emergency: Call 911</a>
        <a href="donate.html" class="btn gold" style="display:block;margin-bottom:10px;text-align:center;font-weight:900;letter-spacing:.06em;">Donate Now</a>
        <a href="tel:2132600061" class="btn outline" style="display:block;text-align:center;color:#D68C04;border-color:#D68C04;">(213) 260-0061</a>
      </div>
```

The only difference is the one new first line inside `.mobile-nav-cta`. The red 911 button sits above Donate and the hotline.

## Check after applying

- At 390 px wide, open the menu: the red "Emergency: Call 911" button is the first thing in the bottom block.
- `tests/d/pages.test.mjs` still passes.
