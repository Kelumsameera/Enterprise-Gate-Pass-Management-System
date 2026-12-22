import AxeBuilder from '@axe-core/playwright';
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';
import jsqrModule from 'jsqr';
import { PNG } from 'pngjs';
import { writeFileSync } from 'node:fs';
import { layoutFaults } from './layout.ts';

const base = `http://localhost:${process.env.TEST_WEB_PORT ?? '3100'}`;

const jsQR = jsqrModule as unknown as typeof jsqrModule.default;
const open = new Map<string, Page>();
async function as(browser: Browser, username: string) {
  const known = open.get(username);
  if (known) return known;
  const page = await (await browser.newContext(test.info().project.use as object)).newPage();
  // WebKit reports same-site requests cancelled by a page change this way.
  page.on('pageerror', (e) => { if (!(browser.browserType().name() === 'webkit' && /localhost:\d+\S* due to access control checks\.$/.test(e.message))) throw e; });
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security|hydrat/i.test(m.text())) throw new Error(m.text()); });
  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill('DevPassword#2026');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('header.top')).toBeVisible();
  // These tests read English. The language tests of an earlier browser leave the accounts in Sinhala.
  // The server is asked, because the page changes its language only after it has opened.
  const me = (await (await page.request.get('/api/v1/auth/me')).json()).data;
  if (me.user.language === 'si') {
    const csrf = me.csrfToken;
    await page.request.put('/api/v1/auth/language', { data: { language: 'en' }, headers: { 'X-CSRF-Token': csrf, Origin: base } });
    await page.reload();
  }
  await expect(page.getByRole('heading', { level: 1, name: /Hello/ })).toBeVisible();
  open.set(username, page);
  return page;
}
// WebKit shares six connections between all its windows, and every signed-in page keeps one open for live updates.
test.afterEach(async ({ browserName }) => {
  if (browserName !== 'webkit') return;
  for (const p of open.values()) await p.context().close();
  open.clear();
});
async function approve(page: Page, passNo: string) {
  await page.goto('/approvals');
  await page.getByRole('row', { name: new RegExp(passNo) }).getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText(`${passNo} approved.`)).toBeVisible();
}

async function menu(page: Page) {
  // On small screens the navigation is behind the menu button.
  const link = page.getByRole('link', { name: 'Gate passes', exact: true });
  if (!(await link.isVisible()) || (await link.boundingBox())!.x < 0) await page.getByRole('button', { name: 'Toggle menu' }).click();
}
async function readQr(page: Page, passNo: string) {
  const img = page.getByAltText(`QR code for ${passNo}`);
  await expect(img).toBeVisible({ timeout: 10_000 });
  await expect(img).toHaveAttribute('src', /^data:/);
  const png = PNG.sync.read(Buffer.from((await img.getAttribute('src'))!.split(',')[1], 'base64'));
  return { png, code: jsQR(new Uint8ClampedArray(png.data), png.width, png.height)!.data };
}
async function issuePass(browser: Browser, purpose: string) {
  const employee = await as(browser, 'employee');
  await employee.goto('/passes/new');
  await employee.getByRole('main').getByRole('link', { name: /Employee Gate Pass/ }).click();
  await employee.getByText('Official', { exact: true }).click();
  await employee.getByLabel('Reason').selectOption('Temporary exit');
  await employee.getByLabel('Purpose').fill(purpose);
  await employee.getByRole('button', { name: 'Submit request' }).click();
  // The form names the approvers too, so only the number shows that the request went in.
  await expect(employee.getByRole('heading', { level: 1 })).toContainText('EMP-');
  const passNo = (await employee.getByRole('heading', { level: 1 }).textContent())!;
  await approve(await as(browser, 'executive'), passNo);
  await approve(await as(browser, 'manager'), passNo);
  // Live update: the employee's open page shows the QR without a reload.
  return { passNo, ...(await readQr(employee, passNo)) };
}

test('request, approve, scan out and back in', async ({ browser }) => {
  console.log(`${test.info().project.name}: ${browser.browserType().name()} ${browser.version()}`);
  const { code } = await issuePass(browser, 'Collect documents from the bank');
  expect(code).toMatch(/^GPMS1:[\w-]{43}$/);

  const gate = await as(browser, 'security');
  await gate.goto('/gate');
  await gate.getByRole('combobox', { name: 'Gate' }).selectOption('Main Gate');
  for (const move of ['exit', 'entry']) {
    await gate.getByLabel('Scan with a handheld scanner').fill(code);
    await gate.keyboard.press('Enter');
    await expect(gate.getByText(move === 'exit' ? 'Movement Authorized: Exit' : 'Movement Authorized: Entry')).toBeVisible();
    await gate.getByRole('button', { name: new RegExp(`Record ${move}`, 'i') }).click();
    await expect(gate.getByText(new RegExp(`${move} recorded`, 'i')).last()).toBeVisible();
  }
  await gate.getByLabel('Scan with a handheld scanner').fill(code);
  await gate.keyboard.press('Enter');
  await expect(gate.getByText(/This pass has already been used\./)).toBeVisible();
});

test('a handheld scan is never lost and never confirms another person', async ({ browser }) => {
  const first = await issuePass(browser, 'First'), second = await issuePass(browser, 'Second');
  const gate = await as(browser, 'security');
  await gate.goto('/gate');
  await gate.getByRole('combobox', { name: 'Gate' }).selectOption('Main Gate');
  // Focus is on a button, as after a click. The scanner types and presses Enter.
  await gate.getByRole('button', { name: 'Shift summary' }).focus();
  await gate.keyboard.type(first.code);
  await gate.keyboard.press('Enter');
  await expect(gate.getByText(first.passNo).first()).toBeVisible();
  // The next person scans while the officer is still typing a note for the first.
  await gate.getByLabel('Note').fill('late');
  await gate.getByLabel('Note').focus();
  await gate.keyboard.type(second.code);
  await gate.keyboard.press('Enter');
  await expect(gate.locator('.verdict')).toContainText(second.passNo);
  await gate.goto('/monitor');
  await gate.getByRole('tab', { name: 'Recent movements' }).click();
  await expect(gate.getByRole('link', { name: first.passNo })).toHaveCount(0);
});

