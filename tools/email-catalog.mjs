// The one list of every email the site has: what it is called, who gets it, what sends it, and the sample
// data its preview is rendered with. Used by tools/build-templates.mjs (which writes the staff "Templates"
// previews in admin-email-previews/) and by tests/email/. Add a file to emails/ and it must be listed here,
// or the build stops.
//
// Sample data is invented on purpose: "Sample Donor", example.org addresses, 555 phone numbers, and a class
// address placeholder. Never put a real person, a real figure or a real class location in this file.

import { createRequire } from 'node:module';
const MERCH = createRequire(import.meta.url)('../api/_lib/merch.js');   // the item rows of the merch confirmation (sample preview)

/* ------------------------------------------------------------------ the masthead (one definition) */
// The shield is the original JDF shield, made small for mail (images/email-shield.png, 168 x 227, shown at 62 x 84).
// To change the logo in every email: change LOGO here, run `node tools/build-templates.mjs`, commit.
export const LOGO = { url: 'https://www.lajdf.com/images/email-shield.png', width: 62, height: 84 };
const FONT = "'Helvetica Neue',Helvetica,Arial,sans-serif";
export const MAST =
  '<tr><td class="mast" bgcolor="#ffffff" style="background-color:#ffffff;padding:26px 48px 24px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>' +
  '<td valign="middle" style="padding-right:18px;"><img class="badge" src="' + LOGO.url + '" width="' + LOGO.width + '" height="' + LOGO.height + '" alt="JDF Public Safety shield" style="display:block;border:0;width:' + LOGO.width + 'px;height:auto;font-family:' + FONT + ';font-size:10px;color:#0b1329;"></td>' +
  '<td valign="middle" style="font-family:' + FONT + ';"><div class="ink" style="font-size:17px;line-height:22px;font-weight:bold;letter-spacing:2.5px;text-transform:uppercase;color:#0b1329;">Jewish Defense Federation</div>' +
  '<div class="gd" style="padding-top:5px;font-size:11px;line-height:16px;letter-spacing:2.5px;text-transform:uppercase;color:#a85a04;">Prepared. Vigilant. United.</div></td></tr></table></td></tr>';
export const MAST_RE = /<tr><td class="mast"[\s\S]*?<\/table><\/td><\/tr>/;
// The phone rule for the shield, kept in step with LOGO (50 px wide on a phone).
export const BADGE_MOBILE = ' .badge{width:50px !important;height:auto !important;}';
export const BADGE_MOBILE_RE = /^ \.badge\{[^}]*\}$/m;

