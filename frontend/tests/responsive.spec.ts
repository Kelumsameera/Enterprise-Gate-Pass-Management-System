// Every page and its windows on phones and tablets, in English and Sinhala: nothing sticks out, is covered or is too small to tap.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { translate, type Language } from '../../shared/i18n.ts';
import { layoutFaults, touchFaults } from './layout.ts';

const base = `http://localhost:${process.env.TEST_WEB_PORT ?? '3100'}`;
const SIZES = [[320, 640], [360, 780], [390, 844], [768, 1024], [1024, 768], [667, 375], [844, 390]] as const;
/** Windows are checked on the smallest phone, an ordinary phone lying down, and a tablet. */
const SMALL = [[320, 640], [390, 844], [667, 375], [768, 1024]] as const;
/** Names start with "Dev": the language tests know them as data, in whatever order the files run. */
const LONG = 'Dev note: collect calibration certificates, spare parts and signed customs documents from the regional distribution office';

async function open(browser: Browser, user: string | null, lang: Language) {
  const page = await (await browser.newContext({ baseURL: base, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, timezoneId: 'Asia/Colombo' })).newPage();
  await page.context().addCookies([{ name: 'gpms-lang', value: lang, url: base }]);
  if (!user) return page;
  expect((await page.request.post('/api/v1/auth/login', { data: { username: user, password: 'DevPassword#2026' }, headers: { Origin: base } })).ok()).toBe(true);
  await page.request.put('/api/v1/auth/language', { data: { language: lang }, headers: await headers(page) });
  return page;
}
const headers = async (p: Page) => ({ 'X-CSRF-Token': (await (await p.request.get('/api/v1/auth/me')).json()).data.csrfToken, Origin: base });
async function call(p: Page, method: 'get' | 'post', path: string, data?: object) {
  const r = await p.request[method]('/api/v1' + path, { data, headers: method === 'post' ? await headers(p) : undefined }), text = await r.text();
  if (!r.ok()) throw new Error(`${path}: ${text}`);
  return text ? JSON.parse(text).data : null;
}
async function settle(page: Page) {
  await expect(page.locator('h1').first()).toBeVisible();
  await expect(page.locator('main .spin, dialog .spin, .skeleton')).toHaveCount(0);
  await page.waitForTimeout(250);
}
async function check(page: Page, what: string, problems: string[], sizes: readonly (readonly [number, number])[] = SIZES) {
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 40))));
    // The menu slides away when a tablet is turned; what matters is where it ends.
    await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished)));
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${what.replace(/\W+/g, '-')}-${width}.png` });
    for (const s of [...await layoutFaults(page), ...await touchFaults(page, width)]) problems.push(`${what} ${width}x${height}: ${s}`);
  }
}

const ids: Record<string, number> = {}, numbers: Record<string, string> = {};
/** Passes of every kind, with the long names and purposes real people write. */
test.beforeAll(async ({ browser }) => {
  // Pages other files left open each hold a live connection, and WebKit allows only a few to one address.
  for (const c of browser.contexts()) await c.close();
  const [emp, boss, manager, gm, officer] = await Promise.all(['employee', 'executive', 'manager', 'gm', 'security'].map((u) => open(browser, u, 'en')));
  const reasons: any[] = await call(emp, 'get', '/reasons'), gate = (await call(officer, 'get', '/gates')).find((g: any) => g.code === 'MAIN').id, [me] = await call(emp, 'get', '/employees/lookup?q=E1005');
  const departments: any[] = await call(emp, 'get', '/departments');
  const reason = (type: string) => reasons.find((r) => r.passType === type).id, soon = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
  const ask = async (type: string, over: object = {}, who = emp) => {
    const { id } = await call(who, 'post', '/passes', { type, reasonId: reason(type), purpose: LONG, startsAt: soon(5), returnDueAt: soon(180), responsibleEmployeeId: me.id, ...over });
    await call(who, 'post', `/passes/${id}/submit`);
    return id as number;
  };
  const approve = async (id: number) => {
    for (let n = 0; n < 4; n++) for (const p of [boss, manager, gm, emp]) for (const a of await call(p, 'get', '/approvals?pageSize=50')) if (a.passId === id) await call(p, 'post', `/approvals/${a.id}/decision`, { decision: 'APPROVE' });
    return id;
  };
  const move = async (passId: number, extra: object) => call(officer, 'post', '/gate/movements', { verificationId: (await call(officer, 'post', '/gate/verify', { gateId: gate, passId, lookup: 'PASS_REFERENCE' })).verificationId, identityChecked: true, ...extra });
  const items = [{ code: 'HYD-PUMP-00045-B', description: 'Hydraulic pump with pressure gauge and mounting bracket', quantity: 5, uom: 'pcs' }, { code: 'M-2', description: 'Mould', quantity: 2, uom: 'pcs' }];
  ids.ready = await approve(await ask('EMPLOYEE'));
  ids.vehicle = await approve(await ask('VEHICLE', { ownership: 'HIRED_VEHICLE', hiringCompany: 'Dev Transport and Logistics Services', vehicleNo: `WP-${Date.now() % 100000}`, vehicleType: 'Van', trip: 'RETURNS', driverName: 'Dev Driver', destination: 'Colombo' }));
  await move(ids.vehicle, { reading: 45250 });
  ids.goods = await approve(await ask('RETURNABLE', { party: 'Dev Engineering', returnDueAt: soon(2880), items }));
  const sent = (await call(emp, 'get', `/passes/${ids.goods}`)).items;
  await move(ids.goods, { items: sent.map((i: any) => ({ itemId: i.id, quantity: i.quantity })) });
  ids.waiting = await ask('EMPLOYEE');
  ids.scrap = await ask('SCRAP_SELLING', { category: 'Metal scrap', buyer: 'Dev Buyer', vehicleNo: 'DEMO-4004', driverName: 'Dev Driver', returnDueAt: null, items: [{ code: 'S-1', description: 'Steel offcuts', uom: 'kg', grossWeight: 120.5, tareWeight: 20.5, rate: 85 }] });
  ids.draft = (await call(emp, 'post', '/passes', { type: 'RETURNABLE', reasonId: reason('RETURNABLE'), purpose: LONG, startsAt: soon(5), returnDueAt: soon(180), responsibleEmployeeId: me.id, party: 'Dev Engineering', items })).id;
  ids.record = (await call(officer, 'post', '/guardroom', { gateId: gate, departmentId: departments.find((d) => d.code === 'PROD').id, reasonId: reason('TEMPORARY_GUARDROOM'), person: 'Dev Courier', direction: 'IN', remarks: LONG })).id;
  await call(officer, 'post', '/incidents', { title: 'Dev report of an unknown vehicle waiting', description: LONG, severity: 'HIGH', gateId: gate, passNo: null });
  await (await open(browser, null, 'en')).request.post('/api/v1/auth/register', { data: { employeeNo: `E${Date.now() % 100000}`, fullName: 'Dev New Person', phone: '0770000000', google: false, password: 'DemoPassword#2026' }, headers: { Origin: base } });
  for (const k of ['ready', 'vehicle', 'goods', 'waiting']) numbers[k] = (await call(emp, 'get', `/passes/${ids[k]}`)).passNo;
  for (const p of [emp, boss, manager, gm, officer]) await p.context().close();
});

/** Requests left waiting would push those of the next browser off the first page of the approver's list. */
test.afterAll(async ({ browser }) => {
  const emp = await open(browser, 'employee', 'en');
  for (const id of [ids.waiting, ids.scrap, ids.ready]) if (id) await call(emp, 'post', `/passes/${id}/cancel`, { reason: LONG, comment: LONG });
  await emp.context().close();
});

/** The pages of each role. A page several roles see is listed where it shows the most; what differs is listed again. */
const PAGES: Record<string, string[]> = {
  admin: ['/', '/users', '/workflows', '/settings', '/audit', '/gates', '/departments', '/vehicles', '/incidents', '/profile', '/nowhere'],
  hr: ['/', '/employees', '/registrations', '/limits', '/monitor', '/passes'],
  manager: ['/', '/reports', '/profile', '/approvals'],
  gm: ['/', '/approvals'],
  executive: ['/', '/approvals', '/passes/:waiting'],
  security: ['/', '/gate', '/monitor', '/incidents', '/passes/new', '/passes/new?type=TEMPORARY_GUARDROOM', '/passes/new?type=VISITOR', '/passes/:record'],
  employee: ['/', '/passes', '/calendar', '/passes/new', ...['EMPLOYEE', 'VEHICLE', 'RETURNABLE', 'SCRAP_SELLING', 'SHIPMENT', 'VISITOR'].map((k) => '/passes/new?type=' + k), '/passes/:ready', '/passes/:vehicle', '/passes/:goods', '/passes/:scrap', '/passes/:draft/edit', '/notifications', '/profile', '/guide'],
};
for (const lang of ['en', 'si'] as const) {
  const T = (s: string) => translate(lang, s);
  test(`phone layout: signing in and registering, ${lang}`, async ({ browser }) => {
    const page = await open(browser, null, lang), problems: string[] = [];
    for (const path of ['/login', '/register', '/set-password']) { await page.goto(path); await expect(page.locator('form')).toBeVisible(); await settle(page); await check(page, `${lang} ${path}`, problems); }
    await page.goto('/login'); await page.getByRole('button', { name: T('Forgot password?') }).click(); await check(page, `${lang} forgot password`, problems);
    await page.context().close();
    expect(problems).toEqual([]);
  });
  for (const [user, paths] of Object.entries(PAGES)) test(`phone layout: ${user}, ${lang}`, async ({ browser }) => {
    test.setTimeout(400_000);
    const page = await open(browser, user, lang), problems: string[] = [];
    for (const path of paths) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(path.replace(/:(\w+)/, (_, k) => String(ids[k])));
      await settle(page);
      await check(page, `${lang} ${user} ${path}`, problems);
      await crawl(page, lang, `${lang} ${user} ${path}`, problems);
    }
    await page.context().close();
    expect(problems).toEqual([]);
  });
}
/** Buttons that change data, print, download or leave the page. All others are pressed, to see the window or part they open. */
const LEAVE = ['Clear all', 'Mark all read', 'Export', 'Print', 'Excel', 'Check integrity', 'Duplicate as draft', 'Turn on', 'Turn off', 'Set up', 'Disconnect', 'Connect Google account', 'Change password', 'Delegate', 'Sign out', 'Previous', 'Next', 'Add item',
  'Save draft', 'Submit request', 'Save and inform', 'Save changes', 'Save', 'Cancel', 'Remove', 'Refresh', 'Send me a test email', 'Add a photo', 'Change logo', 'Download PDF', 'Try again', 'Start again', 'Continue'];
async function crawl(page: Page, lang: Language, what: string, problems: string[]) {
  const done = new Set(['PDF', 'CSV', 'EN', 'සිං', '', ...LEAVE.map((s) => translate(lang, s))]), buttons = page.locator('main :is(button.btn, [role=tab], .side-tabs button):visible');
  await page.setViewportSize({ width: 390, height: 844 });
  for (let i = 0; i < await buttons.count(); i++) {
    const b = buttons.nth(i), text = ((await b.textContent()) ?? '').trim();
    if (done.has(text) || await b.isDisabled()) continue;
    done.add(text);
    const part = await b.evaluate((e) => e.matches('[role=tab], .side-tabs button'));
    await b.click();
    await page.waitForTimeout(100);
    const dialog = page.locator('dialog[open]');
    if (part || await dialog.count()) { await settle(page); await check(page, `${what} [${text}]`, problems, SMALL); }
    while (await dialog.count()) { await page.keyboard.press('Escape'); await page.waitForTimeout(50); }
    await page.setViewportSize({ width: 390, height: 844 });
  }
}

for (const lang of ['en', 'si'] as const) test(`phone layout: menus and the gate screen in use, ${lang}`, async ({ browser }) => {
  test.setTimeout(200_000);
  const T = (s: string) => translate(lang, s), problems: string[] = [], phone = { width: 390, height: 844 };
  const boss = await open(browser, 'executive', lang);
  await boss.goto('/'); await settle(boss);
  await boss.getByRole('button', { name: T('Toggle menu') }).click(); await boss.waitForTimeout(250); await check(boss, `${lang} menu`, problems, SMALL.filter(([w]) => w <= 860));
  await boss.reload(); await settle(boss);
  await boss.locator('header .account').click(); await check(boss, `${lang} account menu`, problems);
  // A tap beside the menu closes it, also in Safari, where a tapped button gets no focus.
  await boss.locator('h1').first().tap(); await expect(boss.locator('.pop')).toHaveCount(0);
  await boss.locator('header [data-tip]').first().click(); await settle(boss); await check(boss, `${lang} notifications`, problems);

  const page = await open(browser, 'security', lang), result = page.locator('.verdict');
  await page.goto('/gate'); await settle(page);
  await page.locator('.gate-row select').selectOption({ index: 1 });
  await check(page, `${lang} gate, ready to scan`, problems);
  const find = async (text: string) => { await page.setViewportSize(phone); await page.locator('.methods label').nth(3).click(); await page.locator('.find input').fill(text); await page.locator('.find .btn').click(); };
  await find('NOTHING'); await expect(page.locator('.gate .alert')).toBeVisible(); await check(page, `${lang} gate, nothing found`, problems);
  for (const id of ['ready', 'vehicle', 'goods', 'waiting']) {
    await find(numbers[id]);
    await expect(page.locator('.found li')).toHaveCount(1); await check(page, `${lang} gate, found ${id}`, problems);
    await page.setViewportSize(phone);
    if (id === 'waiting') continue;
    await page.locator('.found .btn').click();
    await expect(result).toBeVisible(); await page.waitForTimeout(200);
    // The answer has to be seen without scrolling, and so does the button that records it.
    await expect(result).toBeInViewport({ ratio: 1 }); await expect(page.locator('.decide-gate .btn').first()).toBeInViewport({ ratio: 1 });
    await check(page, `${lang} gate, verified ${id}`, problems);
  }
  await page.setViewportSize(phone);
  await page.locator('.gate-more .btn').first().click(); await page.waitForTimeout(300); await check(page, `${lang} gate, full screen`, problems, [[320, 640], [390, 844], [768, 1024]]);
  await boss.context().close(); await page.context().close();
  expect(problems).toEqual([]);
});

for (const lang of ['en', 'si'] as const) test(`phone layout: the calendar opens a day and moves between months, ${lang}`, async ({ browser }) => {
  const page = await open(browser, 'employee', lang), T = (s: string) => translate(lang, s), today = page.locator('.cal-day[aria-current=date]');
  await page.goto('/calendar'); await settle(page);
  await expect(today).toHaveAttribute('aria-pressed', 'true');
  await expect(today.locator('.cal-sum')).toBeVisible();
  await expect(page.locator('.cal-list .cal-link').first()).toBeVisible(); // a busy day has more pages
  const title = page.locator('.cal-head h2'), month = await title.textContent();
  await page.getByRole('button', { name: T('Next month') }).tap(); await expect(title).not.toHaveText(month!);
  await expect(page.locator('.cal-day[aria-pressed=true] .cal-no')).toHaveText('1');
  await page.getByRole('button', { name: T('Previous month') }).tap(); await expect(title).toHaveText(month!);
  await page.getByRole('button', { name: T('Today'), exact: true }).tap(); await expect(today).toHaveAttribute('aria-pressed', 'true');
  await page.context().close();
});

for (const lang of ['en', 'si'] as const) test(`phone layout: the buttons of a request stay above the tab bar, ${lang}`, async ({ browser }) => {
  const page = await open(browser, 'employee', lang), send = page.locator('.actions.sticky .btn.primary');
  await page.goto('/passes/new?type=EMPLOYEE'); await settle(page);
  for (const [width, height] of [[320, 640], [390, 844]]) for (const end of [false, true]) {
    await page.setViewportSize({ width, height });
    await page.evaluate((end) => scrollTo({ top: end ? document.body.scrollHeight : 0, behavior: 'instant' }), end);
    const b = (await send.boundingBox())!, bar = (await page.locator('.tabbar').boundingBox())!;
    expect(b.y + b.height).toBeLessThanOrEqual(bar.y);
    expect(b.y).toBeGreaterThan(height * 0.6); // near the thumb
  }
  await page.context().close();
});
