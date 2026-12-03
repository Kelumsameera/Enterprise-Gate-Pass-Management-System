# Languages

The app is in English and Sinhala. This covers pages, errors, notifications, emails, PDF passes and reports.

> The Sinhala was written by the developer, using the terms the company supplied. A native reviewer should check it before real use.

## For users

Choose **EN** or **සිං** at the top of the page, or in the account menu on a phone. Forms keep what you typed. The choice follows your account to other devices.

## For administrators

Under **Settings > Language and reports**:

- the language for people who have not chosen one
- the usual language of report files. People can also choose it for each file
- your own words, such as job titles, one per line: `Storekeeper = ගබඩා භාරකරු`

Departments, gates, reasons and approval steps have their own Sinhala name. Numbers, dates and names look the same in both languages.

## For developers

English text is the key. Its Sinhala is in `shared/si.json`. Use `t()` while drawing a page, `say()` in event handlers and `tr()` in the API. Then run `npm run i18n:check`, which fails if any text has no Sinhala. The font is included, so nothing is loaded from outside.
