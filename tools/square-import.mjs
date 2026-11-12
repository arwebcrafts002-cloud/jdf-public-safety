#!/usr/bin/env node
// Imports JDF's past Square payments into the database (donations and donors). Read-only on Square, sends no email,
// idempotent, safe to re-run. The logic is shared with the staff button (api/admin-square-sync.js).
//
//   node tools/square-import.mjs --sandbox --env-file .env.lane                 dry run against the Square SANDBOX
//   node tools/square-import.mjs --production --env-file prod.env               dry run against the live Square account
//   node tools/square-import.mjs --production --env-file prod.env --write       write what the dry run counted
//   node tools/square-import.mjs --production --env-file prod.env --founders-preview
//   node tools/square-import.mjs --production --env-file prod.env --assign-founders --confirm
//
// Options
//   --sandbox | --production   REQUIRED, one of them. Sandbox reads STAGING_SQUARE_ACCESS_TOKEN (and the other
//                              STAGING_SQUARE_* values); production reads SQUARE_ACCESS_TOKEN, SQUARE_API_VERSION, SQUARE_LOCATION_ID.
//   --env-file path            KEY=VALUE lines. Also needs SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY).
//   --since YYYY-MM-DD         first day to read (default 2020-01-01)      --until YYYY-MM-DD   last day (default today)
//   --write                    without it NOTHING is written (dry run): the counts say what would be.
//   --allow-sandbox-write      needed to combine --sandbox with --write, because the database is shared with production
//                              and sandbox payments are not real gifts. Do not use it on the live project.
//   --backfill-methods         fill "how they paid" (payment_label, card_last4, card_brand: lane AD) on donations that have none,
//                              from Square's own payment record. Re-runnable. Dry run unless --write. Needs db/payments.sql applied.
//                              Also runs by itself at the end of an import with --write, so imported gifts are labelled.
//   --founders-preview         list who would earn a Founders seat from imported giving (changes nothing)
//   --assign-founders --confirm  hand those seats out, oldest gift first. Staff confirmation, never automatic.
//
// Never prints a key or a token. Prints counts only (no names, no emails).
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const sync = require('../api/admin-square-sync.js').lib;
const PM = require('../api/_lib/pay-method.js');
const TN = require('../api/training-notify.js').lib;

const argv = process.argv.slice(2);
const flag = (n) => argv.includes('--' + n);
const val = (n) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : undefined; };
const die = (m) => { console.error(m); process.exit(1); };

function loadEnv(file) {
  const out = {};
  if (!file) return out;
  if (!fs.existsSync(file)) die('env file not found: ' + file);
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

if (flag('sandbox') === flag('production')) die('Choose exactly one of --sandbox or --production.');
const env = Object.assign({}, process.env, loadEnv(val('env-file')));
const sandbox = flag('sandbox');
const pick = (name) => (sandbox ? env['STAGING_' + name] : env[name]);
const token = pick('SQUARE_ACCESS_TOKEN'), version = env.SQUARE_API_VERSION || pick('SQUARE_API_VERSION'), location = pick('SQUARE_LOCATION_ID') || '';
const dbEnv = { SUPABASE_URL: env.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY };
if (!dbEnv.SUPABASE_URL || !dbEnv.SUPABASE_SERVICE_ROLE_KEY) die('SUPABASE_URL and SUPABASE_SECRET_KEY are required.');
const write = flag('write');
if (write && sandbox && !flag('allow-sandbox-write')) {
  die('Refusing to write sandbox payments into the database: it is shared with production. Add --allow-sandbox-write only for a throwaway project.');
}
// QA H3: only payments taken at SQUARE_LOCATION_ID are listed (Square filters by location_id). Without a location the
// whole seller account would be read, including sales that are not donations, so writing needs an explicit opt-in.
if (write && !location && !flag('all-locations')) {
  die('SQUARE_LOCATION_ID is not set, so every location on the Square account would be imported. Set it, or add --all-locations if you really mean that.');
}
const db = TN.makeDb(dbEnv);

if (flag('founders-preview') || flag('assign-founders')) {
  if (flag('assign-founders')) {
    if (!flag('confirm')) die('--assign-founders needs --confirm. Run --founders-preview first and show staff the list.');
    const r = await sync.foundersAssign(db);
    console.log('Seats assigned: ' + r.assigned + ' of ' + r.considered + ' considered.');
  } else {
    const r = await sync.foundersPreview(db);
    console.log('Founder minimum $' + (r.minimum_cents / 100) + ', seats open ' + r.seats_open + ' of ' + r.seats_total + ', imported gifts ' + r.imported_gifts + '.');
    console.log('Gifts that would earn a seat: ' + r.candidates.length + '. Nothing was changed.');
  }
  process.exit(0);
}

if (!token || !version) die('The Square access token and API version are missing from the environment.');
const square = sync.squareReader({ token, environment: sandbox ? 'sandbox' : 'production', version });
async function backfill() {
  let r;
  try {
    r = await PM.backfillMethods({
      db, write,
      readPayment: async (id) => (await square.get('/v2/payments/' + encodeURIComponent(id))).payment,
      log: (c) => console.log('  ...payment methods: looked at ' + c.scanned + ', ' + (write ? 'labelled ' : 'would label ') + c.labelled),
    });
  } catch (e) {
    if (e && (e.code === '42703' || e.code === 'PGRST204')) die('donations.payment_label does not exist yet. Apply db/payments.sql first.');
    throw e;
  }
  console.log('Payment methods: looked at ' + r.scanned + ', ' + (write ? 'labelled ' : 'would label ') + r.labelled + ', no card or bank details on the payment ' + r.no_details + ', could not read from Square ' + r.unreadable + '.');
  if (!write) console.log('Dry run only. Add --write to save these.');
}

console.log((write ? 'WRITING' : 'DRY RUN (nothing is written)') + ' - Square ' + (sandbox ? 'SANDBOX' : 'PRODUCTION') + (location ? '' : ', all locations'));

if (flag('backfill-methods')) { await backfill(); process.exit(0); }

let state, total = sync.blankCounts(), rounds = 0;
for (;;) {
  const out = await sync.runImport({ square, db, options: { since: val('since') || sync.DEFAULT_SINCE, until: val('until') || new Date().toISOString().slice(0, 10), write, locationId: location, budgetMs: 30000, state } });
  total = sync.addCounts(total, out.counts);
  state = out.state; rounds++;
  console.log('  ...phase ' + state.phase + ', scanned ' + total.scanned + ', ' + (write ? 'inserted ' + total.inserted : 'would insert ' + total.to_insert));
  if (out.done) break;
}
console.log('Done in ' + rounds + ' round(s).');
console.log(JSON.stringify(total, null, 2));
if (!write) console.log('Dry run only. Add --write to save these.');
else {
  await backfill();
  console.log('Imported gifts carry no receipt and no seat. Run --founders-preview to see who would qualify for a Founders seat.');}