test('camera reads a code (simulated camera)', async ({ browser }) => {
  test.skip(test.info().project.name !== 'chrome', 'only Chromium can play a file as a camera');
  const { png, passNo } = await issuePass(browser, 'Camera');
  // A still 640 x 480 video of the QR code in the format Chromium accepts.
  const W = 640, H = 480, y = Buffer.alloc(W * H, 255), off = { x: (W - 400) / 2, y: 40 };
  for (let j = 0; j < 400; j++) for (let i = 0; i < 400; i++)
    y[(j + off.y) * W + i + off.x] = png.data[(Math.floor((j * png.height) / 400) * png.width + Math.floor((i * png.width) / 400)) * 4];
  const file = test.info().outputPath('camera.y4m'), frame = Buffer.concat([Buffer.from('FRAME\n'), y, Buffer.alloc((W * H) / 2, 128)]);
  writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F30:1 Ip A1:1 C420\n`), frame, frame, frame]));
  const own = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${file}`] });
  const page = await (await own.newContext({ baseURL: base })).newPage();
  await page.goto('/login');
  await page.getByLabel('Username').fill('security');
  await page.getByLabel('Password').fill('DevPassword#2026');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Hello/ })).toBeVisible();
  await page.goto('/gate');
  await page.getByRole('combobox', { name: 'Gate' }).selectOption('Main Gate');
  await page.getByRole('button', { name: 'Use camera' }).click();
  await expect(page.locator('.verdict')).toContainText(passNo);
  await own.close();
});

test('blocked camera and lost connection are explained, and never allow passage', async ({ browser }) => {
  const gate = await as(browser, 'security');
  await gate.goto('/gate');
  const hasCameraApi = await gate.evaluate(() => {
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('', 'NotAllowedError'));
    return !!navigator.mediaDevices;
  });
  await gate.getByRole('combobox', { name: 'Gate' }).selectOption('Main Gate');
  await gate.getByRole('button', { name: 'Use camera' }).click();
  await expect(gate.getByText(hasCameraApi ? 'Camera access is blocked' : 'only works over a secure')).toBeVisible();
  await gate.route('**/gate/verify', (r) => r.abort());
  await gate.getByLabel('Scan with a handheld scanner').fill('GPMS1:x');
  await gate.keyboard.press('Enter');
  await expect(gate.getByText('Do not allow passage').first()).toBeVisible();
  await expect(gate.getByRole('button', { name: /^Record/ })).toHaveCount(0);
  await gate.unroute('**/gate/verify');
});

test('credentials cannot be sent before the page is ready', async ({ browser }) => {
  const page = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
  for (const path of ['/login', '/set-password']) {
    await page.goto(base + path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('form, input')).toHaveCount(0);
  }
});

