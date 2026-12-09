const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const source = fs.readFileSync(path.join(__dirname, '..', '学习通刷课助手.user.js'), 'utf8');
const route = source.indexOf('  /* ==================== 路由 ==================== */');
if (route < 0) throw new Error('Userscript route marker missing');
const instrumented = source.slice(0, route) + '\nwindow.testApi = { showConfigUI, loadConfig, findVideoPlayer, modelsEndpoint, cxFetch, createVideoEndJump, videoTask, setConfig(cfg) { Object.assign(CONFIG, cfg); } };\n})();';

async function runTests() {
  const api = window.testApi;
  const results = [];
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const test = async (name, fn) => {
    try { await fn(); results.push('PASS ' + name); }
    catch (e) { results.push('FAIL ' + name + ': ' + e.message); }
  };
  const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const openSettings = (cfg = {}) => {
    document.getElementById('cxCfgPanel')?.remove();
    api.setConfig({ aiUrl: 'https://api.deepseek.com/v1/chat/completions', aiModel: 'saved-main', aiVisionModel: '', aiKey: 'fixture-key', ...cfg });
    api.showConfigUI();
    return (id) => document.getElementById(id);
  };
  await test('model URL accepts completions, base paths, trailing slash and query strings', () => {
    for (const url of ['https://fixture.example/v1/chat/completions', 'https://fixture.example/v1/chat/completions/?x=y#x', 'https://fixture.example/v1/', 'https://fixture.example/v1/models']) {
      assert(api.modelsEndpoint(url) === 'https://fixture.example/v1/models', 'incorrect endpoint: ' + url);
    }
    assert(api.modelsEndpoint('https://fixture.example') === 'https://fixture.example/models', 'root URL failed');
  });
  await test('model control is an expandable select and detects saved provider', () => {
    const el = openSettings({ aiUrl: 'https://api.siliconflow.cn/v1/chat/completions' });
    assert(el('cfgModelChoices').tagName === 'SELECT' && el('cfgModelChoices').options.length === 2, 'missing native dropdown');
    assert(el('cfgModelChoices').value === 'saved-main' && el('cfgProvider').value === 'siliconflow', 'saved selection not restored');
  });
  await test('missing key gives immediate inline feedback without a network request', async () => {
    const el = openSettings({ aiKey: '' });
    let calls = 0;
    window.GM_xmlhttpRequest = () => calls++;
    el('cfgFetchModels').click();
    await flush();
    assert(!calls && el('cfgModelsStatus').textContent.includes('API Key') && !el('cfgFetchModels').disabled, 'missing key appeared unresponsive');
    delete window.GM_xmlhttpRequest;
  });
  await test('fetched models populate both dropdowns and selected models persist', async () => {
    const el = openSettings();
    let saved;
    window.GM_xmlhttpRequest = (req) => {
      assert(req.url === 'https://api.deepseek.com/v1/models' && req.headers.Authorization === 'Bearer fixture-key', 'incorrect request');
      req.onload({ status: 200, responseText: JSON.stringify({ data: [{ id: 'model-z' }, { id: 'vision-a' }, { id: 'model-z' }] }) });
    };
    window.GM_setValue = (key, value) => { if (key === 'cxConfig') saved = { ...value }; };
    el('cfgFetchModels').click();
    await flush();
    assert(el('cfgModelsStatus').textContent.includes('已获取 2 个') && el('cfgModelChoices').options.length === 4, 'models missing or duplicated');
    for (const [select, input, value] of [['cfgModelChoices', 'cfgAIModel', 'model-z'], ['cfgVisionChoices', 'cfgAIVisionModel', 'vision-a']]) {
      el(select).value = value;
      el(select).dispatchEvent(new Event('change'));
      assert(el(input).value === value, 'selection did not update ' + input);
    }
    el('cfgVideoEnd').checked = false;
    el('cfgSave').click();
    assert(saved.aiModel === 'model-z' && saved.aiVisionModel === 'vision-a' && saved.autoVideoEnd === false, 'settings not saved');
    delete window.GM_xmlhttpRequest;
    delete window.GM_setValue;
  });
  await test('HTTP, network and timeout failures display a reason and restore the button', async () => {
    for (const [reply, expected] of [
      [(req) => req.onload({ status: 401, responseText: '{}' }), 'HTTP 401'],
      [(req) => req.onerror({}), '连接权限'],
      [(req) => req.ontimeout(), '超时'],
      [(req) => req.onload({ status: 200, responseText: 'not JSON' }), '获取失败'],
      [(req) => req.onload({ status: 200, responseText: '{"data":[]}' }), '为空']
    ]) {
      const el = openSettings();
      window.GM_xmlhttpRequest = reply;
      el('cfgFetchModels').click();
      await flush();
      assert(el('cfgModelsStatus').textContent.includes(expected) && !el('cfgFetchModels').disabled, 'missing feedback: ' + expected);
    }
    delete window.GM_xmlhttpRequest;
  });
  await test('switching provider discards stale model responses and permits a fresh request', async () => {
    const el = openSettings();
    const pending = [];
    window.GM_xmlhttpRequest = (req) => pending.push(req);
    el('cfgFetchModels').click();
    el('cfgProvider').value = 'openai';
    el('cfgProvider').dispatchEvent(new Event('change'));
    assert(!el('cfgFetchModels').disabled, 'provider switch left button locked');
    el('cfgFetchModels').click();
    pending[0].onload({ status: 200, responseText: '{"data":[{"id":"stale-model"}]}' });
    await flush();
    assert(el('cfgFetchModels').disabled && ![...el('cfgModelChoices').options].some((o) => o.value === 'stale-model'), 'stale response applied');
    pending[1].onload({ status: 200, responseText: '{"models":["current-model"]}' });
    await flush();
    assert([...el('cfgModelChoices').options].some((o) => o.value === 'current-model') && !el('cfgFetchModels').disabled, 'fresh request lost');
    delete window.GM_xmlhttpRequest;
  });
  await test('model names are rendered as text and response errors redact the key', async () => {
    const el = openSettings();
    const id = '<img id="injected-model" src=x>';
    window.GM_xmlhttpRequest = (req) => req.onload({ status: 200, responseText: JSON.stringify({ data: [{ id }] }) });
    el('cfgFetchModels').click();
    await flush();
    assert(!document.getElementById('injected-model') && [...el('cfgModelChoices').options].some((o) => o.value === id), 'model name injected HTML');
    window.GM_xmlhttpRequest = (req) => req.onload({ status: 200, responseText: '{"error":{"message":"invalid fixture-key"}}' });
    el('cfgFetchModels').click();
    await flush();
    assert(!el('cfgModelsStatus').textContent.includes('fixture-key') && el('cfgModelsStatus').textContent.includes('已隐藏'), 'error leaked key');
    delete window.GM_xmlhttpRequest;
  });
  await test('plain fetch fallback rejects HTTP errors', async () => {
    const original = window.fetch;
    window.fetch = async () => new Response('{}', { status: 403 });
    let error;
    try { await api.cxFetch('https://fixture.example/models'); } catch (e) { error = e; }
    finally { window.fetch = original; }
    assert(error?.message.includes('403'), 'fetch HTTP error was treated as a successful list');
  });

  await test('all four wait settings validate, persist and reopen with saved seconds', () => {
    const values = { taskLoadTimeoutSeconds: 300, taskConfirmTimeoutSeconds: 600, taskRetrySeconds: 45, taskStableSeconds: 5 };
    const el = openSettings(); let saved;
    window.GM_setValue = (key, value) => { if (key === 'cxConfig') saved = { ...value }; };
    try {
      for (const [key, value] of Object.entries(values)) el('cfg_' + key).value = value;
      el('cfg_taskLoadTimeoutSeconds').value = '0'; el('cfgSave').click();
      assert(!saved && document.getElementById('cxCfgPanel'), 'invalid timeout saved');
      el('cfg_taskLoadTimeoutSeconds').value = 300;
      el('cfg_taskRetrySeconds').value = '1.5'; el('cfgSave').click(); assert(!saved, 'fraction saved');
      el('cfg_taskRetrySeconds').value = 45; el('cfgSave').click();
      for (const [key, value] of Object.entries(values)) assert(saved?.[key] === value, 'setting not persisted: ' + key);
      const reopened = openSettings();
      for (const [key, value] of Object.entries(values)) assert(reopened('cfg_' + key).valueAsNumber === value, 'setting not restored: ' + key);
    } finally {
      delete window.GM_setValue;
      document.getElementById('cxCfgPanel')?.remove();
      api.setConfig({ taskLoadTimeoutSeconds: 180, taskConfirmTimeoutSeconds: 180, taskRetrySeconds: 30, taskStableSeconds: 3 });
    }
  });
  await test('old settings get wait defaults and invalid stored seconds are normalized', () => {
    window.GM_getValue = () => ({ taskLoadTimeoutSeconds: -1, taskConfirmTimeoutSeconds: null, taskRetrySeconds: 1.2, taskStableSeconds: 90000 });
    try {
      const cfg = api.loadConfig();
      assert(cfg.taskLoadTimeoutSeconds === 180 && cfg.taskConfirmTimeoutSeconds === 180 && cfg.taskRetrySeconds === 30 && cfg.taskStableSeconds === 3, 'invalid stored values survived');
    } finally { delete window.GM_getValue; }
  });
  await test('upgrade disables old default seeking once and preserves later explicit choices', () => {
    let saved;
    window.GM_getValue = () => saved || { autoVideoEnd: true };
    window.GM_setValue = (key, value) => { saved = { ...value }; };
    try {
      assert(api.loadConfig().autoVideoEnd === false && saved?.videoPlaybackPolicyVersion === 1, 'upgrade kept automatic seeking enabled');
      saved.autoVideoEnd = true;
      assert(api.loadConfig().autoVideoEnd === true, 'explicit new choice was overwritten');
    } finally { delete window.GM_getValue; delete window.GM_setValue; }
  });
  await test('existing Video.js player is resolved without constructing a player on the tech node', () => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = '<div id="course-player" class="video-js"><video id="course-player_html5_api"></video></div>';
    const player = { play() {} }; const ids = []; let constructed = 0;
    const videojs = () => { constructed++; throw new Error('unexpected constructor'); };
    videojs.getPlayer = (id) => { ids.push(id); return id === 'course-player' ? player : null; };
    const result = api.findVideoPlayer({ document: doc, videojs });
    assert(result?.player === player && ids.join() === 'course-player' && !constructed, 'wrong Video.js lookup');
  });
  await test('native and nested videos are supported without a fixed video ID', () => {
    const doc = document.implementation.createHTMLDocument(); doc.body.innerHTML = '<video id="lecture-media"></video>';
    const native = api.findVideoPlayer({ document: doc });
    assert(native?.kind === 'HTML5' && native.media.id === 'lecture-media', 'native video missed');
    native.player.muted(true); assert(native.media.muted, 'native adapter did not mute');
    const frame = document.createElement('iframe'); document.body.append(frame);
    try {
      frame.contentDocument.body.innerHTML = '<video id="nested-media"></video>';
      const wrapper = { document: { querySelector: () => null, querySelectorAll: () => [frame] } };
      assert(api.findVideoPlayer(wrapper)?.media.id === 'nested-media', 'nested video missed');
    } finally { frame.remove(); }
  });

  const playerFixture = (mode = 'allowed') => {
    let current = 5;
    const writes = [];
    const player = {
      duration: () => 120,
      seekable: () => ({ length: 1, start: () => 0, end: () => 120 }),
      currentTime: (value) => {
        if (value === undefined) return current;
        writes.push(value);
        if (mode === 'throws') throw new Error('seeking disabled');
        current = mode === 'rollback' ? 5 : value;
      }
    };
    const win = { document: document.implementation.createHTMLDocument(), isUnFinishJob: () => false };
    return { player, win, writes };
  };
  await test('supported video seeks to its last second only once', () => {
    const { player, win, writes } = playerFixture();
    const jump = api.createVideoEndJump(player, win, true, 0);
    jump.tick(0); jump.tick(2000); jump.tick(10000);
    assert(writes.join() === '119' && jump.state.stage === 'jumped' && jump.handleEnded(10000), 'accepted seek repeated or failed to end');
    const disabled = api.createVideoEndJump(player, win, false, 0);
    disabled.tick(0);
    assert(writes.length === 1, 'disabled setting still sought');
  });
  await test('rejected and rolled-back seeks continue normally without repeated attempts', () => {
    for (const mode of ['throws', 'rollback']) {
      const { player, win, writes } = playerFixture(mode);
      const jump = api.createVideoEndJump(player, win, true, 0);
      jump.tick(0); jump.tick(6000); jump.tick(20000);
      assert(writes.length === 1 && jump.state.stage === 'fallback' && jump.handleEnded(20000), 'rejected seek repeated: ' + mode);
    }
  });
  await test('disabled controls and incomplete seekable ranges are left playing', () => {
    const { player, win, writes } = playerFixture();
    win.document.body.innerHTML = '<div class="vjs-progress-control" aria-disabled="true"></div>';
    api.createVideoEndJump(player, win, true, 0).tick(0);
    win.document.body.replaceChildren();
    player.seekable = () => ({ length: 1, start: () => 0, end: () => 30 });
    const jump = api.createVideoEndJump(player, win, true, 0);
    jump.tick(0); jump.tick(16000); jump.tick(20000);
    assert(!writes.length && jump.state.stage === 'fallback', 'unsupported range was overridden');
  });
  await test('ended video with an unfinished job waits then restores its original position', () => {
    const { player, win, writes } = playerFixture();
    win.isUnFinishJob = () => true;
    const jump = api.createVideoEndJump(player, win, true, 0);
    jump.tick(0);
    assert(!jump.handleEnded(1000) && jump.tick(3000), 'ended event falsely completed the task');
    assert(!jump.tick(7000) && player.currentTime() === 5 && jump.state.stage === 'fallback', 'normal playback position not restored');
    jump.tick(20000);
    assert(writes.join() === '119,5' && jump.handleEnded(20000), 'fallback sought again or failed natural completion');
  });
  await test('missing or early completion callback still restores playback while the job marker is pending', () => {
    for (const callback of [undefined, () => false]) {
      const { player, win, writes } = playerFixture(); win.isUnFinishJob = callback;
      const jump = api.createVideoEndJump(player, win, true, 0, () => false);
      jump.tick(0); assert(!jump.handleEnded(1000), 'unmarked task accepted as complete');
      jump.tick(7000);
      assert(jump.state.stage === 'fallback' && writes.join() === '119,5', 'playback was left at last second');
    }
  });
  await test('videoTask accepts its own loaded platform completion callback and removes its ended listener', async () => {
    const originalSet = window.setInterval, originalClear = window.clearInterval, originalNow = Date.now;
    const timers = new Map();
    let sequence = 0, now = 0, complete = false, paused = false, ended, offCount = 0;
    const { player, win, writes } = playerFixture();
    win.document.body.innerHTML = '<video id="lecture-media"></video>';
    const root = document.createElement('div');
    root.innerHTML = '<div class="ans-job-icon" aria-label="任务点未完成"></div>';
    document.body.append(root);
    win.isUnFinishJob = () => !complete;
    player.muted = player.playbackRate = () => {};
    player.play = () => { paused = false; };
    player.paused = () => paused;
    player.on = (name, fn) => { ended = fn; };
    player.off = (name, fn) => { assert(fn === ended, 'different listener removed'); offCount++; };
    win.videojs = () => player;
    win.document.querySelector('video').player = player;
    const iframe = { contentDocument: { readyState: 'complete' }, contentWindow: win, parentElement: root, isConnected: true };
    window.setInterval = (fn) => { const id = ++sequence; timers.set(id, fn); return id; };
    window.clearInterval = (id) => timers.delete(id);
    Date.now = () => now;
    api.setConfig({ autoVideoEnd: true, dailyLimitMinutes: 0 });
    try {
      let resolved = false;
      const task = api.videoTask(iframe, window).then(() => { resolved = true; });
      const advance = async () => { for (const fn of [...timers.values()]) await fn(); await flush(); };
      await advance(); await advance(); await advance();
      assert(writes.join() === '119' && ended, 'videoTask did not attempt the jump');
      paused = true;
      ended();
      await flush();
      assert(!resolved, 'unfinished platform task treated as complete');
      complete = true;
      player.currentTime(120);
      ended();
      await advance();
      await task;
      assert(resolved && offCount === 1 && !timers.size && root.firstElementChild.getAttribute('aria-label') === '任务点未完成', 'callback was ignored or listener/timer retained');
    } finally {
      root.remove();
      window.setInterval = originalSet; window.clearInterval = originalClear; Date.now = originalNow;
    }
  });
  const out = document.createElement('pre'); out.id = 'result'; out.textContent = results.join('\n'); document.body.replaceChildren(out);
}

const browser = process.env.TEST_BROWSER || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
if (!browser) throw new Error('Set TEST_BROWSER to a Chromium executable');
const tempRoot = path.resolve(os.tmpdir());
const temp = fs.mkdtempSync(path.join(tempRoot, 'cx-controls-'));
try {
  const html = path.join(temp, 'test.html');
  fs.writeFileSync(html, '<!doctype html><meta charset="utf-8"><body><script>' + instrumented.replace(/<\/script/gi, '<\\/script') + '\n(' + runTests.toString() + ')();</script>');
  const run = spawnSync(browser, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--virtual-time-budget=15000', '--user-data-dir=' + path.join(temp, 'profile'), '--dump-dom', require('node:url').pathToFileURL(html).href], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const match = (run.stdout || '').match(/<pre id="result">([\s\S]*?)<\/pre>/);
  if (!match) throw new Error('Browser did not return results: ' + (run.error || run.stderr || run.stdout));
  console.log(match[1]);
  if (match[1].includes('FAIL ')) process.exitCode = 1;
} finally {
  if (path.dirname(path.resolve(temp)) !== tempRoot || !path.basename(temp).startsWith('cx-controls-')) throw new Error('Unexpected test cleanup path');
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
