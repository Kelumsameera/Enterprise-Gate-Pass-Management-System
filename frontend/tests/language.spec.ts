import { expect, test, type Browser, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { layoutFaults } from './layout.ts';

const base = `http://localhost:${process.env.TEST_WEB_PORT ?? '3100'}`;

async function signIn(browser: Browser, username: string, sinhala: boolean, keep = false) {
  const page = await (await browser.newContext(test.info().project.use as object)).newPage();
  await page.goto('/login');
  if (sinhala) await page.getByRole('button', { name: 'සිං', exact: true }).click();
  await page.locator('input[name=username]').fill(username);
  await page.locator('input[name=password]').fill('DevPassword#2026');
  await page.locator('button[type=submit]').click();
  await expect(page.locator('header.top')).toBeVisible();
  if (keep) return page;
  // An earlier browser may have left another language in the account.
  const lang = sinhala ? 'si' : 'en';
  const csrf = (await (await page.request.get('/api/v1/auth/me')).json()).data.csrfToken;
  await page.request.put('/api/v1/auth/language', { data: { language: lang }, headers: { 'X-CSRF-Token': csrf, Origin: base } });
  await page.reload();
  await expect(page.locator('header.top')).toBeVisible();
  return page;
}
/** On a phone the language buttons are in the menu. */
async function choose(page: Page, name: string) {
  const b = page.getByRole('button', { name, exact: true }), phone = !(await b.isVisible());
  if (phone) await page.locator('header.top > button').click();
  await b.focus();
  await page.keyboard.press('Enter');
  if (phone) await page.keyboard.press('Escape');
}
/** Everything a person can read or hear on the page that is still English. Names, codes and formats are data. */
const english = (page: Page) => page.evaluate(() => {
  const data = /^([A-Z]{2,3}-\d{4}-|WP |ABC Eng|Courier|Visitor [a-z]|Mould repair|Guard(ed)? note|(Machine Operator|Storekeeper|HR Officer|(Plant|Production) (Manager|Executive)|Operations Executive|General Manager)$|(Chrome|Microsoft Edge|Firefox|Safari), |English|EN|::ffff|[\d\s.,:/()%&–-]*(Dev |Flexicare|System Administrator|Excel|PDF|CSV|QR|MFA|API|KB|MB|ms|pcs|JPEG|PNG|GP-|E1\d{3}|https?:|Mozilla|HeadlessChrome))|^(admin|hr|gm|manager|executive|security|employee)2?$|^(MAIN|STORES|EXIT|MGMT|PROD|WH|HR|SEC)$|^[a-z_]+(\.[a-z_]+)+$|^[\w.]+@/;
  const found = new Set<string>(), add = (s: string | null) => { const v = s?.trim().replace(/\s+/g, ' '); if (v && /[A-Za-z]{3}/.test(v) && !/[඀-෿]/.test(v) && !data.test(v)) found.add(v.slice(0, 80)); };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (!n.parentElement!.closest('script, style, pre, code, [lang=en]')) add(n.textContent);
  for (const e of document.querySelectorAll('[placeholder], [aria-label], [title], img[alt]')) for (const a of ['placeholder', 'aria-label', 'title', 'alt']) if (!e.matches('[lang=en]')) add(e.getAttribute(a));
  return [...found];
});

const PAGES: Record<string, string[]> = {
  admin: ['/', '/users', '/workflows', '/settings', '/audit', '/gates', '/departments', '/incidents', '/reports', '/profile'],
  hr: ['/', '/registrations', '/limits', '/employees', '/passes', '/monitor', '/notifications', '/reports'],
  manager: ['/', '/reports', '/approvals', '/profile', '/passes/new'],
  gm: ['/', '/approvals', '/limits'],
  executive: ['/', '/approvals', '/passes'],
  security: ['/', '/gate', '/monitor', '/passes/new', '/incidents'],
  employee: ['/', '/passes/new', '/passes', '/calendar', '/guide', '/profile'],
};
/** A page each role may not use. The API refuses it, whatever the language. */
const BLOCKED: Record<string, string> = { admin: 'approvals/1/decision', hr: 'settings', manager: 'users', gm: 'users', executive: 'users', security: 'employees', employee: 'audit' };

for (const user of [...Object.keys(PAGES), 'manager2', 'executive2', 'security2', 'employee2'])
  test(`${user} works completely in Sinhala`, async ({ browser }) => {
    const role = user.replace('2', ''), page = await signIn(browser, user, true), problems: string[] = [];
    await expect(page.locator('html')).toHaveAttribute('lang', 'si');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('ආයුබෝවන්');
    for (const path of user === role ? PAGES[role] : ['/']) {
      await page.setViewportSize({ width: 1366, height: 820 });
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(400);
      await page.screenshot({ path: `test-results/shots/si-${user}${path.replaceAll('/', '-')}.png` });
      problems.push(...(await english(page)).map((s) => `${path}: ${s}`));
      problems.push(...(await layoutFaults(page)).map((s) => `${path}: ${s}`));
      await page.setViewportSize({ width: 390, height: 800 });
      await page.waitForTimeout(250);
      if (user === role) await page.screenshot({ path: `test-results/shots/si-${user}${path.replaceAll('/', '-')}-phone.png` });
      problems.push(...(await layoutFaults(page)).map((s) => `${path} phone: ${s}`));
    }
    const blocked = await page.request[role === 'admin' ? 'post' : 'get'](`/api/v1/${BLOCKED[role]}`, { headers: { 'Accept-Language': 'si' }, data: role === 'admin' ? { decision: 'APPROVE' } : undefined });
    expect(blocked.status()).toBe(403);
    await page.context().close();
    expect(problems).toEqual([]);
  });

test('switching keeps the page, the form and the session, and follows the account to another device', async ({ browser }) => {
  const page = await signIn(browser, 'employee2', false);
  await page.goto('/passes/new?type=EMPLOYEE');
  await page.getByLabel('Purpose').fill('Bank visit');
  await page.getByLabel('Reason').selectOption({ index: 2 });
  const reason = await page.getByLabel('Reason').inputValue();
  const saved = page.waitForResponse('**/api/v1/auth/language');
  await choose(page, 'සිං');
  expect((await saved).status()).toBeLessThan(300);
  await expect(page.getByLabel('අරමුණ')).toHaveValue('Bank visit');
  await expect(page.getByLabel('හේතුව')).toHaveValue(reason);
  expect(page.url()).toMatch(/\/passes\/new\?type=EMPLOYEE$/);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'si');

  const other = await signIn(browser, 'employee2', false, true); // a new browser without the cookie
  await expect(other.getByRole('heading', { level: 1 })).toContainText('ආයුබෝවන්');
  await choose(other, 'EN');
  await expect(other.getByRole('heading', { level: 1 })).toContainText('Hello');
});

