# Open questions

Move an item to "Answered" with the date and who answered. Do not act on a guess.

## For Brandon

- ~~What is the real domain?~~ **Answered 11 Nov 2026: `lajdf.com`** for the site and all email. Still open: `www.lajdf.com` or the bare `lajdf.com` as the main address (the site is written with `www`).
- Staging and production share one Supabase project to start. OK, or two projects?
- Training address reveal: an approved member could register for every session, note each address, then cancel. Fix is to show the address only within N hours of class. **What is N?**
- "No items, make my whole gift count" is ticked by default on the donate form. Keep, or make merch the default?
- Help widget topics: general, donations and receipts, Founders Club, training, request coverage, volunteering, press, website problem. Change any?

## For David

**Legal and money**
- Confirm 501(c)(3) status, the legal entity name, and the **EIN**. The live site already claims tax-deductibility.
- The exact tax sentence for receipts, and how merchandise changes it (accountant).
- A mailing address for checks. The live site showed a placeholder "P.O. Box 12345"; we removed it.
- Is "Armed response by KD Security, PPO# 120677" in the footer correct and current?
- Which Square location receives donations? Is the existing hosted checkout link David's or Armand's?

**What may be public** (the deck is marked private briefing)
- The threat statistics on the home page (ADL 2025 national and California counts, LA County 2024 hate-crime figures, the 54% under-reporting figure).
- The Phase I sponsor amounts on the donate page ($110,000 three patrol SUVs, $65,000 Mobile Command Center, $45,000 communications, $43,500 surveillance and technology, $14,500 bicycle program).
- "About $90 funds one hour of patrol" (from the deck's FY2026 cost per deployed hour).

**Giving**
- Real giving levels and what each funds. Jared's example: a day of patrol at $618.
- The designated fund list in `DONATION-DESIGN.md`: approve, change, or keep only "general"?
- Founders Club: is 20 seats at $3,600 right? Can a monthly pledge qualify? Is David's own founding gift seat No. 1 or outside the 20? Do businesses get a logo or text only? Will leadership actually host a founders briefing?
- Merchandise: who orders and ships it, and is it paid from the gift or a separate budget? Can supporter merch carry the JDF shield?

**Operations and claims on the site**
- Is there a Security Advisory Board? The deck mentions only a community board. The advisory-board page still describes members with "decades of experience", cybersecurity and legal experts.
- Can institutions request event coverage? A button implies it.
- The old site described AI surveillance, licence-plate readers, encrypted radios and incident-command protocols. We removed them because the deck does not mention them. Are any real, and should any be public?
- Report a Concern says reports are confidential, can be anonymous, and that the line is staffed 24/7. All true?
- Who approves new member accounts for training, and which inboxes get form and registration alerts?
- Training: real dates, venues, seat counts, free or paid, who teaches.

**Brand and content**
- Which synagogues and schools agree to appear in images?
- Who films the three video testimonials (a rabbi, a school leader, a neighbor)?
- Photos of the real uniform, patch and patrol vehicles to use as image references.

## For Jared

- The older version of the site he wanted compared. The repo has a single commit, so it is not in git. Does he or Armand have a copy?
- Sign-off on the image shot list approach and the reference sets.

## For Armand

- How does he deploy (CLI from his machine)? Will he add Brandon to the Vercel project, or stay the one who adds variables and deploys?
- Is his Vercel on a plan that allows a firewall rate-limit rule on `/api/*`?
- Spelling of his name.

## Answered

- **Square or Clover for the website?** Square. Clover is skipped. (Brandon, 11 Nov 2026)
- **GoHighLevel?** Not now. Supabase + Resend. Revisit only for SMS or donor pipelines. (Brandon, 10 Nov 2026 discussion)
- **Wearable honorary badge?** Replaced by a numbered coin and lapel pin; Brandon was told and did not object. Still his call if he wants it back.
- **Keep the logo out of AI image generation?** No. The logo goes in as a reference image. There is no vector file; do not ask David for one. (Brandon, 10 Nov 2026)
