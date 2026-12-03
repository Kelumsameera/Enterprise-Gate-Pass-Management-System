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