/* ------------------------------------------------------------------ sample data */
const SITE = 'https://www.lajdf.com';
export const SAMPLE = {
  first_name: 'Sample', full_name: 'Sample Donor', display_name: 'Sample Donor', donor_email: 'sample.donor@example.org', donor_phone: '(310) 555-0100',
  donor_address: '123 Example Street, Los Angeles, CA 90035',
  amount: '$180.00', date: 'November 10, 2026', receipt_date: 'November 10, 2026', receipt_id: 'JDF-4F2A91C7', frequency: 'One-time gift',
  payment_method: 'Visa ending 4242', fund: 'Where it is needed most', dedication: '', fee_note: '', recognition: 'Listed as Sample Donor',
  next_charge_date: 'December 10, 2026', goods_statement: 'No goods or services were provided in exchange for this contribution.',
  goods_value: '', deductible_amount: '', tax_statement: '',
  signer_name: 'Leah Rosen', signer_title: 'Donor Relations Coordinator',
  mailing_address: 'Jewish Defense Federation, PO Box 24036, Los Angeles, CA 90024',
  account_cta: 'Create your account to view and manage your gifts',
  receipt_url: SITE + '/account', manage_url: SITE + '/account.html#giving', donate_url: SITE + '/donate', site_url: SITE,
  training_url: SITE + '/trainings', schedule_url: SITE + '/trainings.html', cancel_url: SITE + '/trainings.html', calendar_url: SITE + '/trainings.html',
  admin_url: SITE + '/admin.html', confirm_url: SITE + '/api/email-confirm?t=sample', unsubscribe_url: SITE + '/api/email-unsubscribe?t=sample',
  preferences_url: SITE + '/api/email-unsubscribe?t=sample',
  founder_number: '7',
  // training
  session_name: 'Self-defense for women, level 1', session_type: 'Self-defense for women', session_date: 'Sunday, December 6, 2026',
  session_time: '10:00 AM to 12:00 PM (Pacific)', session_length: '2 hours', area: 'West Los Angeles', party_size: '1', signup_type: 'Seat',
  session_location: 'Sent to confirmed members 24 hours before class', arrival_notes: '', reference_id: 'JDF-T-4F2A91', hours_before: '24',
  seat_status: 'Your seat is still confirmed.', changes: 'New date and time: Sunday, December 13, 2026 at 10:00 AM (Pacific).\nNew length: 2 hours.',
  reason: 'The instructor is unavailable that day.',
  // report a concern
  category: 'Suspicious vehicle', location: 'Sample location', reporter_visibility: 'Named', submitted_at: 'Nov 10, 2026, 9:42 PM',
  // staff alert
  event_type: 'gift', summary: '$180.00, fund: general, paid with Visa ending 4242', contact_name: 'Sample Donor', contact_email: 'sample.donor@example.org',
  contact_phone: '(310) 555-0100', sms_consent: 'No', anonymous: 'No', source_page: '/donate', details: '',
  // staff-written updates: staff type the real figures in the composer before anything is sent. These are placeholders.
  month: 'December', year: '2026', briefing_intro: 'Sample introduction. Staff write this for each briefing.',
  coverage_note: 'Sample coverage note.', patrol_hours: '000', k9_sweeps: '00', hotline_calls: '00',
  training_title: 'Situational awareness workshop', training_date: 'Sunday, December 6, 10:00 AM', training_location: 'Sent to confirmed members',
  training_audience: 'Adults, all levels', phase1_percent: '50', phase1_raised: '$000,000', last_gift_date: 'December 14, 2025',
  year_patrol_hours: '0,000', year_k9_sweeps: '000', year_added_days: '00',
  // annual statement
  statement_date: 'January 15, 2027', gift_count: '3', total_amount: '$540.00', goods_total: '$0.00', deductible_total: '$540.00',
  goods_note: 'No goods or services were provided in exchange for any of these contributions.',
};
const BODY_MD = 'This is where the message goes. Staff write it on the Email page of the staff area, preview it, and send themselves a test before it reaches any subscriber.\n\nThis text is a sample.';
const FIGURES = 'The zeros are placeholders. Staff type the real figures on the Email page before anything is sent.';
const MONTHLY = { amount: '$180.00', frequency: 'Monthly gift', account_cta: 'View your gifts' };

/* ------------------------------------------------------------------ the catalog */
// status: 'live'       the site sends it by itself when the trigger happens
//         'staff'      staff write and send it from the Email page; nothing goes out by itself
//         'template'   designed and ready, but no code sends it yet
//         'auth'       sent by Supabase Auth (sign-in system); its HTML is pasted into the Supabase dashboard by hand
export const STATUS_LABEL = { live: 'Live', staff: 'Live, staff-sent', template: 'Template only', auth: 'Supabase Auth' };
export const GROUPS = ['Donations', 'Merch', 'Newsletter', 'Training', 'Members', 'Staff', 'Account sign-in'];

const T = (id, name, group, to, trigger, status, data, extra) => Object.assign({ id, file: 'emails/' + id + '.html', name, group, to, trigger, status, data: data || {} }, extra || {});
const THANKS = [
  ['02', 'patrol hours'], ['03', 'dispatch'], ['04', 'training'], ['05', 'K-9 sweeps'], ['06', 'community presence'], ['07', 'neighborhood coverage'],
  ['08', 'prevention'], ['09', 'holiday coverage'], ['10', 'shared funding'], ['11', 'emergency readiness'], ['12', 'one year'],
];

