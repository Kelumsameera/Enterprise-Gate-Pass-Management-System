// Finds text people can see that has no Sinhala translation. Usage: npm run i18n:check   (--list prints what is missing as JSON)
import { globSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { PERMISSIONS, READY_WORKFLOWS, ROLES, SETTINGS } from '../backend/src/database/reference.ts';
import { ALL_TYPES, EVENT_TYPES, PASS_STATUSES, TYPE_NAMES, words } from '../shared/domain.ts';
import { FIELDS, ITEM_FIELDS } from '../shared/fields.ts';
import si from '../shared/si.json' with { type: 'json' };

const keys = new Map<string, string>(), add = (text: string, where: string) => { if (/[A-Za-z]{2}/.test(text) && !keys.has(text)) keys.set(text, where); };
const K = ts.SyntaxKind, text = (n: ts.Node) => (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text : null);
/** The literal itself, or both results of a condition. */
const literals = (n: ts.Node): string[] => (ts.isConditionalExpression(n) ? [...literals(n.whenTrue), ...literals(n.whenFalse)] : ts.isBinaryExpression(n) && n.operatorToken.kind === K.QuestionQuestionToken ? literals(n.right) : text(n) !== null ? [text(n)!] : []);

function scan(file: string, visit: (n: ts.Node) => void) {
  const walk = (n: ts.Node) => { visit(n); ts.forEachChild(n, walk); };
  walk(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
}
for (const f of globSync('frontend/src/**/*.{ts,tsx}')) scan(f, (n) => {
  if (ts.isCallExpression(n) && /^(t|say|mark)$/.test(n.expression.getText()) && n.arguments[0]) for (const s of literals(n.arguments[0])) add(s, f);
});
// The API has no marker for messages: every sentence counts, except documentation, logs and start-up errors.
const QUIET = /^(console\.\w+|log|Error|match|limit|new RegExp)$/;
for (const f of globSync('backend/src/{.,integrations,jobs,middleware,modules,services,utils,workflows}/*.ts')) scan(f, (n) => {
  if (ts.isCallExpression(n) && /^(tr|invalid|conflict|forbidden|notFound)$/.test(n.expression.getText()) && n.arguments[0]) for (const x of literals(n.arguments[0])) add(x, f);
  const s = text(n);
  if (!s || /^(Helvetica|Cache-|Content-Encoding|Success:|Error:|Gate Pass Management System API)/.test(s) || !/^([A-Z][a-z]+([ .,:'?-]|$)|A |\{\w+\} )/.test(s)) return;
  for (let p = n.parent, c = n; p; c = p, p = p.parent) {
    if (ts.isImportDeclaration(p) || ts.isTypeNode(p) || (ts.isPropertyAssignment(p) && (p.name === c || p.name.getText() === 'summary'))) return;
    if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && QUIET.test(p.expression.getText())) return;
  }
  add(s, f);
});
for (const s of [...ALL_TYPES, ...PASS_STATUSES, 'EMPLOYEE_NUMBER', 'VEHICLE_NUMBER', 'PASS_REFERENCE', 'VISITOR_NAME', 'GUARDROOM_RECORD', 'COMPANY_VEHICLE', 'HIRED_VEHICLE', 'DOMESTIC', 'EXPORT', ...EVENT_TYPES, 'IN', 'OUT', 'QR', 'MANUAL', 'PENDING', 'ACTIVE', 'INACTIVE', 'SUSPENDED', 'OPEN', 'RESOLVED', 'LOW', 'MEDIUM', 'HIGH', 'VOID', 'WAITING', 'SENT', 'FAILED', 'NOT_CONFIGURED']) add(words(s), 'codes');
for (const s of ALL_TYPES) add(`${words(s)} entry and exit records`, 'retention');
for (const s of [...ALL_TYPES, 'LOW', 'MEDIUM', 'HIGH']) add(s.toLowerCase(), 'notifications');
for (const s of Object.values(TYPE_NAMES)) add(s, 'types');
for (const f of [...Object.values(FIELDS), ...Object.values(ITEM_FIELDS)].flat()) { add(f.label, 'fields'); for (const [, label] of f.options ?? []) add(label, 'fields'); }
for (const k of ['vehicle_types', 'scrap_categories', 'units']) for (const s of (SETTINGS[`lists.${k}`] as string).split('\n')) add(s, 'lists');
for (const s of Object.values(PERMISSIONS)) add(s, 'permissions');
for (const [name] of READY_WORKFLOWS) add(name, 'workflows');
for (const r of ROLES) { add(r[1] as string, 'roles'); add(r[2] as string, 'roles'); }

const dictionary = si as Record<string, string>, holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
const missing = [...keys].filter(([k]) => !dictionary[k]), unused = Object.keys(dictionary).filter((k) => !keys.has(k)), broken = Object.keys(dictionary).filter((k) => holes(k) !== holes(dictionary[k]));
if (process.argv.includes('--list')) console.log(JSON.stringify(missing.map(([k]) => k), null, 1));
else {
  console.log(`${keys.size} texts, ${missing.length} without Sinhala, ${broken.length} with different placeholders, ${unused.length} translations no longer used.`);
  for (const [k, f] of missing) console.log(`Missing: ${k}   (${f})`);
  for (const k of broken) console.log(`Placeholders differ: ${k}`);
  for (const k of unused) console.log(`Unused: ${k}`);
}
process.exitCode = missing.length || broken.length ? 1 : 0;
