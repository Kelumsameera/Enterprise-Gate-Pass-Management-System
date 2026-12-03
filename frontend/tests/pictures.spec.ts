// Takes the pictures of the documentation from the real application, with made-up people and passes: npm run pictures
import { expect, test, type Browser, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const LAPTOP = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 }, TABLET = { width: 768, height: 1024 }, GUIDE = { width: 1180, height: 700 };
const base = 'http://localhost:3100', missing: string[] = [];
const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

async function open(browser: Browser, user?: string, size = LAPTOP, language = 'en') {
  const page = await (await browser.newContext({ baseURL: base, viewport: size, deviceScaleFactor: size === PHONE ? 2 : 1, timezoneId: 'Asia/Colombo' })).newPage();
  if (!user) return page;
  expect((await page.request.post('/api/v1/auth/login', { data: { username: user, password: 'DevPassword#2026' }, headers: { Origin: base } })).ok()).toBe(true);
  await page.request.put('/api/v1/auth/language', { data: { language }, headers: await headers(page) });
  return page;
}
const headers = async (p: Page) => ({ 'X-CSRF-Token': (await (await p.request.get('/api/v1/auth/me')).json()).data.csrfToken, Origin: base });
async function call(p: Page, method: 'get' | 'post', path: string, data?: object) {
  const r = await p.request[method]('/api/v1' + path, { data, headers: method === 'post' ? await headers(p) : undefined }), text = await r.text();
  if (!r.ok()) throw new Error(`${path}: ${text}`);
  return text ? JSON.parse(text).data : null;
}
async function save(p: Page, file: string) {
  await p.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {}); // live updates keep one connection open
  await expect(p.locator('.spin, .skeleton')).toHaveCount(0);
  await p.waitForTimeout(500);
  const shot = await (await p.context().newCDPSession(p)).send('Page.captureScreenshot', { format: 'webp', quality: 86 });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
}
/** One failed picture does not stop the others. All of them are named at the end. */
async function shot(p: Page, name: string, path = '', act?: () => Promise<unknown>) {
  try { if (path) await p.goto(path); await act?.(); await save(p, `docs/screenshots/${name}.webp`); } catch (e) { missing.push(`${name}: ${String(e).slice(0, 300)}`); }
}