test('gate scan in Sinhala: switching language never records or repeats a movement', async ({ browser }) => {
  // Request, approve and issue through the API, then use the gate screen.
  const call = async (p: Page, method: 'post' | 'get', path: string, data?: object) => {
    const csrf = (await (await p.request.get('/api/v1/auth/me')).json()).data.csrfToken;
    const r = await p.request[method]('/api/v1' + path, { data, headers: { 'X-CSRF-Token': csrf, Origin: base } });
    expect(r.ok(), await r.text()).toBe(true);
    return (await r.json().catch(() => null))?.data;
  };
  const employee = await signIn(browser, 'employee', true), me = await call(employee, 'get', '/auth/me'), reasons = await call(employee, 'get', '/reasons');
  const at = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
  const { id } = await call(employee, 'post', '/passes', { type: 'EMPLOYEE', employeeId: me.user.employeeId, reasonId: reasons.find((r: any) => r.passType === 'EMPLOYEE').id, purpose: 'බැංකු කටයුතු', gateId: null, startsAt: at(5), returnDueAt: at(60), items: [] });
  await call(employee, 'post', `/passes/${id}/submit`);
  for (const who of ['executive', 'manager']) {
    const p = await signIn(browser, who, true), todo = (await call(p, 'get', '/approvals')).find((a: any) => a.passId === id);
    await call(p, 'post', `/approvals/${todo.id}/decision`, { decision: 'APPROVE' });
    await p.context().close();
  }
  await employee.goto(`/passes/${id}`);
  await expect(employee.locator('img.qr')).toBeVisible();
  await employee.screenshot({ path: 'test-results/shots/si-pass.png', fullPage: true });
  const pdf = await employee.request.get(`/api/v1/passes/${id}/pdf`, { headers: { 'Accept-Language': 'si' } });
  writeFileSync('test-results/shots/si-pass.pdf', await pdf.body());

  const gate = await signIn(browser, 'security', true), sent: string[] = [];
  gate.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/gate/')) sent.push(r.url().split('/gate/')[1]); });
  const passNo = (await call(employee, 'get', `/passes/${id}`)).passNo;
  await gate.goto('/gate');
  await gate.getByLabel('ගේට්ටුව', { exact: true }).selectOption({ label: 'ප්‍රධාන ගේට්ටුව' });
  await gate.getByText('ගේට් පාස් යොමු අංකය', { exact: true }).click();
  await gate.getByRole('textbox', { name: 'ගේට් පාස් යොමු අංකය' }).fill(passNo);
  await gate.getByRole('button', { name: 'පාස් එක සොයන්න' }).click();
  await gate.getByRole('listitem').filter({ hasText: passNo }).getByRole('button', { name: 'සත්‍යාපනය' }).click();
  await expect(gate.getByText('ගමන් කිරීම සඳහා අවසර ඇත: පිටවීම')).toBeVisible();
  await gate.screenshot({ path: 'test-results/shots/si-gate-valid.png' });
  await choose(gate, 'EN');
  await expect(gate.getByText('Movement Authorized: Exit')).toBeVisible();
  await choose(gate, 'සිං');
  expect(sent).toEqual(['verify']);
  await gate.getByRole('checkbox', { name: /අනන්‍යතාව/ }).check();
  await gate.getByRole('button', { name: 'පිටවීම සටහන් කරන්න' }).click();
  await expect(gate.getByText(/^පිටවීම සටහන් කර ඇත/)).toBeVisible();
  expect(sent).toEqual(['verify', 'movements']);

  const boss = await signIn(browser, 'manager', true);
  for (const f of ['pdf', 'xlsx', 'csv']) writeFileSync(`test-results/shots/si-report.${f}`, await (await boss.request.get(`/api/v1/reports/movements?format=${f}`, { headers: { 'Accept-Language': 'si' } })).body());
  writeFileSync('test-results/shots/both-report.pdf', await (await boss.request.get('/api/v1/reports/movements?format=pdf&language=both')).body());
  await boss.goto('/notifications');
});
