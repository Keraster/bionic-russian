'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {parse} = require('@formatjs/icu-messageformat-parser');
const {IntlMessageFormat} = require('intl-messageformat');
const base = path.resolve(__dirname, '..');
const {catalog, inlineCatalog} = require('../install.cjs');
const read = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const manifest = read(path.join(base, 'manifest.json'));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const app = process.env.BIONIC_APP_ROOT || path.join(process.env.LOCALAPPDATA, 'Programs/Bionic/resources/app');
const backups = process.env.BIONIC_BACKUP_ROOT || path.join(process.env.LOCALAPPDATA, 'BionicRussianPatch', manifest.version);
const names = Object.keys(manifest.originalHashes);
const originals = {};
const english = {};
for (const name of names) {
  const candidates = [path.join(backups, name), path.join(app, '.webpack-bionic/renderer', name)];
  const original = candidates.find(p => fs.existsSync(p) && hash(fs.readFileSync(p)) === manifest.originalHashes[name]);
  assert.ok(original, `Verified original file needed for QA: ${name}`);
  originals[name] = fs.readFileSync(original);
  const source = originals[name].toString('utf8');
  const cat = catalog(source);
  Object.assign(english, cat, inlineCatalog(source, cat));
}
const dir = path.join(base, 'translations');
const fixes = read(path.join(dir, 'fixes-r3.json'));
const translations = {...read(path.join(dir, 'bionic-messages.ru.json')), ...read(path.join(dir, 'additions-1.2.0.json')), ...fixes};
function refs(ast, out = {args: new Set(), tags: new Set(), select: [], plural: [], formats: []}) {
  for (const v of ast) {
    if ([1, 2, 3, 4, 5, 6].includes(v.type)) out.args.add(v.value);
    if ([2, 3, 4].includes(v.type)) out.formats.push(v);
    if (v.type === 8) {out.tags.add(v.value); refs(v.children, out);}
    if (v.options) {
      (v.type === 5 ? out.select : out.plural).push([v.value, Object.keys(v.options)]);
      Object.values(v.options).forEach(o => refs(o.value, out));
    }
  }
  return out;
}
let renderCount = 0;
for (const [id, source] of Object.entries(english)) {
  assert.ok(translations[id], `Missing translation: ${id}`);
  const target = typeof translations[id] === 'string' ? parse(translations[id]) : translations[id];
  const a = refs(source), b = refs(target);
  for (const field of ['args', 'tags']) assert.deepEqual([...b[field]].sort(), [...a[field]].sort(), `${id}: ${field}`);
  for (const [name, options] of a.select) {
    const matches = b.select.filter(s => s[0] === name);
    assert.ok(matches.some(s => options.every(o => s[1].includes(o))), `${id}: missing select branches for ${name}`);
  }
  for (const [name, options] of b.plural) assert.ok(['one', 'few', 'many', 'other'].every(o => options.includes(o)), `${id}: Russian plural forms for ${name}`);
  for (const format of a.formats) {
    const same = b.formats.some(f => JSON.stringify(f) === JSON.stringify(format));
    const numberInPlural = format.type === 2 && !format.style && b.plural.some(p => p[0] === format.value);
    assert.ok(same || numberInPlural, `${id}: lost number/date format for ${format.value}`);
  }
  const values = {};
  for (const name of b.args) values[name] = 1;
  for (const [name] of b.select) values[name] = 'other';
  for (const name of b.tags) values[name] = chunks => chunks.join('');
  for (const n of [0, 1, 2, 5, 21, 1.5]) {
    for (const [name] of b.plural) values[name] = n;
    new IntlMessageFormat(target, 'ru').format(values); renderCount++;
  }
  for (const [name, options] of b.select) for (const option of options) {
    new IntlMessageFormat(target, 'ru').format({...values, [name]: option}); renderCount++;
  }
}
const fmt = (id, values) => new IntlMessageFormat(translations[id], 'ru').format(values);
assert.equal(fmt('9zHkeQ'), 'Уточнение после текущего действия');
assert.equal(fmt('XXT7aU'), 'Передать уточнение после выполнения инструментов');
assert.equal(fmt('3DIBBM'), 'Отправить сообщение и прервать текущую работу');
assert.equal(fmt('63zjZm', {sessions: 2, entries: 21}), '2 сессии · 21 запись');
assert.equal(fmt('QvV8vT', {frequency: 'weekly', interval: 2}), 'Повтор: раз в 2 недели');
assert.equal(fmt('Z0TmBc', {seconds: 120, direction: 'before', unit: 'minute', amount: 2}), 'Уведомление: За 2 минуты до начала');
assert.match(fmt('FyNkkW', {progress: 0.5}), /50.*%/);
assert.doesNotMatch(fmt('M2R0Lb', {maxSizeMegabytes: 10}), /size limit|\{.*type/);
console.log(`PASS: ${Object.keys(english).length} messages, ${renderCount} formatter cases, variables/tags/select branches/numeric formats/Russian plural forms.`);

// Isolated installation fixture. Never mutate the real app during tests.
const testWork = process.env.BIONIC_TEST_WORKDIR || path.join(base, 'work');
fs.mkdirSync(testWork, {recursive: true});
const fixture = fs.mkdtempSync(path.join(testWork, 'bionic-ru-qa-'));
const fixtureApp = path.join(fixture, 'app');
const fixtureBackups = path.join(fixture, 'backups');
const renderer = path.join(fixtureApp, '.webpack-bionic/renderer');
fs.mkdirSync(renderer, {recursive: true}); fs.mkdirSync(fixtureBackups);
fs.writeFileSync(path.join(fixtureApp, 'package.json'), JSON.stringify({version: manifest.version}));
const priorRecord = {version: manifest.version, patched: {}};
let migration = false;
for (const name of names) {
  const current = fs.readFileSync(path.join(app, '.webpack-bionic/renderer', name));
  const isOldPatch = current.toString('utf8', 0, 80).startsWith('/* BIONIC_RUSSIAN_PATCH_1_2_0_R2 */');
  fs.writeFileSync(path.join(renderer, name), isOldPatch ? current : originals[name]);
  if (isOldPatch) {
    fs.writeFileSync(path.join(fixtureBackups, name), originals[name]);
    priorRecord.patched[name] = hash(current); migration = true;
  }
}
fs.writeFileSync(path.join(fixtureBackups, 'backup.json'), JSON.stringify(priorRecord));
const command = [path.join(base, 'install.cjs'), '--app-root', fixtureApp, '--backup-root', fixtureBackups, '--offline'];
function run(extra, status = 0) {
  const result = spawnSync(process.execPath, [...command, ...extra], {encoding: 'utf8', windowsHide: true});
  assert.equal(result.status, status, result.stdout + result.stderr);
  return result.stdout;
}
const before = Object.fromEntries(names.map(n => [n, hash(fs.readFileSync(path.join(renderer, n)))]));
run(['--check']);
for (const n of names) assert.equal(hash(fs.readFileSync(path.join(renderer, n))), before[n], '--check changed app files');
run([]);
for (const n of names) {
  const source = fs.readFileSync(path.join(renderer, n), 'utf8');
  assert.ok(source.startsWith('/* BIONIC_RUSSIAN_PATCH_1_2_0_R3 */'));
  assert.doesNotMatch(source, /locale:t,messages:[a-z]\.bionicMessagesByLocale\.get\(t\)/, 'React provider was not patched');
  assert.ok(source.includes('Уточнение после текущего действия'));
}
assert.match(run([]), /already installed/);
assert.match(run(['--check']), /CHECK PASSED/); // Must validate installed patches, too.
const installedHashes = Object.fromEntries(names.map(n => [n, hash(fs.readFileSync(path.join(renderer, n)))]));
fs.appendFileSync(path.join(fixtureBackups, names[0]), '\ncorrupted-backup');
run(['--restore'], 1);
for (const n of names) assert.equal(hash(fs.readFileSync(path.join(renderer, n))), installedHashes[n], 'Failed restore changed app files');
fs.writeFileSync(path.join(fixtureBackups, names[0]), originals[names[0]]);
run(['--restore']);
for (const n of names) assert.equal(hash(fs.readFileSync(path.join(renderer, n))), manifest.originalHashes[n]);
run([]);
run(['--restore']);
fs.writeFileSync(path.join(fixtureApp, 'package.json'), JSON.stringify({version: '9.9.9'}));
run(['--check'], 1);
console.log(`PASS: ${migration ? 'R2 migration, ' : ''}dry-run, clean install, four React providers, idempotence, installed check, damaged-backup refusal, byte-exact restore, unsupported-version rejection. Fixture: ${fixture}`);