export const CATALOG = [
  // Donations
  T('donation-receipt', 'Donation receipt', 'Donations', 'The donor',
    'A gift is completed in Square (api/square-webhook.js, notifyOnce). One-time gifts and the first payment of a monthly gift. The official receipt PDF is attached.', 'live'),
  T('monthly-donor-welcome', 'Monthly gift welcome', 'Donations', 'The donor',
    'The first payment of a new monthly gift is completed (api/square-webhook.js), once per subscription, sent with the receipt.', 'live', MONTHLY),
  ...THANKS.map(([n, about]) => T('monthly-thanks-' + n, 'Monthly thank-you, month ' + Number(n) + ' (' + about + ')', 'Donations', 'The donor',
    'Payment ' + Number(n) + ' of a monthly gift is completed (api/square-webhook.js, thanksTemplate). It doubles as that month\'s receipt, PDF attached. After month 12 the series starts again at month 2.', 'live', MONTHLY)),
  T('founders-welcome', 'Founders Club welcome', 'Donations', 'The donor',
    'A gift takes a Founders seat (api/square-webhook.js), once per gift, in addition to the receipt.', 'live', { amount: '$18,000.00', fund: 'Founders Club' }),
  T('annual-giving-statement', 'Year-end giving statement', 'Donations', 'Every donor with a completed gift that year',
    'Staff run Year-end statements on the Donations page of the staff area (api/admin-tools.js, statements.run). Nothing is sent by itself.', 'staff', {}, { statement: true }),
  // Merch
  T('merch-order-confirmation', 'Merch pre-order confirmation', 'Merch', 'The buyer',
    'A merch pre-order is paid on the Merch page (api/merch-order.js; api/square-webhook.js sends it if the checkout request was cut off). Once per order. It is an order confirmation, not a tax receipt.', 'live',
    { order_ref: 'M-4F2A91C7', order_date: 'November 19, 2026', subtotal: '$70.00', shipping: '$6.00', tax: '', total: '$76.00', ship_to: 'Sample Buyer, 123 Example Street, Los Angeles, CA 90035',
      delivery: 'Ship to me', delivery_line: 'We will ship them to the address below once they are made, and we will email you when they are on the way. We cannot promise a ship date yet.',   // lane campaign2: or 'Pick up (free)'
      body_html: MERCH.itemsHtml([{ name: 'Supporter hat', size: null, qty: 1, unit_cents: 3000 }, { name: 'Supporter shirt', size: 'L', qty: 2, unit_cents: 2000 }]) },
    { note: 'The items, prices and shipping in this preview are samples. Real prices are set under Merch in the staff area.' }),
  // Newsletter
  T('newsletter-confirm', 'Newsletter: confirm your email', 'Newsletter', 'The person who signed up',
    'Someone joins the email list on the home page or the merch page, or ticks the updates box when giving (api/email-subscribe.js and api/intake.js, startSubscription).', 'live'),
  T('newsletter-welcome', 'Newsletter: welcome', 'Newsletter', 'The new subscriber',
    'The subscriber clicks the confirm link (api/email-confirm.js), once.', 'live'),
  T('monthly-safety-briefing', 'Monthly safety briefing', 'Newsletter', 'Confirmed subscribers',
    'Staff write it on the Email page and send or schedule it (api/email-campaign.js; scheduled sends go out through api/email-cron.js).', 'staff', { body_md: BODY_MD }, { note: FIGURES }),
  T('campaign-sponsor-a-patrol-day', 'Campaign: sponsor a patrol day', 'Newsletter', 'Confirmed subscribers',
    'Staff write it on the Email page and send or schedule it (api/email-campaign.js).', 'staff', { body_md: BODY_MD },
    { note: FIGURES + ' This template still carries a placeholder line about the price of a sponsored patrol day, so the site refuses to send it until the real figures are filled in.' }),
  T('year-end-impact', 'Year-end impact', 'Newsletter', 'Confirmed subscribers',
    'Staff write it on the Email page and send or schedule it (api/email-campaign.js).', 'staff', { body_md: BODY_MD }, { note: FIGURES }),
  // Training
  T('training-signup-confirmation', 'Class seat confirmed', 'Training', 'The member',
    'An approved member registers and gets a seat, or is moved up from the waitlist (api/training-notify.js, sendSeatEmail). The address is included only inside the reveal window.', 'live'),
  T('training-waitlist', 'Class waitlist', 'Training', 'The member',
    'A member registers for a class that is full (api/training-notify.js, confirmRegistration).', 'live'),
  T('training-request-received', 'Class request received (account pending)', 'Training', 'The member (account still waiting for approval)',
    'A member whose account is still pending asks for a seat (api/training-notify.js, requestReceived). The request holds no seat; staff get an alert too. When staff approve the account, the request becomes a seat or a waitlist place and the normal confirmation follows (api/admin-tools.js, members.set_status).', 'live',
    { schedule_url: SITE + '/account.html#classes', cancel_url: SITE + '/account.html#classes' },
    { note: 'Never carries the class address: a request holds no seat.' }),
  T('training-new-date', 'New class date posted (interest list)', 'Training', 'Members on the class interest list (pending or approved, not blocked, not already registered)',
    'Staff press "Email the interest list" on a session under Classes (api/admin-tools.js, sessions.announce, through api/training-notify.js announceSession). Once per member per session.', 'live',
    { classes_url: SITE + '/account.html#classes' },
    { note: 'Never carries the class address. It links to Classes in the member account.' }),
  T('training-reminder', 'Class reminder with the address', 'Training', 'Members with a confirmed seat',
    'The hourly job (api/training-notify.js, Vercel Cron) once the address reveal window opens, 24 hours before class.', 'live',
    { session_location: 'The class address appears here, for confirmed members only', arrival_notes: 'Arrival notes from staff appear here.' },
    { note: 'This email carries the class address (the seat confirmation can too, inside the reveal window). The preview shows a placeholder, never a real one.' }),
  T('training-session-changed', 'Class changed', 'Training', 'Everyone registered for the class',
    'Staff change the date, time or length of a class in the staff area (api/admin-tools.js through the training library).', 'live'),
  T('training-session-cancelled', 'Class cancelled', 'Training', 'Everyone registered for the class',
    'Staff cancel a class in the staff area (api/admin-tools.js through the training library).', 'live'),
  // Members
  T('member-approved', 'Member approved for classes', 'Members', 'The member',
    'Staff approve a member under Approvals in the staff area (api/admin-tools.js, sendApproved).', 'live'),
  // Lane match2: link a second email address to a member's giving.
  T('link-email-confirm', 'Link another email to a member account', 'Members', 'The other address the member typed (never the member)',
    'A signed-in member enters another email in My giving under "Gave with another email?" (api/donor-giving.js, link_email_request). Sent to THAT address only; the link works once and expires in 24 hours.', 'live',
    { member_hint: 's***@example.org', confirm_url: SITE + '/account?link_email=sample' },
    { note: 'The message says nothing about whether the address has gifts. That is only shown after the link is confirmed.' }),
  // Lane campaign (D9): the ambassador program.
  T('ambassador-new-gift', 'Ambassador: a gift through your link', 'Members', 'The ambassador whose link the gift came through',
    'A gift made through the personal link of an approved ambassador is completed in Square (api/square-webhook.js, api/_lib/ambassadors.js notifyGift). Once per gift, monthly payments included. Shows only the first name of the donor, or "An anonymous donor".', 'live',
    { donor_name: 'Sample', gift_amount: '$180', gift_type: 'a gift', raised: '$1,260', gift_count: '7', goal: '$5,000', campaign_line: 'Together, the year-end campaign has raised $000,000 of $250,000.',
      page_url: SITE + '/give?a=sample-ambassador', account_url: SITE + '/account.html#ambassador', signer_name: 'Leah Rosen', signer_title: 'Donor Relations Coordinator' },
    { note: 'Every figure in this preview is a sample. The real email shows the own totals of the ambassador, from completed gifts.' }),
  // Lane invite: ambassador invitations (db/invites.sql, api/_lib/invites.js).
  T('ambassador-invite-staff', 'Ambassador invitation from staff', 'Members', 'A person staff invited (Ambassadors > Invite in the staff area)',
    'Staff paste names and emails under Ambassadors > Invite and press Send (api/_lib/invites.js, invites.send). One email per person, sent a few at a time. The button opens the landing page with a one-time token that works for 30 days.', 'live',
    { first_name: 'Sample', note: 'We would love your help this year. It takes a few minutes to start.', goal: '$250,000', reason_line: 'You got this email because JDF Public Safety staff invited you.',
      join_url: SITE + '/ambassador-join?t=sample', optout_url: SITE + '/api/ambassadors?optout=sample', signer_name: 'Leah Rosen', signer_title: 'Donor Relations Coordinator' },
    { note: 'The personal note is optional and is left out when staff do not write one. Every invitation says who invited the person and has a link to stop invitations to that address.' }),
  T('ambassador-invite-member', 'Ambassador invitation from a member', 'Members', 'A person a signed-in member invited from the Ambassador tab',
    'A member enters a name and email under Invite someone on the Ambassador tab (api/ambassadors.js, invite_send). Up to 10 at once, 20 a day per member, never the same address twice in 7 days. The subject and headline use only the inviting member\'s first name.', 'live',
    { first_name: 'Sample', inviter_first: 'Dana', note: 'You would be great at this.', goal: '$250,000', reason_line: 'You got this email because Dana invited you.',
      join_url: SITE + '/ambassador-join?t=sample', optout_url: SITE + '/api/ambassadors?optout=sample', signer_name: 'Leah Rosen', signer_title: 'Donor Relations Coordinator' },
    { note: 'The member never learns whether the person already has an account. The sample name is invented.' }),
  T('report-concern-confirmation', 'Report received', 'Members', 'The person who filed a report',
    'Not wired yet. The report form saves the report and alerts staff, but sends the reporter nothing.', 'template', { reference_id: 'RPT-2026-0457' }),
  // Staff
  T('internal-staff-notification', 'Staff alert', 'Staff', 'Staff inboxes (STAFF_NOTIFY_TO)',
    'A gift is completed, a merch pre-order is paid, a bank payment fails, a donor asks to change a monthly gift, or a member registers for a class (api/square-webhook.js, api/merch-order.js, api/donor-subscription.js, api/training-notify.js). Contact messages and concern reports send staff a separate plain table email from api/intake.js.', 'live', { category: '', location: '', session_name: '', dedication: '' }),
];

