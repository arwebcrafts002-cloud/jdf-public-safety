// QA2 item 1: sandbox donations on staging. Usage: node donate.mjs <once|monthly|declined|dry> <1440|390>
// Card numbers below are Square SANDBOX test cards. Real submissions create sandbox gifts and a receipt email to qa2-test@lajdf.com.
import { chromium, BASE, OUT, pause, sleep, watch, save } from './lib.mjs';
import path from 'node:path';
const [mode = 'dry', width = '1440'] = process.argv.slice(2);
const W = Number(width);
const plan = {
  once:     { amt: '36', freq: 'once',    card: '4111 1111 1111 1111' },
  monthly:  { amt: '18', freq: 'monthly', card: '4111 1111 1111 1111' },
  declined: { amt: '36', freq: 'once',    card: '4000 0000 0000 0002' },
  dry:      { amt: '36', freq: 'once',    card: null },
}[mode];
const log = [];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: W, height: W === 390 ? 844 : 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
watch(page, log, `donate-${mode}-${W}`);
const shot = (n) => page.screenshot({ path: path.join(OUT, `donate-${mode}-${W}-${n}.png`), fullPage: false });
const result = { mode, width: W, steps: [] };
const step = (s, ok, note = '') => { result.steps.push({ s, ok, note }); console.log(ok ? 'PASS' : 'FAIL', s, note); };
try {
  await page.goto(BASE + '/donate', { waitUntil: 'networkidle' });
  await pause();
  await page.screenshot({ path: path.join(OUT, `donate-${mode}-${W}-0-load.png`), fullPage: true });
  await page.click(`[data-freq="${plan.freq}"]`);
  await page.click(`.x-amt[data-amt="${plan.amt}"]`);
  const funds = await page.$$eval('#g-fund option', (o) => o.map((x) => x.value + '=' + x.textContent));
  result.funds = funds;
  await page.selectOption('#g-fund', funds.some((f) => f.startsWith('k9=')) ? 'k9' : 'general');
  const fundLabel = await page.$eval('#g-fund', (s) => s.options[s.selectedIndex].textContent);
  result.fab = await page.evaluate(() => { const f = document.querySelector('.w-fab'); if (!f) return 'absent'; const b = f.getBoundingClientRect(); return { display: getComputedStyle(f).display, rect: [b.left, b.top, b.width, b.height].map(Math.round) }; });
  await shot('1-amount'); await pause();
  await sleep(1200); await page.click('[data-next="2"]', { force: true });
  await page.fill('#g-first', 'QA'); await page.fill('#g-last', 'Two');
  await page.fill('#g-email', 'qa2-test@lajdf.com'); await page.fill('#g-phone', '3105550142');
  await shot('2-details'); await pause();
  await sleep(1200); await page.click('[data-next="3"]', { force: true });
  await page.waitForSelector('#give-card iframe', { timeout: 30000 }).catch(() => {});
  await sleep(3000);
  const hasCard = await page.locator('#give-card iframe').count();
  step('card form (Square iframe) appears on step 3', hasCard > 0, 'iframes: ' + hasCard);
  result.summary = await page.$eval('.x-summary', (e) => e.innerText.replace(/\n+/g, ' | '));
  await shot('3-review');
  if (plan.card && hasCard) {
    const sq = page.frameLocator('#give-card iframe').first();
    await sq.locator('input[autocomplete="cc-number"], input[name="cardNumber"]').first().fill(plan.card);
    await sq.locator('input[autocomplete="cc-exp"], input[name="expirationDate"]').first().pressSequentially('1230', { delay: 120 });
    await sq.locator('input[autocomplete="cc-csc"], input[name="cvv"]').first().fill('111');
    await sq.locator('input[autocomplete="postal-code"], input[name="postalCode"]').first().fill('94103');
    await sleep(800);
    await shot('4-card-filled');
    await page.click('#give-submit');
    if (mode === 'declined') {
      await page.waitForSelector('#give-error:not([hidden])', { timeout: 40000 }).catch(() => {});
      const msg = await page.$eval('#give-error', (e) => (e.hidden ? '' : e.textContent)).catch(() => '');
      result.declineMessage = msg;
      await sleep(1000); await shot('5-declined');
      step('declined card shows a message and stays on the page', !!msg && /donate/.test(page.url()), JSON.stringify(msg));
    } else {
      await page.waitForURL(/thank-you/, { timeout: 60000 }).catch(() => {});
      await page.waitForLoadState('networkidle').catch(() => {});
      await sleep(3000);
      const body = await page.evaluate(() => document.body.innerText);
      result.thankYouText = body.replace(/\s+/g, ' ').slice(0, 900);
      result.thankYouUrl = page.url().replace(/t=[^&]+/, 't=<token>');
      await page.screenshot({ path: path.join(OUT, `donate-${mode}-${W}-5-thankyou.png`), fullPage: true });
      const onTy = /thank-you/.test(page.url());
      const amtOk = onTy && new RegExp('\\$' + plan.amt + '(\\.00)?').test(body);
      step('thank-you page reached', /thank-you/.test(page.url()), result.thankYouUrl);
      step('thank-you shows amount', amtOk);
      step('thank-you shows fund (' + fundLabel + ')', onTy && body.toLowerCase().includes(fundLabel.toLowerCase()));
      if (plan.freq === 'monthly') step('thank-you mentions monthly', /month/i.test(body));
    }
  } else if (plan.card) step('card entry', false, 'no iframe');
} catch (e) { step('script error', false, String(e.message).slice(0, 300)); await shot('err').catch(() => {}); }
result.console = log;
save(`donate-${mode}-${W}.json`, result);
await browser.close();
