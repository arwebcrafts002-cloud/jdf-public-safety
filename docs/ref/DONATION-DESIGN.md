# Donations: how it works now, where it is going

## Today (staging and the live site)

1. Donor picks an amount (preset chai-multiple buttons or their own), once or monthly.
2. Donor gives name, email, phone, optional dedication, anonymous or named. If the gift reaches a giving level, a thank-you-items block appears (shipping address, shirt size, Founders Wall name).
3. The site posts those details to `/api/intake` (stored once the database exists), then **sends the donor to Square's hosted checkout page**, where they type the amount again and pay.

Weak points: the donor leaves the site, re-types the amount, monthly is only a pledge, and the site never learns whether the payment actually happened.

## Target (needs the Square keys; code is scaffolded, untested)

```
Donor's browser                    Our site (Vercel functions)             Square
---------------                    ---------------------------             ------
1 amount, once/monthly, FUND
2 details (+ items if a level)
   POST /api/intake  ----------->  store donation_intent, return its id
3 card form drawn by Square
  inside the page (iframe)  ------------------------------------------->   card data goes straight to Square
   one-time token <-----------------------------------------------------   never touches our server
   POST /api/square-pay  ------->  check amount, create order + payment -> charge
   thank-you page <--------------  result
                                   POST /api/square-webhook  <-----------   "payment completed"
                                   verify signature
                                   record the donation (idempotent)
                                   assign Founders seat number if it qualifies
                                   send the receipt email, once
                                   alert staff
```

The webhook is the source of truth. A receipt is only ever sent after Square says the money moved.

## "Different donations for different things": designated funds

The donor chooses what the gift is for. Proposed list, taken from what the deck says JDF runs (**David must approve the list**):

| Fund | Shown to the donor as |
|---|---|
| general (default) | Where it is needed most |
| patrol | Patrol hours on the street |
| k9 | K-9 explosive detection |
| vehicles | Vehicles and command |
| comms | Communications and technology |
| bike | Bicycle ambassadors |
| training | Community training |
| founders | Founders Club (set automatically when the gift is at the founder level) |

How it is recorded:
- **Our database:** a `fund` column on `donation_intents` and `donations`. This is the reliable place to report by fund.
- **Square:** the fund is the name of the order's line item ("Donation: K-9 explosive detection") and is repeated in the payment note, so it is visible on each payment in the Square Dashboard. Whether Square's own reports group by that name is to be checked in the sandbox.

A campaign link can preselect a fund: `donate.html?fund=k9&amount=360`.

Restricted gifts are a promise. If a donor picks K-9, JDF's books need to treat that money as designated for K-9. David and the accountant should confirm they want that obligation before more than "general" is offered.

## Monthly giving

- One Square subscription plan ("JDF Monthly Giving") with a **static-price** variation, and each donor's own amount applied with `price_override_money`. Square's forum guidance is that the override only works on static-price variations, which is why the plan is built that way. To be proven in the sandbox before it is offered.
- Needs a Square customer and a card on file per donor; both are created by `/api/square-pay`.
- Founders seats and merchandise levels apply to one-time gifts only for now (open question for David).
- Cancelling: first version is "reply to this email or call"; staff cancel in the Square Dashboard. Self-serve later.

## Receipts and merchandise

- Template: `emails/donation-receipt.html`. Merge tags are filled by the webhook.
- The tax sentence comes from `RECEIPT_TAX_STATEMENT`. Until David and the accountant supply it, the receipt says nothing about deductibility.
- When a donor receives merchandise, the deductible amount is normally the gift minus the fair market value of the items, and that has to be stated. The donate form's "No items, make my whole gift count" box (ticked by default) avoids this for most gifts.

## Still to build once keys exist

1. Fund chooser on step 1 of `donate.html`; `fund` in the intake payload, `api/intake.js`, and the database.
2. `/api/intake` returns the stored intent's id, so the payment can be matched to it exactly (today it would be matched by email and amount within two hours).
3. Step 3 swaps the hand-off for the card form (`js/square-pay.js` is ready; the change is described in the repo's `docs/SQUARE-SETUP.md`). Needs a `showPayError()` message area and a `thank-you.html` page.
4. Create the sandbox subscription plan through the API; store its variation id.
5. Webhook: confirm on Vercel that the function receives the raw request body (the signature is computed over it), confirm the event names, and replace the plain fallback receipt with the designed template.
6. Call `assign_founder_number()` from the webhook (hook is marked in the code).
7. Work through every `VERIFY:` comment in `api/square-pay.js`, `api/square-webhook.js`, `js/square-pay.js`.
8. Sandbox test script: one-time gift, declined card, duplicate submit (must not double charge), monthly gift, refund, founder-level gift, gift with items.

## Fees

Square charges a processing fee on every online payment. Check Square's current online rate before quoting it to David, and ask Square whether JDF qualifies for any nonprofit rate.