/* ------------------------------------------------------------------ Supabase Auth emails */
// These five are sent by Supabase Auth, not by our code. Supabase fills its own tags ({{ .ConfirmationURL }} and
// friends), so they must not contain any of our {{merge_tags}}. tools/build-templates.mjs writes them to
// emails/auth/<id>.html in the same shell as every other email. Someone then pastes each file into
// Supabase > Authentication > Emails > Templates, with the subject shown here.
const A = (id, slot, name, subject, eyebrow, h1, lead, button, after, trigger, used) => ({ id, file: 'emails/auth/' + id + '.html', slot, name, subject, eyebrow, h1, lead, button, after, trigger, used, group: 'Account sign-in', to: 'The person signing in', status: 'auth' });
export const AUTH = [
  A('auth-confirm-signup', 'Confirm signup', 'Account: confirm your email', 'Confirm your email address',
    'One step left', 'Confirm your email address.',
    'Thank you for creating an account with JDF Public Safety. Please confirm that this address is yours. After that you can sign in to see your gifts and receipts and to ask for a place in a class.',
    'Confirm my email', 'If you did not create an account, ignore this message and nothing more will happen.',
    'Someone creates an account on the account page (js/portal.js, signUp).', true),
  A('auth-reset-password', 'Reset password', 'Account: reset your password', 'Reset your JDF Public Safety password',
    'Password reset', 'Choose a new password.',
    'We received a request to reset the password for your JDF Public Safety account. The button below opens a page where you choose a new one.',
    'Choose a new password', 'If you did not ask for this, ignore this message. Your password stays the same.',
    'Someone uses "Forgot your password?" on the account page (js/portal.js, resetPasswordForEmail).', true),
  A('auth-invite', 'Invite user', 'Account: staff invitation', 'You are invited to the JDF Public Safety staff area',
    'Invitation', 'Set up your staff account.',
    'You have been given staff access to the JDF Public Safety website. Choose a password to finish setting up your account, then sign in to the staff area.',
    'Accept and choose a password', 'If you were not expecting this, ignore this message or reply to let us know.',
    'Staff add a new address under Settings, Staff in the staff area (api/admin-tools.js, staff.add).', true),
  A('auth-magic-link', 'Magic link', 'Account: sign-in link', 'Your JDF Public Safety sign-in link',
    'Sign in', 'Your sign-in link.',
    'Use the button below to sign in to your JDF Public Safety account. The link works once and expires soon.',
    'Sign in', 'If you did not ask for this, ignore this message.',
    'Not used by the site today (sign-in is by password). Kept so the email is on brand if link sign-in is ever turned on.', false),
  A('auth-change-email', 'Change email address', 'Account: confirm a new email', 'Confirm your new email address',
    'Email change', 'Confirm your new email address.',
    'We received a request to change the email on your JDF Public Safety account from {{ .Email }} to {{ .NewEmail }}. Confirm the change with the button below.',
    'Confirm the change', 'If you did not ask for this, ignore this message. Your account email stays the same.',
    'Not used by the site today (the account page has no change-email form). Kept so the email is on brand if one is added.', false),
];
export const AUTH_SAMPLE = { ConfirmationURL: SITE + '/account.html', Email: 'sample.member@example.org', NewEmail: 'sample.new@example.org', SiteURL: SITE };