test('pictures for the documentation', async ({ browser }) => {
  test.setTimeout(900_000);
  const user = new Map<string, Page>();
  for (const u of ['admin', 'hr', 'manager', 'executive', 'security', 'employee', 'gm']) user.set(u, await open(browser, u));
  const emp = user.get('employee')!, officer = user.get('security')!, admin = user.get('admin')!, manager = user.get('manager')!, hr = user.get('hr')!, executive = user.get('executive')!;
  const reasons: any[] = await call(emp, 'get', '/reasons'), gate = (await call(officer, 'get', '/gates')).find((g: any) => g.code === 'MAIN').id, departments: any[] = await call(emp, 'get', '/departments');
  const reason = (type: string, name?: string) => reasons.find((r) => r.passType === type && (!name || r.name === name)).id, [me] = await call(emp, 'get', '/employees/lookup?q=E1005');
  const ask = async (type: string, over: object, who = emp) => {
    const { id } = await call(who, 'post', '/passes', { type, reasonId: reason(type), purpose: 'Demonstration', startsAt: soon(5), returnDueAt: soon(180), responsibleEmployeeId: me.id, ...over });
    await call(who, 'post', `/passes/${id}/submit`);
    return id as number;
  };
  const approve = async (id: number) => {
    for (let n = 0; n < 6; n++) for (const p of user.values()) for (const a of await call(p, 'get', '/approvals?pageSize=50'))
      if ((a.passId ?? a.pass?.id) === id) await call(p, 'post', `/approvals/${a.id ?? a.approvalId}/decision`, { decision: 'APPROVE' });
    return id;
  };
  const move = async (passId: number, extra: object = {}) => {
    const v = await call(officer, 'post', '/gate/verify', { gateId: gate, passId, lookup: 'PASS_REFERENCE' });
    return call(officer, 'post', '/gate/movements', { verificationId: v.verificationId, identityChecked: true, ...extra });
  };
  const number = async (id: number) => (await call(emp, 'get', `/passes/${id}`)).passNo as string;
  const item = (description: string, quantity: number, more = {}) => ({ code: 'DEMO-1', description, quantity, uom: 'pcs', ...more });
  const car = (vehicleNo: string, over = {}) => ({ reasonId: reason('VEHICLE', 'Delivery'), ownership: 'COMPANY_VEHICLE', vehicleNo, vehicleType: 'Van', trip: 'RETURNS', driverName: 'Demo Driver', destination: 'Colombo', purpose: 'Deliver documents', ...over });

  const ready = await approve(await ask('EMPLOYEE', { reasonId: reason('EMPLOYEE', 'Temporary exit'), purpose: 'Collect documents from the bank' }));
  const done = await approve(await ask('VEHICLE', car('DEMO-1001'))), hired = await approve(await ask('VEHICLE', car('DEMO-2002', { ownership: 'HIRED_VEHICLE', hiringCompany: 'Demo Transport' }))), waiting = await approve(await ask('VEHICLE', car('DEMO-3003')));
  await move(done, { reading: 45250 }); await move(done, { reading: 45385.5 }); await move(hired, { reading: 82100 });
  const returnable = await approve(await ask('RETURNABLE', { party: 'Demo Engineering', returnDueAt: soon(2880), items: [item('Water pump', 5)] }));
  await move(returnable, { items: [{ itemId: 1, quantity: 5 }] }); await move(returnable, { items: [{ itemId: 1, quantity: 2 }] });
  const goods = await approve(await ask('NON_RETURNABLE', { party: 'Demo Customer', returnDueAt: null, items: [item('Sample boxes', 12)] }));
  const scrap = await approve(await ask('SCRAP_SELLING', { reasonId: reason('SCRAP_SELLING', 'Scrap sale'), category: 'Metal scrap', buyer: 'Demo Buyer', vehicleNo: 'DEMO-4004', driverName: 'Demo Driver', items: [item('Steel offcuts', 1, { uom: 'kg', grossWeight: 120.5, tareWeight: 20.5, rate: 85 })] }));
  const shipment = await approve(await ask('SHIPMENT', { reasonId: reason('SHIPMENT', 'Customer order'), shipmentType: 'DOMESTIC', shipmentNo: 'SH-DEMO-1', customer: 'Demo Hospital', destination: 'Kandy', deliveryNote: 'DN-DEMO-1', items: [item('Finished goods', 40, { cartons: 4 })] }));
  const visitor = await approve(await ask('VISITOR', { reasonId: reason('VISITOR', 'Meeting'), visitorName: 'Demo Visitor', hostEmployeeId: me.id, groupSize: 2 }, officer));
  const record = (await call(officer, 'post', '/guardroom', { gateId: gate, departmentId: departments.find((d) => d.code === 'PROD').id, reasonId: reason('TEMPORARY_GUARDROOM'), person: 'Demo Courier', direction: 'IN', remarks: 'Parcel for the office' })).id;
  for (const purpose of ['Courier', 'Meeting at the supplier']) await ask('EMPLOYEE', { reasonId: reason('EMPLOYEE', 'Temporary exit'), purpose });
  const guest = await open(browser);
  await guest.request.post('/api/v1/auth/register', { data: { employeeNo: 'E2001', fullName: 'Demo New Person', phone: '0770000000', google: false, password: 'DemoPassword#2026' }, headers: { Origin: base } });

  const signin = async (p: Page, language: string) => { await p.goto('/login'); if (language === 'si') await p.getByRole('button', { name: 'සිං' }).click(); await p.locator('.login input').first().waitFor(); };
  await shot(guest, 'authentication/desktop-login', '', () => signin(guest, 'en'));
  await shot(guest, 'authentication/password-reset', '', () => guest.getByRole('button', { name: 'Forgot password?' }).click());
  await shot(guest, 'authentication/create-account', '/register');
  await shot(guest, 'authentication/sinhala-login', '', () => signin(guest, 'si'));
  const phone = await open(browser, undefined, PHONE);
  await shot(phone, 'authentication/mobile-login', '', () => signin(phone, 'en'));
  await shot(phone, 'authentication/mobile-login-form', '', () => phone.getByLabel('Password').scrollIntoViewIfNeeded().then(() => phone.mouse.wheel(0, 900)));

  for (const [who, name] of [['admin', 'super-admin'], ['hr', 'hr'], ['manager', 'manager'], ['executive', 'executive'], ['gm', 'general-manager'], ['employee', 'employee'], ['security', 'security']]) await shot(user.get(who)!, `dashboards/${name}-dashboard`, '/');

  await shot(emp, 'gate-passes/gate-pass-selection', '/passes/new');
  for (const [type, name] of [['EMPLOYEE', 'employee'], ['RETURNABLE', 'returnable'], ['NON_RETURNABLE', 'non-returnable'], ['SCRAP_SELLING', 'scrap-selling'], ['SHIPMENT', 'shipment'], ['VISITOR', 'visitor']]) await shot(emp, `gate-passes/${name}-form`, `/passes/new?type=${type}`);
  for (const [owner, name] of [['Company Vehicle', 'company'], ['Hired Vehicle', 'hired']]) await shot(emp, `gate-passes/${name}-vehicle-form`, '/passes/new?type=VEHICLE', () => emp.getByText(owner, { exact: true }).click());
  await shot(officer, 'gate-passes/temporary-guardroom-form', '/passes/new?type=TEMPORARY_GUARDROOM');
  await shot(emp, 'gate-passes/qr-gate-pass', `/passes/${ready}`);
  await shot(emp, 'gate-passes/vehicle-total-distance', `/passes/${done}`);
  for (const [id, name] of [[returnable, 'returnable-partial-return'], [goods, 'non-returnable'], [scrap, 'scrap-selling'], [shipment, 'shipment']] as const) await shot(emp, `gate-passes/${name}`, `/passes/${id}`);
  await shot(officer, 'gate-passes/visitor', `/passes/${visitor}`);
  await shot(officer, 'gate-passes/temporary-guardroom', `/passes/${record}`);
  await shot(emp, 'gate-passes/pass-list', '/passes');

  await shot(executive, 'approvals/pending-approvals', '/approvals');
  await shot(executive, 'approvals/approval-decision', '', async () => { await executive.getByRole('button', { name: 'Approve' }).first().click(); await executive.getByRole('dialog').waitFor(); });

  const atGate = async (p: Page) => {
    await p.goto('/gate');
    const choice = p.getByRole('combobox').first();
    if ((await choice.inputValue()) === '') await choice.selectOption({ index: 1 });
  };
  const find = async (p: Page, by: string, value: string, pick = true) => {
    await atGate(p);
    await p.locator('.methods label').filter({ hasText: by }).click();
    const box = p.locator('.main input.input:not([type=radio])').last();
    await box.fill(value); await box.press('Enter');
    const go = p.getByRole('listitem').filter({ hasText: pick ? await number(pickId) : '' }).getByRole('button').first();
    if (pick) { await go.click(); await p.locator('.verdict').waitFor(); } else await p.getByRole('listitem').filter({ hasText: /[A-Z]{3}-\d{4}/ }).first().waitFor();
  };
  let pickId = ready;
  await shot(officer, 'guardroom/qr-scanner', '', () => atGate(officer));
  await shot(officer, 'guardroom/employee-number', '', () => find(officer, 'Employee Number', 'E1005', false));
  await shot(officer, 'guardroom/vehicle-number', '', () => find(officer, 'Vehicle Registration Number', 'DEMO-3003', false));
  pickId = waiting;
  await shot(officer, 'guardroom/start-meter-reading', '', async () => find(officer, 'Gate Pass Reference Number', await number(waiting)));
  pickId = hired;
  await shot(officer, 'guardroom/end-meter-reading', '', async () => { await find(officer, 'Gate Pass Reference Number', await number(hired)); await officer.getByLabel('End Meter Reading').fill('82180'); });
  pickId = ready;
  await shot(officer, 'guardroom/pass-reference', '', async () => find(officer, 'Gate Pass Reference Number', await number(ready)));
  await shot(officer, 'guardroom/live-monitor', '/monitor');

  await shot(admin, 'settings/admin-settings', '/settings');
  for (const name of ['Gate pass types', 'Notification texts', 'System health']) await shot(admin, `settings/${name.toLowerCase().replaceAll(' ', '-')}`, '', () => admin.locator('.side-tabs').getByRole('button', { name }).click());
  for (const [path, name] of [['/users', 'users-and-roles'], ['/workflows', 'approval-workflows'], ['/departments', 'departments'], ['/gates', 'gates'], ['/vehicles', 'vehicles'], ['/limits', 'gate-pass-limits'], ['/audit', 'audit-log']]) await shot(admin, `settings/${name}`, path);
  await shot(admin, 'settings/roles-and-permissions', '/users', () => admin.getByRole('tab', { name: 'Roles' }).click());
  await shot(hr, 'settings/employees', '/employees'); await shot(hr, 'settings/new-accounts', '/registrations');
  await shot(emp, 'profiles/my-profile', '/profile');
  await shot(manager, 'reports/movements', '/reports');
  for (const [key, name] of [['vehicles', 'vehicle-mileage'], ['returnable-passes', 'returnable-items'], ['shipments', 'shipments']]) await shot(manager, `reports/${name}`, '/reports', async () => { await manager.getByLabel('Report', { exact: true }).selectOption(key); await manager.waitForTimeout(800); });
  await shot(manager, 'reports/notifications', '/notifications');
  await shot(emp, 'documentation/user-guide-english', '/guide');

  const small = await open(browser, 'employee', PHONE), boss = await open(browser, 'executive', PHONE), guard = await open(browser, 'security', PHONE), tablet = await open(browser, 'security', TABLET);
  await shot(small, 'mobile/employee-dashboard', '/'); await shot(small, 'mobile/gate-pass-form', '/passes/new?type=EMPLOYEE'); await shot(small, 'mobile/qr-gate-pass', `/passes/${ready}`);
  await shot(boss, 'mobile/approvals', '/approvals'); pickId = ready;
  await shot(guard, 'mobile/security-verification', '', async () => { await find(guard, 'Gate Pass Reference Number', await number(ready)); await guard.locator('.verdict').scrollIntoViewIfNeeded(); });
  await shot(tablet, 'mobile/tablet-security', '', () => atGate(tablet));

  // The user guide has its own smaller pictures, in both languages.
  for (const l of ['en', 'si']) {
    const [a, b, c, out] = [await open(browser, 'employee', GUIDE, l), await open(browser, 'executive', GUIDE, l), await open(browser, 'security', GUIDE, l), await open(browser, undefined, GUIDE)];
    const keep = (p: Page, n: string) => save(p, `docs/images/${l}-${n}.webp`);
    await signin(out, l); await keep(out, 'signin');
    await a.goto('/'); await keep(a, 'home'); await a.goto('/passes/new'); await keep(a, 'types');
    await a.goto('/passes/new?type=EMPLOYEE'); await a.locator('textarea').first().fill(l === 'en' ? 'Collect documents from the bank' : 'බැංකුවෙන් ලේඛන ගැනීමට'); await a.evaluate(() => scrollTo(0, 0)); await keep(a, 'form');
    await a.goto(`/passes/${ready}`); await keep(a, 'pass');
    await b.goto('/approvals'); await keep(b, 'approvals');
    await find(c, l === 'en' ? 'Gate Pass Reference Number' : 'ගේට් පාස් යොමු අංකය', await number(ready)); await keep(c, 'gate');
    if (l === 'si') { await a.setViewportSize(LAPTOP); await shot(a, 'localization/sinhala-dashboard', '/'); await shot(a, 'localization/sinhala-gate-pass-form', '/passes/new?type=VEHICLE'); await shot(a, 'documentation/user-guide-sinhala', '/guide'); }
  }
  for (const u of ['employee', 'executive', 'security']) await open(browser, u);
  expect(missing).toEqual([]);
});
