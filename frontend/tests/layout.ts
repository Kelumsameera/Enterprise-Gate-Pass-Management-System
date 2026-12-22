import type { Page } from '@playwright/test';

/** Faults people can see: empty space below the page, sideways scrolling, neighbours on top of each other, text outside its box. */
export const layoutFaults = (page: Page) => page.evaluate(() => {
  const found = new Set<string>(), name = (e: Element) => `${e.tagName.toLowerCase()}.${e.className} "${e.textContent!.trim().slice(0, 40)}"`;
  const doc = document.documentElement, main = document.querySelector('main');
  if (doc.scrollWidth > innerWidth + 1) found.add('scrolls sideways');
  if (main && doc.scrollHeight > Math.max(innerHeight, main.getBoundingClientRect().bottom + scrollY) + 2) found.add(`${doc.scrollHeight}px tall, content ends at ${Math.round(main.getBoundingClientRect().bottom + scrollY)}px`);
  const free = (e: Element) => /absolute|fixed|sticky/.test(getComputedStyle(e).position);
  for (const parent of document.querySelectorAll('main *, dialog[open] *, aside *, header.top *')) {
    if (parent.closest('svg, .sr, .path, select, .slip-stub, .who')) continue;
    const kids = [...parent.children].filter((e) => !e.matches('.sr, option, br') && !free(e)).map((e) => [e, e.getBoundingClientRect()] as const).filter(([, r]) => r.width > 1 && r.height > 1);
    for (let i = 1; i < kids.length; i++) {
      const [a, r] = kids[i - 1], [b, s] = kids[i];
      if (getComputedStyle(a).display !== 'inline' && Math.min(r.right, s.right) - Math.max(r.left, s.left) > 3 && Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 3) found.add(`${name(a)} overlaps ${name(b)}`);
    }
    // Text wider than the button, badge, cell or panel around it.
    const box = parent.closest('.btn, .badge, .flow, .stats > *, .quick a, .types a, .side a, .panel, .checks, dialog');
    for (const n of parent.childNodes) if (n.nodeType === 3 && n.textContent!.trim() && box && !parent.closest('.tablebox, .tabs, .side-tabs, .logo, .tip, .narrow, legend')) {
      const range = document.createRange(); range.selectNodeContents(n);
      const t = range.getBoundingClientRect(), b = box.getBoundingClientRect();
      if (t.width > 1 && (t.right > b.right + 2 || t.left < b.left - 2)) found.add(`${name(parent)} is cut off by ${name(box)}`);
    }
  }
  return [...found];
});

/**
 * What makes a page hard to use with a finger, at the width the test asked for. A phone browser widens its own window when
 * something sticks out, so the real width has to be given here.
 */
export const touchFaults = (page: Page, width: number) => page.evaluate(async (width) => {
  const found = new Set<string>(), name = (e: Element) => `${e.tagName.toLowerCase()}.${e.className} "${(e.getAttribute('aria-label') ?? e.textContent!).trim().slice(0, 40)}"`;
  const dialog = [...document.querySelectorAll('dialog[open]')].at(-1), area: Element = dialog ?? document.body;
  const css = (e: Element) => getComputedStyle(e);
  /** Kept for screen readers only, for example the heading of a table that is shown as cards. */
  const hidden = (e: Element) => { const head = e.closest('thead'); return !!head && css(head).position === 'absolute'; };
  const seen = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && e.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true }) && !e.closest('details:not([open]) > :not(summary)') && !e.closest('.sr, .skip') && !hidden(e); };
  /** The nearest box that people can move sideways, for example a wide table. */
  const slides = (e: Element | null): Element | null => !e || e === document.body ? null : /auto|scroll/.test(css(e).overflowX) && e.scrollWidth > e.clientWidth + 1 ? e : slides(e.parentElement);
  if (document.documentElement.scrollWidth > width + 1) found.add(`the page is ${document.documentElement.scrollWidth}px wide`);
  if (dialog && dialog.scrollWidth > dialog.clientWidth + 1) found.add(`the window scrolls sideways: ${name(dialog)}`);
  for (const e of area.querySelectorAll('*')) {
    if (e.closest('svg') || !seen(e) || e.closest('.side') && !document.querySelector('.shell.open')) continue;
    const r = e.getBoundingClientRect();
    if ((r.right > width + 1 || r.left < -1) && !slides(e.parentElement)) found.add(`sticks out of the screen: ${name(e)}`);
  }
  for (const e of area.querySelectorAll('input, select, textarea')) if (seen(e) && !/checkbox|radio|color|file/.test((e as HTMLInputElement).type) && parseFloat(css(e).fontSize) < 16) found.add(`makes an iPhone zoom in: ${name(e)}`);
  // Links inside a sentence or a list of facts follow the text; everything that stands alone needs the size of a finger.
  for (const e of area.querySelectorAll('button, a[href], select, textarea, input:not([type=radio], [type=file]), .seg label, label.btn, label.check, summary')) {
    if (!seen(e) || (e.matches('input[type=checkbox]') && e.closest('label')) || (e.closest('.side') && !document.querySelector('.shell.open'))) continue;
    if (!dialog && document.querySelector('.shell.open') && !e.closest('.side')) continue;
    if (e.matches('.linkish') || (e.matches('a:not(.btn)') && css(e).display === 'inline')) continue;
    const r = e.getBoundingClientRect(), box = e.closest('.iconed') && e.matches('button') ? e.parentElement!.getBoundingClientRect() : r;
    if (Math.round(box.height) < (e.matches('label.check, summary') ? 36 : 40) || Math.round(r.width) < 36) found.add(`too small for a finger (${Math.round(r.width)} x ${Math.round(r.height)}): ${name(e)}`);
  }
  // Every control can be brought to a place where nothing lies on top of it.
  const place = scrollY;
  const top = dialog ? 'dialog[open] ' : document.querySelector('.shell.open') ? '.side ' : document.querySelector('.pop') ? '.pop ' : ':is(main, header.top, .tabbar) ';
  for (const e of document.querySelectorAll(top + ':is(a[href], button, .input)')) {
    if ((dialog && !dialog.contains(e)) || !seen(e) || (e as HTMLButtonElement).disabled) continue;
    e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = e.getClientRects()[0], hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || !(e.contains(hit) || hit.contains(e) && !hit.matches('body, html') || (hit as HTMLElement).closest('label')?.contains(e))) found.add(`is covered by ${hit ? name(hit) : 'nothing on the screen'}: ${name(e)}`);
  }
  scrollTo({ top: place, behavior: 'instant' });
  return [...found];
}, width);
