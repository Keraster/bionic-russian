'use strict';
// Bionic 1.2.0+2 Russian patch. Uses translation data only; never downloads code.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const {spawnSync} = require('node:child_process');
const base = __dirname;
const manifest = JSON.parse(fs.readFileSync(path.join(base, 'manifest.json'), 'utf8'));
const args = process.argv.slice(2);
const mode = args.includes('--restore') ? 'restore' : args.includes('--check') ? 'check' : 'install';
const rootArg = args.indexOf('--app-root');
const root = rootArg >= 0 ? path.resolve(args[rootArg + 1]) : path.join(process.env.LOCALAPPDATA, 'Programs/Bionic/resources/app');
const backupArg = args.indexOf('--backup-root');
const backup = backupArg >= 0 ? path.resolve(args[backupArg + 1]) : path.join(process.env.LOCALAPPDATA, 'BionicRussianPatch', manifest.version);
const renderer = path.join(root, '.webpack-bionic/renderer');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const json = x => JSON.stringify(x).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const files = Object.keys(manifest.originalHashes);
const marker = '/* BIONIC_RUSSIAN_PATCH_1_2_0_R3 */';
const localFiles = ['additions-1.2.0.json', 'fixes-r3.json'];
for (const name of localFiles) {
  if (hash(fs.readFileSync(path.join(base, 'translations', name))) !== manifest.localHashes[name]) throw Error(`Damaged local translation: ${name}`);
}
const translationHash = hash(Buffer.concat(localFiles.map(name => fs.readFileSync(path.join(base, 'translations', name))).concat([Buffer.from(JSON.stringify(manifest))])));
function once(text, pattern, replacement, label) {
  let count = 0;
  const result = text.replace(pattern, (...match) => { count++; return typeof replacement === 'function' ? replacement(...match) : replacement; });
  if (count !== 1) throw Error(`${label}: expected 1 match, got ${count}. No installation performed.`);
  return result;
}
function catalog(source) {
  const m = source.match(/48404:e=>\{"use strict";e\.exports=JSON\.parse\(('(?:[^'\\]|\\.)*')\)/);
  if (!m) throw Error('English message catalog was not found.');
  // Only a regex-restricted string literal is evaluated, never app code.
  return JSON.parse(vm.runInNewContext(m[1], Object.create(null), {timeout: 1000}));
}
function variables(ast, result = new Set()) {
  if (Array.isArray(ast)) ast.forEach(x => variables(x, result));
  else if (ast && typeof ast === 'object') {
    if ([1, 2, 3, 4, 5, 6].includes(ast.type)) result.add(ast.value);
    Object.values(ast).filter(x => typeof x === 'object').forEach(x => variables(x, result));
  }
  return result;
}
function tags(ast, result = new Set()) {
  if (Array.isArray(ast)) ast.forEach(x => tags(x, result));
  else if (ast && typeof ast === 'object') {
    if (ast.type === 8) result.add(ast.value);
    Object.values(ast).filter(x => typeof x === 'object').forEach(x => tags(x, result));
  }
  return result;
}
function inlineCatalog(source, known = {}) {
  const messages = {};
  for (const match of source.matchAll(/id:"([\w/+]{6})",defaultMessage:/g)) {
    if (known[match[1]] || messages[match[1]]) continue;
    const start = match.index + match[0].length;
    if (source[start] !== '[') continue;
    let end = start, depth = 0, quoted = false, escaped = false;
    for (; end < source.length; end++) {
      const c = source[end];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === '[') depth++;
      else if (c === ']' && --depth === 0) { end++; break; }
    }
    if (depth !== 0) throw Error(`Unbalanced default message: ${match[1]}`);
    messages[match[1]] = vm.runInNewContext(source.slice(start, end), Object.create(null), {timeout: 1000});
  }
  return messages;
}
async function loadTranslations() {
  const data = {};
  for (const [name, entry] of Object.entries(manifest.files)) {
    let bytes;
    try {
      if (args.includes('--offline')) throw Error('Offline mode');
      const response = await fetch(entry.url, {signal: AbortSignal.timeout(12000)});
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      bytes = Buffer.from(await response.arrayBuffer());
      if (hash(bytes) !== entry.sha256) throw Error('Downloaded translation hash does not match.');
    } catch (error) {
      console.log(`Using bundled translation: ${name}`);
      bytes = fs.readFileSync(path.join(base, 'translations', name));
    }
    if (hash(bytes) !== entry.sha256) throw Error(`Damaged translation file: ${name}`);
    data[name] = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  }
  return data;
}
function patch(source, data, additions, fixes, name) {
  const en = catalog(source);
  Object.assign(en, inlineCatalog(source, en));
  const translated = {};
  for (const [id, original] of Object.entries(en)) {
    const value = fixes[id] ?? additions[id] ?? data['bionic-messages.ru.json'][id];
    if (value === undefined) throw Error(`Missing translation: ${id}`);
    const expected = variables(original);
    const actual = typeof value === 'string'
      ? new Set([...value.matchAll(/\{([A-Za-z_][\w]*)\s*[,}]/g)].map(m => m[1])) : variables(value);
    if ([...expected].some(v => !actual.has(v)) || [...actual].some(v => !expected.has(v))) {
      throw Error(`Translation variables do not match: ${id}`);
    }
    const expectedTags = tags(original);
    const actualTags = typeof value === 'string'
      ? new Set([...value.matchAll(/<([A-Za-z][\w]*)\s*>/g)].map(m => m[1])) : tags(value);
    if ([...expectedTags].sort().join('|') !== [...actualTags].sort().join('|')) throw Error(`Translation tags do not match: ${id}`);
    translated[id] = value;
  }
  console.log(`${name}: ${Object.keys(translated).length} translated messages; variables checked.`);
  // Replace only Intl configuration. Leave source message IDs and application logic intact.
  source = once(source,
    /locale:e,messages:t\.bionicMessagesByLocale\.get\(e\)\?\?[a-z]\.default/g,
    `locale:"ru",messages:${json(translated)}`, 'Bionic Intl configuration');
  source = once(source,
    /locale:t,messages:([a-z])\.bionicMessagesByLocale\.get\(t\)\?\?[a-z]\.default/g,
    `locale:"ru",messages:${json(translated)}`, 'React BionicIntlProvider configuration');
  if (name === 'main_window.js') {
    source = once(source, /init\(\{lng:"en",defaultNS:"sidebar",fallbackLng:"en",resources:/g,
      'init({lng:"ru",defaultNS:"sidebar",fallbackLng:"en",resources:', 'Legacy language');
    const namespaces = {};
    for (const [file, value] of Object.entries(data)) {
      const match = file.match(/^lmstudio-ru-(.+)\.json$/);
      if (match) namespaces[match[1]] = value;
    }
    source = once(source, /ru:([a-z])\.RussianStrings,/g,
      (_, variable) => `ru:Object.assign({},${variable}.RussianStrings,${json(namespaces)}),`, 'Legacy messages');
  }
  return marker + '\n' + source;
}
async function main() {
  const version = readJson(path.join(root, 'package.json')).version;
  if (version !== manifest.version) throw Error(`Supported Bionic: ${manifest.version}; installed: ${version}. Update the patch first.`);
  if (mode === 'restore') {
    const record = readJson(path.join(backup, 'backup.json'));
    for (const name of files) {
      const current = hash(fs.readFileSync(path.join(renderer, name)));
      if (current === manifest.originalHashes[name]) continue;
      if (hash(fs.readFileSync(path.join(backup, name))) !== manifest.originalHashes[name]) throw Error(`Backup damaged: ${name}`);
      if (current !== record.patched[name]) throw Error(`App file changed: ${name}. Refusing to overwrite it.`);
    }
    for (const name of files) if (hash(fs.readFileSync(path.join(renderer, name))) !== manifest.originalHashes[name]) fs.copyFileSync(path.join(backup, name), path.join(renderer, name));
    console.log('Original Bionic files restored. You can start Bionic.');
    return;
  }
  const sources = Object.fromEntries(files.map(name => [name, fs.readFileSync(path.join(renderer, name), 'utf8')]));
  if (mode !== 'check' && files.every(name => sources[name].startsWith(marker))) {
    const record = readJson(path.join(backup, 'backup.json'));
    if (!files.every(name => hash(Buffer.from(sources[name])) === record.patched[name])) throw Error('Patched app files were modified.');
    if (record.translationHash === translationHash) { console.log('Russian patch R3 is already installed.'); return; }
  }
  for (const name of files) {
    if (/^\/\* BIONIC_RUSSIAN_PATCH_1_2_0(?:_R[23])? \*\//.test(sources[name])) {
      const record = readJson(path.join(backup, 'backup.json'));
      if (hash(Buffer.from(sources[name])) !== record.patched[name]) throw Error(`Patched file modified: ${name}`);
      sources[name] = fs.readFileSync(path.join(backup, name), 'utf8');
    }
  }
  for (const name of files) if (hash(Buffer.from(sources[name])) !== manifest.originalHashes[name]) throw Error(`Unexpected original file: ${name}. Refusing to patch this build.`);
  const data = await loadTranslations();
  const additions = readJson(path.join(base, 'translations/additions-1.2.0.json'));
  const fixes = readJson(path.join(base, 'translations/fixes-r3.json'));
  const stage = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bionic-ru-'));
  const patched = {};
  try {
    for (const name of files) {
      const output = patch(sources[name], data, additions, fixes, name);
      fs.writeFileSync(path.join(stage, name), output, 'utf8');
      const check = spawnSync(process.execPath, ['--check', path.join(stage, name)], {encoding: 'utf8', windowsHide: true});
      if (check.status !== 0) throw Error(`Syntax check failed: ${name}\n${check.stderr}`);
      patched[name] = hash(Buffer.from(output));
    }
    if (mode === 'check') { console.log('CHECK PASSED. App files were not changed.'); return; }
    fs.mkdirSync(backup, {recursive: true});
    for (const name of files) {
      const destination = path.join(backup, name);
      if (fs.existsSync(destination) && hash(fs.readFileSync(destination)) !== manifest.originalHashes[name]) throw Error(`Unexpected backup: ${name}`);
      if (!fs.existsSync(destination)) fs.writeFileSync(destination, sources[name], 'utf8');
    }
    fs.writeFileSync(path.join(backup, 'backup.json'), json({version, revision: 3, translationHash, patched}), 'utf8');
    try {
      for (const name of files) {
        fs.copyFileSync(path.join(stage, name), path.join(renderer, name));
        if (hash(fs.readFileSync(path.join(renderer, name))) !== patched[name]) throw Error(`Write check failed: ${name}`);
      }
    } catch (error) {
      for (const name of files) fs.copyFileSync(path.join(backup, name), path.join(renderer, name));
      throw error;
    }
    console.log(`Russian patch installed. Start Bionic. Backup: ${backup}`);
  } finally {
    // Delete only the two explicitly named temporary files created above.
    for (const name of files) if (fs.existsSync(path.join(stage, name))) fs.unlinkSync(path.join(stage, name));
    fs.rmdirSync(stage);
  }
}
module.exports = {catalog, inlineCatalog, variables, tags, patch};
if (require.main === module) main().catch(error => { console.error(`ERROR: ${error.message}`); process.exitCode = 1; });
