# Lane M report: two new emails in lane J's design, tests fixed

## Files changed
- `emails/member-approved.html`, `emails/founders-welcome.html`: rebuilt from `emails/training-waitlist.html` (J's masthead with the original shield, gold rule, eyebrow, H1, lead, bullets, one navy button, sign-off, quiet footer with 911 line and `{{mailing_address}}`). Subjects, merge tags and copy kept. Member approved button goes to `{{schedule_url}}`. Founders welcome is signed by `{{signer_name}}`, `{{signer_title}}` (David Sinai, Founder).
- `api/_lib/templates.js`: regenerated with `node tools/build-templates.mjs` (28 templates).
- `tests/j/emails.test.mjs`: 28 templates; frozen subject and tags added for both.
- `tests/h/training-emails.test.mjs`: brand test now checks J's rules (original shield, no old header image or footer logo, no navy footer, 911 line).
- `docs/lanes/email-shots/member-approved.png`, `founders-welcome.png` (600 px, 2x, via `tests/j/shots.mjs`).
- `tests/b/email.test.mjs`: unchanged, it already passes.

## Tested
`node --test tests/j/emails.test.mjs` 10/10, `node --test tests/h/training-emails.test.mjs` 8/8, `node tests/b/email.test.mjs` 742 passed 0 failed, `node --check api/_lib/templates.js`. Viewed the founders-welcome screenshot.

## Not verified
Real email clients (Outlook, Apple Mail dark mode); no mail was sent. Only the founders screenshot was visually reviewed; member-approved uses the same components.

## Open questions / choices
- The footer note of each email now reads "This is a one-time message about the account you created on our website" (member approved) and "...about your Founders gift" (founders). The waitlist wording about a class did not fit; change if you prefer.
- Founders bullet "Your name on the Founders Wall plaque" kept from lane K's copy.
