const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync(path.join(__dirname, '..', '学习通刷课助手.user.js'), 'utf8');
const block = source.slice(source.indexOf('  let logPanel = null;'), source.indexOf('  // ===== 本地状态上报'));
const sanitize = source.slice(source.indexOf('  function diagnosticText('), source.indexOf('  function diagnosticURL('));
function start(storage) {
  const timers = new Map();
  const events = {};
  const context = vm.createContext({
    CONFIG: { aiKey: 'fixture-secret' }, console: { log() {} },
    sessionStorage: storage, Date,
    window: { addEventListener(name, fn) { events[name] = fn; } },
    document: { addEventListener() {}, getElementById() { return null; } },
    setTimeout(fn) { timers.set(1, fn); return 1; },
    clearTimeout(id) { timers.delete(id); }, scheduleReport() {}
  });
  vm.runInContext(block + sanitize + '\nglobalThis.api = { log, saveLogHistory, lines: () => logLines, tasks: () => taskLogLines };', context);
  return { api: context.api, timers, events };
}
let stored = null;
const storage = { getItem: () => stored, setItem: (_, value) => { stored = value; } };
let run = start(storage);
run.api.log('视频 fixture-secret');
assert.equal(run.timers.size, 1);
run.timers.get(1)();
assert.ok(stored.includes('[redacted]'));
assert.ok(!stored.includes('fixture-secret'));
assert.equal(JSON.parse(stored).logs.length, 1);
console.log('PASS saves during operation without refresh or export, with secret redaction');
run = start(storage);
assert.equal(run.api.lines().length, 1);
assert.equal(run.api.tasks().length, 1);
console.log('PASS restores history after same-tab reload');
for (let i = 0; i < 5100; i++) run.api.log('视频 ' + i);
assert.equal(run.api.lines().length, 5000);
assert.equal(run.api.tasks().length, 2000);
assert.equal(run.timers.size, 1);
run.events.pagehide();
assert.equal(run.timers.size, 0);
assert.equal(JSON.parse(stored).logs.length, 5000);
assert.ok(run.api.lines().at(-1).line.endsWith('视频 5099'));
console.log('PASS bounds history, batches saves and flushes on leaving');
for (const broken of [
  { getItem() { return '{bad'; }, setItem() { throw Error('quota'); } },
  { getItem() { throw Error('denied'); }, setItem() { throw Error('denied'); } }
]) {
  const failed = start(broken);
  failed.api.log('still recorded');
  failed.api.saveLogHistory();
  assert.equal(failed.api.lines().length, 1);
}
console.log('PASS damaged or denied storage keeps memory logging working');
assert.ok(source.includes('logs: logLines.map((l) => l.line)'));
assert.ok(source.includes('logLines.slice(-LOG_PANEL_LIMIT).map('));
console.log('PASS export includes retained history while panel is bounded');