test('keyboard, menu, dialog, theme and sign-in redirect', async ({ browser }) => {
  const page = await as(browser, 'admin');
  await page.goto('/');
  await menu(page);
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Data retention' }).click();
  await page.getByRole('button', { name: 'Add legal hold' }).click();
  await expect(page.getByRole('dialog', { name: 'Add legal hold' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const before = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.getByRole('button', { name: 'Light or dark mode' }).click();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).not.toBe(before);
  await page.goto('/reports');
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Excel' }).click()]);
  expect(file.suggestedFilename()).toBe('gpms-movements.xlsx');
  // A crafted link must not send people to another site after sign-in.
  const fresh = await (await browser.newContext({ baseURL: base })).newPage();
  await fresh.goto('/login?next=' + encodeURIComponent(base + '//example.invalid/'));
  await fresh.getByLabel('Username').fill('hr');
  await fresh.getByLabel('Password').fill('DevPassword#2026');
  await fresh.getByRole('button', { name: 'Sign in', exact: true }).click();
  await fresh.waitForURL((u) => !u.pathname.startsWith('/login'));
  expect(new URL(fresh.url()).host).toBe(new URL(base).host);
});

test('visitor registered at the gate, approved by the host, checked in by lookup', async ({ browser }) => {
  const visitor = `Visitor ${test.info().project.name} ${test.info().repeatEachIndex}`;
  const gate = await as(browser, 'security');
  await gate.goto('/passes/new?type=VISITOR');
  await gate.getByLabel('Visitor name').fill(visitor);
  await expect(gate.getByRole('combobox', { name: 'Person to meet' })).not.toHaveValue(''); // the officer, until another is chosen
  await gate.getByRole('combobox', { name: 'Person to meet' }).fill('E1005');
  await gate.getByRole('listbox', { name: 'Person to meet' }).getByRole('option').first().click();
  await gate.getByLabel('Reason').selectOption('Meeting');
  await gate.getByLabel('Purpose').fill('Courier');
  await gate.getByRole('button', { name: 'Submit request' }).click();
  await expect(gate.getByRole('heading', { level: 1 })).toContainText('VIS-');
  const passNo = (await gate.getByRole('heading', { level: 1 }).textContent())!;
  await approve(await as(browser, 'employee'), passNo);
  await gate.goto('/gate');
  await gate.getByRole('combobox', { name: 'Gate' }).selectOption('Main Gate');
  await gate.getByText('Visitor name', { exact: true }).click();
  await gate.getByRole('textbox', { name: 'Visitor name' }).fill(visitor);
  await gate.getByRole('button', { name: 'Find pass' }).click();
  await gate.getByRole('listitem').filter({ hasText: passNo }).getByRole('button', { name: 'Verify' }).click();
  await gate.getByLabel('Visitor badge number').fill('V-07');
  await gate.getByLabel(/I checked this person/).check();
  await gate.getByRole('button', { name: 'Record Entry' }).click();
  await expect(gate.getByText(/Entry recorded/).first()).toBeVisible(); // leaving earlier would cancel the request
  await gate.goto('/monitor');
  await gate.getByRole('button', { name: 'Visitors inside' }).click();
  await expect(gate.getByRole('cell', { name: new RegExp(visitor) })).toContainText('V-07');
});

test('returnable goods request with items and a document', async ({ browser }) => {
  const page = await as(browser, 'employee');
  await page.goto('/passes/new');
  await page.getByRole('main').getByRole('link', { name: /^Returnable Gate Pass/ }).click();
  await page.getByLabel('Receiving person or company').fill('ABC Engineering');
  await page.getByText('Leaving the factory').click();
  await page.getByLabel('Reason').selectOption('External repair');
  await page.getByLabel('Purpose').fill('Mould repair');
  await page.getByLabel('Item code').fill('M-100');
  await page.getByLabel('Description').fill('Injection mould');
  await page.getByLabel('Quantity').fill('2');
  await page.getByLabel('Unit').selectOption('pcs');
  await page.getByLabel('Add files').setInputFiles({ name: 'note.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 note') });
  await page.getByRole('button', { name: 'Submit request' }).click();
  await expect(page.getByRole('link', { name: 'note.pdf' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Injection mould' })).toBeVisible();
});

const PAGES: Record<string, string[]> = {
  admin: ['/', '/vehicles', '/users', '/workflows', '/settings', '/audit', '/gates', '/departments', '/incidents', '/reports', '/profile'],
  hr: ['/', '/employees', '/passes', '/monitor', '/notifications'],
  manager: ['/', '/reports', '/approvals', '/limits', '/profile'],
  gm: ['/', '/approvals', '/passes'],
  employee: ['/', '/passes/new', '/passes/new?type=SCRAP_SELLING', '/passes/new?type=VEHICLE', '/passes', '/calendar', '/guide', '/profile'],
  security: ['/', '/gate', '/monitor', '/passes/new?type=TEMPORARY_GUARDROOM', '/passes/new?type=VISITOR'],
};
for (const [user, paths] of Object.entries(PAGES))
  test(`${user} pages: no errors, WCAG A/AA, no sideways scrolling on a phone`, async ({ browser }) => {
    test.setTimeout(240_000); // every page in two themes and four widths
    const page = await as(browser, user);
    const problems: string[] = [];
    for (const path of paths)
      for (const theme of ['light', 'dark']) {
        await page.setViewportSize({ width: 1366, height: 820 });
        await page.goto(path);
        await page.evaluate((t) => localStorage.setItem('gpms-theme', t), theme);
        await page.reload();
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await page.waitForLoadState('load');
        if (path === '/settings') await page.getByRole('button', { name: theme === 'dark' ? 'Data retention' : 'Gate pass types' }).click();
        await page.waitForTimeout(350);
        const name = `${user}${path.replace(/\W+/g, '-')}`;
        await page.screenshot({ path: `test-results/shots/${name}-${theme}.png` });
        const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
        problems.push(...axe.violations.map((v) => `${path} ${theme} ${v.id}: ${v.nodes[0].html.slice(0, 160)} (${v.nodes[0].any[0]?.message ?? ''})`));
        if (await page.getByText(/Try again|could not be displayed/).count()) problems.push(`${path} shows an error`);
        problems.push(...(await layoutFaults(page)).map((s) => `${path}: ${s}`));
        for (const width of [360, 390, 430]) {
          await page.setViewportSize({ width, height: 800 });
          await page.waitForTimeout(300);
          if (theme === 'light' && width === 390) await page.screenshot({ path: `test-results/shots/${name}-phone.png` });
          problems.push(...(await layoutFaults(page)).map((s) => `${path} ${width}px: ${s}`));
        }
        // A bar that stays in place covers whatever happens to be behind it; the page scrolls, so that is not a small target.
        await page.evaluate(() => document.querySelectorAll<HTMLElement>('.sticky, .tabbar').forEach((e) => { e.style.position = 'static'; }));
        const contrast = await new AxeBuilder({ page }).withRules(['color-contrast', 'target-size']).analyze();
        problems.push(...contrast.violations.map((v) => `${path} ${theme} phone ${v.id}: ${v.nodes[0].html.slice(0, 160)} (${v.nodes[0].any[0]?.message ?? ''})`));
      }
    await page.evaluate(() => localStorage.removeItem('gpms-theme'));
    expect(problems).toEqual([]);
  });

test('the role window keeps every permission readable', async ({ browser }) => {
  const page = await as(browser, 'admin');
  await page.goto('/users');
  await page.getByRole('tab', { name: 'Roles' }).click();
  await page.getByRole('row').filter({ hasText: 'Employee' }).getByRole('button').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.screenshot({ path: `test-results/shots/role-${width}.png` });
    expect(await layoutFaults(page)).toEqual([]);
  }
});

test('a request shows who will approve it, and warns when a step has nobody', async ({ browser }) => {
  const page = await as(browser, 'employee'), panel = page.locator('section, .panel').filter({ has: page.getByRole('heading', { name: 'Who will approve' }) }).last();
  await page.goto('/passes/new?type=RETURNABLE');
  await expect(panel.getByRole('listitem')).toHaveCount(3);
  await expect(panel.getByRole('listitem').last()).toContainText('Dev General Manager');
  // Only the answer is changed here; the rule itself is tested against the real API in approval-route.test.ts.
  await page.route('**/api/v1/approval-route*', async (r) => { const a = await r.fetch(), body = await a.json(); body.data.steps.at(-1).people = []; await r.fulfill({ response: a, json: body }); });
  await page.reload();
  await expect(panel.getByRole('listitem').last()).toContainText('Nobody available');
  await expect(panel.getByText(/cannot be submitted yet/)).toBeVisible();
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/shots/route-${test.info().project.name}.png` });
  expect(await layoutFaults(page)).toEqual([]);
  await page.unroute('**/api/v1/approval-route*');
});

test('select a person and give a permission', async ({ browser }) => {
  const page = await as(browser, 'admin'), box = page.getByRole('checkbox', { name: 'View reports', exact: true });
  const find = async () => {
    await page.goto('/users');
    await page.getByRole('tab', { name: 'Give permissions' }).click();
    await page.getByLabel('Find a person').fill('executive2');
    await expect(page.locator('.list > li')).toHaveCount(1);
    await page.getByRole('button', { name: 'Select', exact: true }).click();
  };
  await find();
  await expect(page.getByRole('checkbox', { name: /^Approve or reject assigned requests/ })).toBeDisabled();
  const on = await box.isChecked();
  await box.setChecked(!on);
  expect(await layoutFaults(page)).toEqual([]);
  await page.screenshot({ path: 'test-results/shots/access.png', fullPage: true });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/^Permissions of .* saved\.$/)).toBeVisible();
  await find();
  expect(await box.isChecked()).toBe(!on);
});

test('an approver reviews a request beside the list and sends it back; the requester corrects it', async ({ browser }) => {
  const page = await as(browser, 'employee'), boss = await as(browser, 'executive');
  await page.goto('/passes/new?type=EMPLOYEE');
  await page.getByText('Official', { exact: true }).click();
  await page.getByLabel('Reason').selectOption('Temporary exit');
  await page.getByLabel('Purpose').fill('Courier');
  await page.getByRole('button', { name: 'Submit request' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('EMP-');
  const passNo = (await page.getByRole('heading', { level: 1 }).textContent())!;
  await boss.goto('/approvals');
  await boss.getByLabel('Search', { exact: true }).fill(passNo);
  await boss.getByRole('row', { name: new RegExp(passNo) }).getByRole('button', { name: 'Review' }).click();
  const drawer = boss.getByRole('dialog', { name: passNo });
  await expect(drawer).toContainText('Courier');
  expect(await layoutFaults(boss)).toEqual([]);
  await drawer.getByRole('button', { name: 'Send back' }).click();
  const ask = boss.getByRole('dialog', { name: `Send back ${passNo}?` });
  await ask.getByLabel('What has to be corrected').fill('Say where you are going');
  await ask.getByRole('button', { name: 'Send back' }).click();
  await expect(boss.getByText(`${passNo} sent back for correction.`)).toBeVisible();
  await expect(boss.getByRole('row', { name: new RegExp(passNo) })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Say where you are going').first()).toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Purpose').fill('Courier to the bank');
  await page.getByRole('button', { name: 'Submit request' }).click();
  await expect(page.getByText('Round 2').first()).toBeVisible();
  await approve(boss, passNo);
});

test('the approver sees earlier passes before deciding', async ({ browser }) => {
  const first = await issuePass(browser, 'Courier'), page = await as(browser, 'employee'), boss = await as(browser, 'executive');
  await page.goto('/passes/new?type=EMPLOYEE');
  await page.getByText('Official', { exact: true }).click();
  await page.getByLabel('Reason').selectOption('Temporary exit');
  await page.getByLabel('Purpose').fill('Courier again');
  await page.getByRole('button', { name: 'Submit request' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('EMP-');
  const passNo = (await page.getByRole('heading', { level: 1 }).textContent())!;
  await boss.goto('/approvals');
  await boss.getByRole('row', { name: new RegExp(passNo) }).getByRole('button', { name: 'Approve' }).click();
  await expect(boss.getByRole('dialog')).toContainText(first.passNo);
  expect(await layoutFaults(boss)).toEqual([]);
  await boss.screenshot({ path: 'test-results/shots/earlier.png' });
  await boss.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await boss.getByRole('link', { name: passNo }).click();
  await expect(boss.getByRole('link', { name: first.passNo })).toBeVisible();
  await boss.screenshot({ path: 'test-results/shots/earlier-page.png' });
  await boss.goto('/passes');
  await boss.getByRole('combobox', { name: 'Employee' }).fill('E1005');
  await boss.getByRole('listbox', { name: 'Employee' }).getByRole('option').first().click();
  await expect(boss).toHaveURL(/employeeId=/);
  await expect(boss.getByRole('link', { name: passNo })).toBeVisible();
  await boss.screenshot({ path: 'test-results/shots/earlier-list.png' });
});

test('HR limits the passes of one department', async ({ browser }) => {
  const hr = await as(browser, 'hr'), page = await as(browser, 'employee2');
  const set = async (n: string) => {
    await hr.goto('/limits');
    await hr.getByRole('row', { name: /Warehouse/ }).getByRole('button', { name: 'Change' }).click();
    await hr.getByLabel('Each month').fill(n);
    await hr.screenshot({ path: 'test-results/shots/limits.png' });
    expect(await layoutFaults(hr)).toEqual([]);
    await hr.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(hr.getByText('Limit saved.')).toBeVisible();
  };
  await set('0');
  await page.goto('/passes/new?type=EMPLOYEE');
  await expect(page.getByText(/^This month: \d+ of 0 gate passes used$/)).toBeVisible();
  await page.getByText('Official', { exact: true }).click();
  await page.getByLabel('Reason').selectOption('Temporary exit');
  await page.getByLabel('Purpose').fill('Courier');
  await page.getByRole('button', { name: 'Submit request' }).click();
  await expect(page.getByText(/^This department allows 0 gate passes a month/)).toBeVisible();
  await page.screenshot({ path: 'test-results/shots/limit-full.png' });
  await set('');
});

test('opening notifications lowers the number, and they can be cleared', async ({ browser }) => {
  const page = await as(browser, 'employee'), bell = page.getByRole('button', { name: /^Notifications/ });
  await page.goto('/passes/new?type=EMPLOYEE');
  await page.getByLabel('Purpose').fill('Courier');
  await page.getByText('Official', { exact: true }).click();
  await page.getByLabel('Reason').selectOption({ index: 2 });
  await page.getByRole('button', { name: 'Submit request' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('EMP-');
  const passNo = (await page.getByRole('heading', { level: 1 }).textContent())!;
  await expect.poll(async () => (await page.request.get('/api/v1/notifications')).text(), { timeout: 20_000 }).toContain(passNo);
  await page.reload();
  await expect(bell).toHaveAccessibleName(/, \d+ unread/);
  const count = async () => Number(/\d+/.exec((await bell.getAttribute('aria-label')) ?? '')?.[0] ?? 0), before = await count();
  await bell.click();
  await expect(page.locator('.pop .badge').first()).toBeVisible();
  await expect.poll(count).toBe(Math.max(0, before - 8));
  await page.screenshot({ path: 'test-results/shots/notifications.png' });
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.getByText('No notifications yet.')).toBeVisible();
  await expect(page.getByText('Notifications cleared')).toBeVisible();
  await page.screenshot({ path: 'test-results/shots/notifications-cleared.png' });
  await page.reload();
  await expect(bell).toHaveAccessibleName('Notifications');
});

/** Creates a request, gets it approved by everyone in the workflow, and returns its number. */
async function approved(browser: Browser, page: Page, executive = true) {
  await page.getByRole('button', { name: 'Submit request' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/^[A-Z]{3}-\d{4}-\d{6}$/);
  const passNo = (await page.getByRole('heading', { level: 1 }).textContent())!;
  if (executive) await approve(await as(browser, 'executive'), passNo);
  await approve(await as(browser, 'manager'), passNo);
  if (/^(RET|NRT|SCP|SHP)/.test(passNo)) await approve(await as(browser, 'gm'), passNo);
  return passNo;
}
async function lookup(gate: Page, by: string, value: string) {
  await gate.goto('/gate');
  await gate.getByRole('combobox', { name: 'Gate' }).selectOption('Main Gate');
  await gate.getByText(by, { exact: true }).click();
  await gate.getByRole('textbox', { name: by }).fill(value);
  await gate.keyboard.press('Enter');
}

for (const owner of ['Company Vehicle', 'Hired Vehicle'])
  test(`${owner}: found by its number plate, both readings, distance calculated`, async ({ browser }) => {
    const page = await as(browser, 'employee'), gate = await as(browser, 'security'), plate = `WP ${owner[0]}${test.info().project.name.slice(0, 3).toUpperCase()}-${1000 + test.info().retry}`;
    await page.goto('/passes/new?type=VEHICLE');
    await page.getByText(owner, { exact: true }).click();
    await page.getByLabel('Vehicle registration number').fill(plate);
    await page.getByLabel('Vehicle type').selectOption('Van');
    if (owner === 'Hired Vehicle') { await page.getByText('Leaves and comes back').click(); await page.getByLabel('Vehicle owner or hiring company').fill('Lanka Transport'); }
    await page.getByLabel('Driver name').fill('K. Silva');
    await page.getByLabel('Destination').fill('Colombo port');
    await page.getByLabel('Reason').selectOption('Delivery');
    await page.getByLabel('Journey Purpose').fill('Deliver documents');
    const passNo = await approved(browser, page);
    // The plate is typed in another way than it was registered.
    await lookup(gate, 'Vehicle Registration Number', plate.toLowerCase().replace(' ', ''));
    await gate.getByRole('listitem').filter({ hasText: passNo }).getByRole('button', { name: 'Verify' }).click();
    await gate.getByLabel(/I checked the number plate/).check();
    await gate.getByLabel('Start Meter Reading').fill('1200.5');
    await gate.getByRole('button', { name: 'Confirm Journey Start' }).click();
    await expect(gate.getByText(/Exit recorded/)).toBeVisible();
    await lookup(gate, 'Gate Pass Reference Number', passNo);
    await gate.getByRole('listitem').filter({ hasText: passNo }).getByRole('button', { name: 'Verify' }).click();
    await gate.getByLabel(/I checked the number plate/).check();
    await gate.getByLabel('End Meter Reading').fill('1100');
    await gate.getByRole('button', { name: 'Confirm Journey Completion' }).click();
    await expect(gate.getByText(/km travelled/)).toHaveCount(0);
    await gate.getByLabel('End Meter Reading').fill('1250');
    await expect(gate.locator('.road')).toContainText('49.5');
    await gate.getByRole('button', { name: 'Confirm Journey Completion' }).click();
    await expect(gate.getByText(/49.5 km travelled/)).toBeVisible();
    await page.reload();
    await expect(page.locator('.road')).toContainText('49.5');
  });

test('an employee without a phone is found by employee number; approval is still required', async ({ browser }) => {
  const employee = await as(browser, 'employee'), gate = await as(browser, 'security');
  await employee.goto('/passes/new?type=EMPLOYEE');
  await employee.getByText('Official', { exact: true }).click();
  await employee.getByLabel('Reason').selectOption('Temporary exit');
  await employee.getByLabel('Purpose').fill('Without phone');
  await employee.getByRole('button', { name: 'Submit request' }).click();
  await expect(employee.getByRole('heading', { level: 1 })).toContainText('EMP-');
  const passNo = (await employee.getByRole('heading', { level: 1 }).textContent())!;
  await lookup(gate, 'Employee Number', ' e1005 ');
  const row = gate.getByRole('listitem').filter({ hasText: passNo });
  await expect(row).toContainText('Pending Approval');
  await expect(row).toContainText('Movement Not Authorized');
  await expect(row.getByRole('button')).toHaveCount(0);
  await approve(await as(browser, 'executive'), passNo);
  await approve(await as(browser, 'manager'), passNo);
  await lookup(gate, 'Employee Number', 'E1005');
  await row.getByRole('button', { name: 'Verify' }).click();
  await gate.getByRole('button', { name: 'Record Exit' }).click();
  await expect(gate.getByText(/Exit recorded/)).toHaveCount(0);
  await gate.getByLabel(/I checked this person/).check();
  await gate.getByRole('button', { name: 'Record Exit' }).click();
  await expect(gate.getByText(/Exit recorded/)).toBeVisible();
  await lookup(gate, 'Gate Pass Reference Number', 'EMP-2020-999999');
  await expect(gate.getByText('No Matching Gate Pass')).toBeVisible();
});

test('a guardroom record informs people and asks nobody to approve', async ({ browser }) => {
  const gate = await as(browser, 'security'), manager = await as(browser, 'manager'), person = 'Courier ' + test.info().project.name;
  await gate.goto('/passes/new?type=TEMPORARY_GUARDROOM');
  await expect(gate.getByText('Notification Only').first()).toBeVisible();
  await gate.getByLabel("Person's name").fill(person);
  await gate.getByText('Coming in', { exact: true }).click();
  await gate.getByRole('combobox', { name: 'Gate' }).selectOption('Main Gate');
  await gate.getByLabel('Department').selectOption({ index: 1 });
  await gate.getByRole('combobox', { name: 'Reason' }).selectOption({ index: 1 });
  await gate.getByRole('button', { name: 'Save and inform' }).click();
  await expect(gate.getByRole('heading', { level: 1 })).toContainText('TGP-');
  await expect(gate.getByText('People informed')).toBeVisible();
  await expect(gate.getByRole('heading', { name: 'Approvals' })).toHaveCount(0);
  await expect(gate.getByAltText(/QR code/)).toHaveCount(0);
  await manager.goto('/approvals');
  await expect(manager.getByText(person)).toHaveCount(0);
});

test('profile: photo, name and account menu', async ({ browser }) => {
  const page = await as(browser, 'executive2');
  await page.goto('/');
  await page.getByRole('button', { name: /^My account/ }).click();
  await page.getByRole('link', { name: 'My Profile' }).click();
  await page.getByLabel('Choose a photo').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: PNG.sync.write(new PNG({ width: 40, height: 40 })) });
  await page.getByRole('button', { name: 'Save photo' }).click();
  await expect(page.getByText('Photo saved.')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('Photo removed.')).toBeVisible();
  await page.getByLabel('Phone').fill(`077 123 ${1000 + test.info().workerIndex}`);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Profile saved.')).toBeVisible();
});

for (const google of [false, true])
  test(`a new person registers ${google ? 'with Google' : 'with a password'}, HR approves, and they sign in`, async ({ browser }, info) => {
    // Every browser starts with an empty database, but a repeated run does not.
    const no = `R${google ? 'G' : 'P'}${Date.now() % 1_000_000}`, hr = await as(browser, 'hr'), errors: string[] = [];
    const added = await hr.evaluate(async (employeeNo) => {
      const get = async (p: string) => (await (await fetch('/api/v1' + p)).json()).data, { csrfToken } = await get('/auth/me'), [d] = await get('/departments');
      return (await fetch('/api/v1/employees', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify({ employeeNo, fullName: 'Dev New Person', departmentId: d.id }) })).status;
    }, no);
    expect(added).toBe(200);
    const page = await (await browser.newContext(info.project.use as object)).newPage();
    page.on('console', (m) => { if (/Content Security|hydrat/i.test(m.text())) errors.push(m.text()); });
    await page.route('https://accounts.google.com/**', async (r) => {
      const q = new URL(r.request().url()).searchParams;
      await r.fulfill({ contentType: 'text/html', body: `<a href="${q.get('redirect_uri')}?state=${q.get('state')}&code=${encodeURIComponent(q.get('nonce') + '|' + no)}">Saman</a>` });
    });
    await page.goto('/login');
    await page.screenshot({ path: 'test-results/shots/login.png' });
    await page.getByRole('link', { name: 'Create an account' }).click();
    if (google) {
      await page.getByRole('button', { name: 'Use my Google account' }).click();
      await page.getByRole('link', { name: 'Saman' }).click();
      await expect(page.getByText(`${no}@example.test`)).toBeVisible();
      await expect(page.getByLabel('Full name')).toHaveValue('Dev New Person');
    } else {
      await page.getByLabel('Full name').fill('Dev New Person');
      await page.getByLabel('Password', { exact: true }).fill('Registered#2026');
      await page.getByLabel('Repeat password').fill('Registered#2026');
    }
    await page.getByLabel('Employee Number').fill(no);
    await page.getByLabel('Phone').fill('077 123 4567');
    await page.screenshot({ path: `test-results/shots/register-${google}.png`, fullPage: true });
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
    expect(await layoutFaults(page)).toEqual([]);
    await page.getByRole('button', { name: 'Send request' }).click();
    const reference = (await page.locator('.big-no').textContent())!;

    await hr.goto('/registrations');
    await hr.getByRole('row', { name: new RegExp(reference) }).getByRole('button', { name: 'Approve' }).click();
    const box = hr.getByRole('dialog');
    await expect(box.getByText(reference)).toBeVisible();
    await hr.screenshot({ path: 'test-results/shots/registrations.png' });
    expect(await layoutFaults(hr)).toEqual([]);
    await box.getByRole('button', { name: 'Approve' }).click();
    await expect(hr.getByText('Dev New Person can sign in now.').first()).toBeVisible();

    await page.goto('/login');
    if (google) {
      await page.getByRole('button', { name: 'Sign in with Google' }).click();
      await page.getByRole('link', { name: 'Saman' }).click();
    } else {
      await page.getByLabel('Username').fill(no);
      await page.getByLabel('Password').fill('Registered#2026');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    }
    await expect(page.getByRole('heading', { level: 1, name: /Hello/ })).toBeVisible();
    await page.goto('/profile');
    await page.waitForTimeout(500);
    await page.screenshot({ path: `test-results/shots/profile-google-${google}.png` });
    expect(await layoutFaults(page)).toEqual([]);
    expect(errors).toEqual([]);
    await page.context().close();
  });

test('going back to a list shows it at once while it is refreshed, and the next person never sees it', async ({ browser }) => {
  await issuePass(browser, 'Courier'); // so the manager's list is never empty
  for (const who of ['manager', 'security2']) await as(browser, who); // puts both accounts in English
  const context = await browser.newContext(test.info().project.use as object), page = await context.newPage();
  const signIn = async (who: string) => {
    await page.getByLabel('Username').fill(who);
    await page.getByLabel('Password').fill('DevPassword#2026');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('header.top')).toBeVisible();
  };
  const open = async (path: string) => { await page.evaluate((p) => { const a = document.querySelector<HTMLAnchorElement>(`a[href="${p}"]`)!; a.click(); }, path); };
  const heading = page.getByRole('heading', { level: 1, name: 'Gate passes' }), row = page.getByRole('row', { name: /EMP-/ }).first();
  await page.goto('/login');
  await signIn('manager');
  await open('/passes');
  await expect(heading).toBeVisible();
  await expect(row).toBeVisible();
  await open('/');
  await expect(page.getByRole('heading', { level: 1, name: /Hello/ })).toBeVisible();

  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  await page.route(/\/api\/v1\/passes(\?|$)/, async (r) => { await held; await r.continue(); });
  await open('/passes');
  await expect(heading).toBeVisible();
  await expect(row).toBeVisible(); // the server has not answered yet
  await page.evaluate(() => fetch('/api/v1/auth/me').then((r) => r.json()).then((m) => fetch('/api/v1/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': m.data.csrfToken } })).then(() => window.dispatchEvent(new Event('gpms-signed-out'))));
  await expect(page.getByLabel('Username')).toBeVisible();
  await signIn('security2'); // returns to the page that was open: the list, still waiting for the server
  await expect(heading).toBeVisible();
  await expect(row).toHaveCount(0);
  release();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await context.close();
});

test('settings: search, cancel, save with a reason', async ({ browser }) => {
  const page = await as(browser, 'admin');
  await page.goto('/settings');
  await page.getByLabel('Search settings').fill('inactivity');
  const field = page.getByLabel('Sign out after inactivity (minutes)'), before = await field.inputValue();
  await field.fill('45');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(field).toHaveValue(before);
  await field.fill(before === '61' ? '62' : '61');
  await page.getByLabel('Reason for the change').fill('Browser test');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
});

test('an answer that breaks off is an error, not an empty answer', async ({ browser }) => {
  const page = await as(browser, 'employee'), cut = { status: 200, contentType: 'application/json', body: '{"data":[' };
  await page.route(/\/api\/v1\/(saved|calendar)\?/, (r) => r.fulfill(cut));
  // The form works without its unfinished answers. An error in the page itself would fail this test, see as().
  const broken = page.waitForResponse('**/api/v1/saved?*');
  await page.goto('/passes/new?type=EMPLOYEE');
  await (await broken).finished();
  await expect(page.getByLabel('Purpose')).toBeEditable();
  await page.goto('/calendar');
  await expect(page.getByText('The server cannot be reached. Check the network connection.').first()).toBeVisible();
  await page.unrouteAll(); // the next tests use this page too
});

test('an unfinished request is kept, offered again, and can become a template', async ({ browser }) => {
  const page = await as(browser, 'employee'), name = 'Courier ' + test.info().project.name, purpose = page.getByLabel('Purpose');
  const kept = page.getByText(/^Saved automatically/), banner = page.getByText(/^You have an unfinished request/);
  // A repeated run may have left something behind.
  await page.evaluate(async () => { const get = async (p: string) => (await (await fetch('/api/v1' + p)).json()).data, { csrfToken } = await get('/auth/me');
    for (const x of await get('/saved?kind=DRAFT&type=RETURNABLE')) await fetch('/api/v1/saved/' + x.id, { method: 'DELETE', headers: { 'x-csrf-token': csrfToken } }); });
  await page.goto('/passes/new?type=RETURNABLE');
  await page.waitForLoadState('networkidle');
  await purpose.fill('Courier to the workshop');
  await page.getByLabel('Receiving person or company').fill('Courier');
  await expect(kept).toBeVisible();
  expect(await layoutFaults(page)).toEqual([]);

  // Closed without saving: the dashboard says so and leads back.
  await page.goto('/');
  const next = page.locator('section.panel', { hasText: 'What to do next' });
  await expect(next).toContainText('did not finish it');
  expect(await layoutFaults(page)).toEqual([]);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
  await page.screenshot({ path: `test-results/shots/next-steps-${test.info().project.name}.png` });
  await next.getByRole('link', { name: 'Continue' }).click();
  await expect(banner).toBeVisible();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(purpose).toHaveValue('Courier to the workshop');
  await expect(page.getByLabel('Receiving person or company')).toHaveValue('Courier');

  await page.getByRole('button', { name: 'Save as a template' }).click();
  await page.getByRole('dialog').getByLabel('Name of the template').fill(name);
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Template saved.')).toBeVisible();

  await page.goto('/passes/new?type=RETURNABLE');
  await expect(banner).toBeVisible();
  await purpose.fill('Courier');
  await expect(page.getByText(/^Your answers are not saved yet\. Choose/)).toBeVisible();
  await purpose.fill('');
  await page.getByRole('button', { name: 'Start again' }).click();
  await expect(banner).toHaveCount(0);
  await expect(purpose).toHaveValue('');
  await page.getByLabel('Start from a template').selectOption(name);
  await expect(purpose).toHaveValue('Courier to the workshop');
  await expect(kept).toBeVisible();
  await page.getByRole('button', { name: 'Delete this template' }).click();
  await expect(page.getByText('Template deleted.')).toBeVisible();

  // Saving the draft forgets the unfinished copy.
  await page.getByLabel('Reason').selectOption({ index: 1 });
  await page.getByText('Leaving the factory', { exact: true }).click();
  await page.getByLabel('Item code').first().fill('C-1');
  await page.getByRole('textbox', { name: 'Description' }).first().fill('Courier box');
  await page.getByLabel('Quantity').first().fill('1');
  await page.getByLabel('Unit').first().selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('RET-');
  await page.getByRole('button', { name: 'Cancel pass' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel pass' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goto('/passes/new?type=RETURNABLE');
  await expect(purpose).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(banner).toHaveCount(0);
});

test('report filters are saved and opened again', async ({ browser }) => {
  const page = await as(browser, 'hr'), name = 'Courier ' + test.info().project.name;
  await page.goto('/reports');
  const report = page.getByLabel('Report', { exact: true }), period = page.getByLabel('Period');
  await report.selectOption('approval-turnaround');
  const answered = page.waitForResponse((r) => /\/reports\/approval-turnaround\?/.test(r.url()) && r.ok());
  await period.selectOption('month');
  await answered;
  await page.getByRole('button', { name: 'Save these filters' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill(name);
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Filters saved.')).toBeVisible();
  await page.reload();
  await expect(report).toHaveValue('movements');
  await page.getByLabel('My saved filters').selectOption(name);
  await expect(report).toHaveValue('approval-turnaround');
  await expect(period).toHaveValue('month');
  expect(await layoutFaults(page)).toEqual([]);
  await page.getByRole('button', { name: 'Delete saved filters' }).click();
  await expect(page.getByText('Saved filters deleted.')).toBeVisible();
});

test('messages on this device: turned on, shown by the service worker, and turned off', async ({ browser }) => {
  test.skip(!['chrome', 'edge', 'android-phone'].includes(test.info().project.name), 'only Chromium lets a test grant the permission and deliver a message');
  const context = await browser.newContext(test.info().project.use as object);
  await context.grantPermissions(['notifications'], { origin: base });
  // The browser maker's service is not called: the subscription is a stand-in, everything after it is real.
  await context.addInitScript(() => {
    const make = () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/browser-test', options: {}, unsubscribe: async () => { localStorage.removeItem('test-push'); return true; },
      getKey: (n: string) => { const b = new Uint8Array(n === 'auth' ? 16 : 65).fill(7); if (n !== 'auth') b[0] = 4; return b.buffer; } });
    PushManager.prototype.getSubscription = async () => (localStorage.getItem('test-push') ? make() : null) as any;
    PushManager.prototype.subscribe = async () => { localStorage.setItem('test-push', '1'); return make() as any; };
    Notification.requestPermission = async () => 'granted';
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
  });
  const page = await context.newPage(), problems: string[] = [];
  page.on('console', (m) => { if (/Content Security|service worker/i.test(m.text())) problems.push(m.text()); });
  await page.goto('/login');
  await page.getByLabel('Username').fill('employee2');
  await page.getByLabel('Password').fill('DevPassword#2026');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('header.top')).toBeVisible();
  await page.goto('/profile');
  const panel = page.locator('section.panel', { hasText: /Messages on this device|මෙම උපාංගයට පණිවිඩ/ }), button = panel.getByRole('button'), badge = panel.locator('.badge');
  await button.click();
  await expect(badge).toHaveClass(/ok/);
  const devices = async () => (await (await page.request.get('/api/v1/push')).json()).data.devices.length;
  expect(await devices()).toBe(1);
  await page.reload();
  await expect(badge).toHaveClass(/ok/);
  await page.screenshot({ path: 'test-results/shots/push.png' });

  // A browser without a screen does not list its notifications, so the worker's own call is recorded.
  const worker = context.serviceWorkers().find((w) => w.url().endsWith('/sw.js'))!;
  await worker.evaluate(() => { const w = self as any, show = w.registration.showNotification.bind(w.registration); w.shown = []; w.registration.showNotification = (title: string, o: any) => { w.shown.push([title, o.data.link]); return show(title, o); }; });
  const cdp = await context.newCDPSession(page), found = new Promise<string>((r) => cdp.on('ServiceWorker.workerRegistrationUpdated', (e: any) => { for (const x of e.registrations) if (x.scopeURL === base + '/') r(x.registrationId); }));
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.deliverPushMessage', { origin: base, registrationId: await found, data: JSON.stringify({ title: 'Courier message', link: '/passes', tag: '1' }) });
  await expect.poll(() => worker.evaluate(() => (self as any).shown)).toEqual([['Courier message', '/passes']]);

  await button.click();
  await expect(badge).not.toHaveClass(/ok/);
  expect(await devices()).toBe(0);
  expect(problems).toEqual([]);
  await context.close();
});