/** One Supabase Auth email, built from the shell of emails/newsletter-confirm.html (head, masthead, footer). */
export function authHtml(a, shellHtml) {
  const P = (cls, size, lh, pad, inner) => '<tr><td class="gut" style="padding:' + pad + ' 48px 0px;"><p class="' + cls + '" style="margin:0;font-family:' + FONT + ';font-size:' + size + 'px;line-height:' + lh + 'px;color:' + (cls === 'mu' ? '#5b6680' : '#2a3550') + ';">' + inner + '</p></td></tr>\n';
  const url = '{{ .ConfirmationURL }}';
  const rows =
    '<tr><td class="gut" style="padding:44px 48px 0px;"><div class="gd" style="font-family:' + FONT + ';font-size:12px;line-height:16px;letter-spacing:1.6px;text-transform:uppercase;font-weight:bold;color:#a85a04;">' + a.eyebrow + '</div></td></tr>\n' +
    '<tr><td class="gut" style="padding:14px 48px 0px;"><h1 class="h1 ink" style="margin:0;font-family:' + FONT + ';font-size:30px;line-height:37px;font-weight:bold;letter-spacing:-0.4px;color:#0b1329;">' + a.h1 + '</h1></td></tr>\n' +
    P('tx', 17, 28, '16px', a.lead) +
    '<tr><td class="gut" style="padding:28px 48px 0px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td class="btn" align="center" bgcolor="#e59a0e" style="background-color:#e59a0e;border-radius:4px;mso-padding-alt:15px 30px;"><a class="btnl" href="' + url + '" target="_blank" style="display:inline-block;padding:15px 30px;font-family:' + FONT + ';font-size:15px;line-height:20px;font-weight:bold;letter-spacing:0.2px;color:#0b1329;text-decoration:none;border-radius:4px;">' + a.button + '</a></td></tr></table></td></tr>\n' +
    P('mu', 14, 22, '24px', 'If the button does not work, copy this link into your browser:<br><a class="lk" href="' + url + '" style="color:#a85a04;text-decoration:underline;word-break:break-all;">' + url + '</a>') +
    P('tx', 16, 26, '24px', a.after) +
    P('tx', 16, 26, '16px', 'Questions? Reply to this email and a person will answer.');
  const pre = a.lead.replace(/\{\{[^}]*\}\}/g, 'your address').split('. ')[0] + '.';
  let h = shellHtml;
  const bodyStart = h.indexOf('<tr><td bgcolor="#d97706" height="3"');
  const ruleEnd = h.indexOf('</tr>', bodyStart) + 6;
  const footStart = h.indexOf('<tr><td height="48"');
  if (bodyStart < 0 || footStart < 0) throw new Error('auth shell: emails/newsletter-confirm.html no longer has the expected rule and spacer rows');
  h = h.slice(0, ruleEnd) + rows + h.slice(footStart);
  h = h.replace(/<title>[\s\S]*?<\/title>/, '<title>' + a.subject + '</title>');
  h = h.replace(/(<div style="display:none;[^"]*">)[^<&]*/, '$1' + pre);
  h = h.replace('{{mailing_address}}', 'Jewish Defense Federation, PO Box 24036, Los Angeles, CA 90024');
  h = h.replace(/You are receiving this one message because[^<]*/, 'You are receiving this message because this address was used for an account on lajdf.com. It is not a marketing email.');
  if (/\{\{\w+\}\}/.test(h)) throw new Error(a.id + ': an auth email must not contain our merge tags');
  return h;
}

/** Supabase tags filled with sample values, for previews only. */
export function fillAuthSample(html) {
  return html.replace(/\{\{\s*\.(\w+)\s*\}\}/g, (m, k) => (AUTH_SAMPLE[k] == null ? '' : AUTH_SAMPLE[k]));
}
