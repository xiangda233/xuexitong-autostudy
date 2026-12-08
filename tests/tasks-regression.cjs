const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const source = fs.readFileSync(path.join(__dirname, '..', '学习通刷课助手.user.js'), 'utf8');
const route = source.indexOf('  /* ==================== 路由 ==================== */');
if (route < 0) throw new Error('Userscript route marker missing');
const instrumented = source.slice(0, route) + `
window.testApi = { isJobComplete, taskJobScope, scopeJobComplete, platformVideoLimit, chapterHasNoContent, quizNotCreated, workFrameNotCreated,
  waitIframeLoaded, waitForTaskCompletion, waitChapterReady, processChapterFrame, pdfTask,
  scrollDocumentTree, requestDocumentScroll, installDocumentScrollWorker,
  chapterLoop, startWatch,
  setPaused(value) { PAUSED = value; },
  resetWatch() { running = false; lastIframeUrl = ''; nextScanAt = 0; },
  setConfig(value) { Object.assign(CONFIG, value); },
  stubTasks() {
    const old = { videoTask, audioTask, pdfTask, imageTask, workTask, initPanel };
    const calls = [];
    const failures = new Map();
    const record = (type) => async (frame) => { calls.push(type); if (failures.has(frame)) throw new Error(failures.get(frame)); };
    videoTask = record('video');
    audioTask = record('audio');
    pdfTask = record('pdf');
    imageTask = record('image');
    workTask = record('work');
    initPanel = () => {};
    return { calls, fail(frame, message) { if (message) failures.set(frame, message); else failures.delete(frame); }, enableRealVideo() { videoTask = old.videoTask; }, enableRealWork() { workTask = old.workTask; }, enableRealPdf() { pdfTask = old.pdfTask; }, restore() { ({ videoTask, audioTask, pdfTask, imageTask, workTask, initPanel } = old); } };
  }
};\n})();`;

async function runTests() {
  const api = window.testApi, results = [];
  const assert = (ok, msg) => { if (!ok) throw new Error(msg); };
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const fixture = (html) => {
    const el = document.createElement('section'); el.innerHTML = html; document.body.append(el); return el;
  };
  const taskHTML = (type, complete = false) => `<div class="task"><div class="ans-job-icon ${complete ? 'ans-job-icon-clear' : ''}" aria-label="${complete ? '任务点已完成' : '任务点未完成'}"></div><iframe src="about:blank#/ananas/modules/${type}/index.html"></iframe></div>`;
  const track = (promise) => {
    const state = { done: false, error: null, value: null };
    promise.then((value) => { state.done = true; state.value = value; }, (error) => { state.done = true; state.error = error; });
    return state;
  };
  const clock = async (fn) => {
    const old = { setTimeout, clearTimeout, setInterval, clearInterval, now: Date.now };
    const timers = new Map(); let now = 0, id = 0;
    const add = (callback, delay, repeat) => { const key = ++id; timers.set(key, { callback, due: now + delay, delay, repeat }); return key; };
    window.setTimeout = (cb, delay = 0) => add(cb, delay, false);
    window.setInterval = (cb, delay = 0) => add(cb, delay, true);
    window.clearTimeout = window.clearInterval = (key) => timers.delete(key);
    Date.now = () => now;
    const advance = async (ms) => {
      await flush();
      const target = now + ms;
      for (let count = 0; ; count++) {
        if (count > 10000) throw new Error('timer loop');
        const next = [...timers].filter(([, t]) => t.due <= target).sort((a, b) => a[1].due - b[1].due)[0];
        if (!next) break;
        const [key, timer] = next; now = timer.due;
        if (timer.repeat) timer.due += timer.delay; else timers.delete(key);
        timer.callback(); await flush();
      }
      now = target; await flush();
    };
    try { await fn(advance); }
    finally {
      Object.assign(window, { setTimeout: old.setTimeout, clearTimeout: old.clearTimeout, setInterval: old.setInterval, clearInterval: old.clearInterval });
      Date.now = old.now; api.setPaused(false);
    }
  };
  const test = async (name, fn) => {
    let root;
    const stubs = api.stubTasks();
    api.setConfig({ autoVideo: true, autoAudio: true, autoWork: true, autoJump: true,
      taskLoadTimeoutSeconds: 180, taskConfirmTimeoutSeconds: 180, taskRetrySeconds: 30, taskStableSeconds: 3 });
    try { await fn((html) => { root = fixture(html); return root; }, stubs.calls, stubs); results.push('PASS ' + name); }
    catch (error) { results.push('FAIL ' + name + ': ' + error.message); }
    finally { root?.remove(); stubs.restore(); api.setPaused(false); api.resetWatch(); }
  };
  const chapter = (root) => {
    const frame = document.createElement('div'); frame.id = 'iframe'; root.append(frame);
    frame.contentDocument = document;
    frame.contentWindow = { document, location: { href: 'https://fixture.example/cards?chapter=1' } };
    return frame;
  };
  const quizStatus = '<div class="newTestTitle"><div class="testTit_status"><i></i>教师未创建完成该测验 </div></div>';
  const workPage = (frame, html = quizStatus, nested = false) => {
    const doc = frame.contentDocument;
    Object.defineProperty(doc, 'URL', { configurable: true, value: 'https://fixture.example/work' });
    Object.defineProperty(doc, 'readyState', { configurable: true, value: 'complete' });
    doc.body.innerHTML = nested ? '<iframe></iframe>' : html;
    if (nested) return workPage(doc.querySelector('iframe'), html);
    return doc;
  };
  const scrollPage = (frame, nested = false) => {
    const doc = workPage(frame, '<style>html,body{margin:0;height:100%;overflow:hidden}</style><div id="panView" style="height:90px;overflow-y:auto"><div id="pages" style="height:1400px">synthetic document pages</div></div>', nested);
    return { doc, box: doc.querySelector('#panView'), pages: doc.querySelector('#pages') };
  };
  const reviewedWork = (frame, finished = true) => {
    const doc = workPage(frame, '<div class="TiMu">Synthetic reviewed question</div>', true);
    Object.defineProperty(doc, 'URL', { configurable: true, value: 'https://fixture.example/mooc-ans/work/selectWorkQuestionYiPiYue' });
    if (finished) frame.parentElement.classList.add('ans-job-finished');
    return doc;
  };
  const callbackVideo = (frame, complete = false, duration = 120) => {
    const doc = workPage(frame, '<video></video>');
    const state = { complete, duration, playCalls: 0 };
    frame.contentWindow.isUnFinishJob = () => !state.complete;
    doc.querySelector('video').player = { duration: () => state.duration, play() { state.playCalls++; }, paused: () => false,
      muted() {}, playbackRate() {}, on() {}, off() {} };
    return state;
  };
  await test('loaded video accepts its own platform completion callback despite stale DOM labels', (make) => {
    const root = make(taskHTML('video')); callbackVideo(root.querySelector('iframe'), true);
    assert(api.isJobComplete(root.querySelector('.ans-job-icon')), 'platform callback completion was ignored');
    assert(root.querySelector('.ans-job-icon').getAttribute('aria-label') === '任务点未完成', 'callback altered the platform marker');
  });
  await test('an early false callback before media metadata never skips the video', (make) => {
    const root = make(taskHTML('video')); callbackVideo(root.querySelector('iframe'), true, NaN);
    assert(!api.isJobComplete(root.querySelector('.ans-job-icon')), 'unready callback skipped playback');
  });
  await test('a sibling video callback never completes the current video', (make) => {
    const root = make(taskHTML('video') + taskHTML('video'));
    const frames = root.querySelectorAll('iframe'); callbackVideo(frames[0], true); callbackVideo(frames[1], false);
    const icons = root.querySelectorAll('.ans-job-icon');
    assert(api.isJobComplete(icons[0]) && !api.isJobComplete(icons[1]), 'video callback escaped its own module');
  });
  await test('three videos and three works advance using per-video callbacks and per-work markers', async (make, calls) => {
    const root = make(Array.from({ length: 3 }, () => taskHTML('video') + taskHTML('work')).join('') + '<button class="nextChapter">next</button>'); chapter(root);
    const frames = root.querySelectorAll('iframe'), icons = root.querySelectorAll('.ans-job-icon');
    const videoStates = [0, 2, 4].map((i) => callbackVideo(frames[i]));
    for (const i of [1, 3, 5]) workPage(frames[i], '<div class="questionLi">Synthetic pending work</div>', true);
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(5000);
      for (let i = 0; i < 3; i++) {
        assert(calls.join() === Array.from({ length: i }, () => 'video,work').concat('video').join(',') && !clicks, 'video order or premature chapter jump');
        videoStates[i].complete = true; await advance(2000);
        assert(calls.at(-1) === 'work' && !clicks, 'callback did not release the next work');
        icons[i * 2 + 1].setAttribute('aria-label', '任务点已完成'); await advance(2000);
      }
      await advance(5000);
      assert(state.done && state.value === true && clicks === 1 && calls.join() === 'video,work,video,work,video,work', 'six task page did not finish');
    });
  });
  await test('one failed task does not prevent later same-page tasks and pending task is retried', async (make, calls, stubs) => {
    const root = make(taskHTML('video') + taskHTML('work') + taskHTML('pdf') + '<button class="nextChapter">next</button>'); chapter(root);
    const frames = root.querySelectorAll('iframe'), icons = root.querySelectorAll('.ans-job-icon');
    workPage(frames[1], '<div class="questionLi">Synthetic pending work</div>', true);
    stubs.fail(frames[0], 'Synthetic player load timeout');
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const first = track(api.chapterLoop()); await advance(5000);
      assert(calls.join() === 'video,work' && !clicks, 'first failure blocked later work');
      icons[1].setAttribute('aria-label', '任务点已完成'); await advance(2000);
      assert(calls.join() === 'video,work,pdf' && !clicks, 'later document was blocked');
      icons[2].setAttribute('aria-label', '任务点已完成'); await advance(2000);
      assert(first.done && first.value === false && !clicks, 'failed video was lost or chapter advanced');
      stubs.fail(frames[0], null); const second = track(api.chapterLoop()); await advance(5000);
      assert(calls.join() === 'video,work,pdf,video', 'retry repeated completed siblings');
      icons[0].setAttribute('aria-label', '任务点已完成'); await advance(6000);
      assert(second.done && second.value === true && clicks === 1, 'pending task did not finish after retry');
    });
  });
  await test('a reviewed work page and its own finished parent override a stale unfinished label', (make) => {
    const root = make(taskHTML('work'));
    reviewedWork(root.querySelector('iframe'));
    const icon = root.querySelector('.ans-job-icon');
    assert(api.isJobComplete(icon) && api.scopeJobComplete(icon.parentElement), 'reviewed work remains pending');
    assert(icon.getAttribute('aria-label') === '任务点未完成', 'completion check changed the platform label');
  });
  await test('a finished work parent alone never overrides an unfinished editable work', (make) => {
    const root = make(taskHTML('work'));
    const frame = root.querySelector('iframe'); workPage(frame, '<div class="questionLi">Editable fixture</div>', true);
    frame.parentElement.classList.add('ans-job-finished');
    assert(!api.isJobComplete(root.querySelector('.ans-job-icon')), 'finished CSS skipped an editable work');
  });
  await test('a reviewed page without its own finished marker stays pending', (make) => {
    const root = make(taskHTML('work'));
    reviewedWork(root.querySelector('iframe'), false);
    assert(!api.isJobComplete(root.querySelector('.ans-job-icon')), 'review route alone completed the task');
  });
  await test('reviewed sibling work never completes a different pending work', (make) => {
    const root = make(taskHTML('work') + taskHTML('work'));
    const frames = root.querySelectorAll('iframe'); reviewedWork(frames[0]); workPage(frames[1], '<div class="questionLi">Pending sibling</div>', true);
    const icons = root.querySelectorAll('.ans-job-icon');
    assert(api.isJobComplete(icons[0]) && !api.isJobComplete(icons[1]), 'review completion leaked to another work');
  });
  await test('three videos and three works process pending modules in order and skip only the reviewed work', async (make, calls) => {
    const root = make(taskHTML('video', true) + taskHTML('work') + taskHTML('video') + taskHTML('work') + taskHTML('video', true) + taskHTML('work') + '<button class="nextChapter">next</button>'); chapter(root);
    const frames = root.querySelectorAll('iframe'), icons = root.querySelectorAll('.ans-job-icon');
    reviewedWork(frames[1]); workPage(frames[3], '<div class="questionLi">Pending work two</div>', true); workPage(frames[5], '<div class="questionLi">Pending work three</div>', true);
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(10000);
      assert(calls.join() === 'video' && !clicks, 'reviewed work blocked the next pending video');
      icons[2].setAttribute('aria-label', '任务点已完成'); await advance(3000);
      assert(calls.join() === 'video,work' && !clicks, 'second pending work was missed or chapter jumped early');
      icons[3].setAttribute('aria-label', '任务点已完成'); await advance(3000);
      assert(calls.join() === 'video,work,work' && !clicks, 'third work order incorrect');
      icons[5].setAttribute('aria-label', '任务点已完成'); await advance(5000);
      assert(state.done && state.value === true && clicks === 1, 'chapter did not finish after all pending tasks');
    });
  });
  await test('direct work processing skips a reviewed task without attempting answers again', async (make, calls, stubs) => {
    const root = make(taskHTML('work'));
    const frame = root.querySelector('iframe'); reviewedWork(frame); stubs.enableRealWork();
    await clock(async (advance) => {
      const state = track(api.processChapterFrame(frame, window)); await advance(2000);
      assert(state.done && !state.error && !calls.length, 'reviewed task entered answering or completion timeout');
    });
  });
  await test('document scrolls an inner panView div progressively and emits scroll events', async (make) => {
    const root = make(taskHTML('pdf'));
    const frame = root.querySelector('iframe'), { box } = scrollPage(frame);
    let events = 0; box.addEventListener('scroll', () => events++);
    let report = await api.scrollDocumentTree(frame.contentWindow);
    assert(box.scrollTop > 0 && box.scrollTop < box.scrollHeight - box.clientHeight, 'inner div was not scrolled progressively');
    for (let i = 0; i < 10; i++) report = await api.scrollDocumentTree(frame.contentWindow);
    assert(box.scrollTop >= box.scrollHeight - box.clientHeight - 2 && report.targets.every((m) => m.bottom) && events > 1, 'document bottom or scroll events missing');
  });
  await test('same-origin nested viewer follows lazy page growth until the new bottom is stable', async (make, calls, stubs) => {
    const root = make(taskHTML('pdf'));
    const frame = root.querySelector('iframe'), { box, pages } = scrollPage(frame, true);
    let grew = false;
    box.addEventListener('scroll', () => {
      if (!grew && box.scrollTop >= box.scrollHeight - box.clientHeight - 2) { grew = true; pages.style.height = '2400px'; }
    });
    stubs.enableRealPdf();
    await clock(async (advance) => {
      const state = track(api.pdfTask(frame)); await advance(20000);
      assert(grew && state.done && !state.error && box.scrollTop >= box.scrollHeight - box.clientHeight - 2, 'lazy page growth was not followed');
    });
  });
  await test('real PDF processing waits for its platform marker after reaching the bottom', async (make, calls, stubs) => {
    const root = make(taskHTML('pdf'));
    const frame = root.querySelector('iframe'), { box } = scrollPage(frame);
    stubs.enableRealPdf();
    await clock(async (advance) => {
      const state = track(api.processChapterFrame(frame, window)); await advance(15000);
      assert(box.scrollTop > 0 && !state.done && !api.isJobComplete(root.querySelector('.ans-job-icon')), 'scrolling forged task completion');
      root.querySelector('.ans-job-icon').setAttribute('aria-label', '任务点已完成');
      await advance(1000); assert(state.done && !state.error, 'platform completion did not release the document task');
    });
  });
  await test('pause stops document scrolling before subsequent steps', async (make, calls, stubs) => {
    const root = make(taskHTML('pdf'));
    const frame = root.querySelector('iframe'), { box } = scrollPage(frame);
    stubs.enableRealPdf();
    await clock(async (advance) => {
      const state = track(api.pdfTask(frame)); await advance(250);
      const top = box.scrollTop; api.setPaused(true); await advance(2000);
      assert(state.error?.message.includes('已暂停') && box.scrollTop === top, 'paused PDF continued scrolling');
    });
  });
  await test('an empty viewer remains pending and reports a loading timeout', async (make, calls, stubs) => {
    const root = make(taskHTML('pdf'));
    const frame = root.querySelector('iframe'); workPage(frame, '');
    api.setConfig({ taskLoadTimeoutSeconds: 2, taskStableSeconds: 1 }); stubs.enableRealPdf();
    await clock(async (advance) => {
      const state = track(api.pdfTask(frame)); await advance(5000);
      assert(state.done && state.error?.message.includes('仍在加载'), 'blank viewer was treated as bottom');
    });
  });
  await test('cross-origin preview uses a scoped message and validates its response source and origin', async (make) => {
    const root = make(taskHTML('pdf'));
    const frame = root.querySelector('iframe'), child = frame.contentWindow;
    const originalAttr = frame.getAttribute.bind(frame), sent = [];
    frame.getAttribute = (name) => name === 'src' ? 'https://mooc1.chaoxing.com/mooc-ans/screen/file' : originalAttr(name);
    const oldPost = child.postMessage;
    child.postMessage = (message, origin) => { sent.push({ message, origin }); };
    try {
      const state = track(api.requestDocumentScroll(frame, window)); await flush();
      const request = sent[0];
      assert(request.origin === '*' && request.message.type === 'cx-document-scroll-step' && Object.keys(request.message).length === 2, 'preview handshake exposed data or missed redirect support');
      const data = { type: 'cx-document-scroll-result', id: request.message.id, report: { targets: [{ top: 100, height: 200, viewport: 100, bottom: true }], pending: 0, inaccessible: 0 } };
      window.dispatchEvent(new MessageEvent('message', { data, origin: 'https://other.example', source: child }));
      window.dispatchEvent(new MessageEvent('message', { data, origin: 'https://mooc1.chaoxing.com', source: window }));
      await flush(); assert(!state.done, 'untrusted response accepted');
      window.dispatchEvent(new MessageEvent('message', { data, origin: 'https://mooc1.chaoxing.com', source: child }));
      await flush(); assert(state.done && state.value.targets[0].bottom, 'valid worker response was not accepted');
    } finally { child.postMessage = oldPost; }
  });
  await test('document worker scrolls only for a course ancestor and replies with metrics only', async (make) => {
    const root = make(taskHTML('pdf'));
    const frame = root.querySelector('iframe'), { box } = scrollPage(frame), child = frame.contentWindow;
    const remove = api.installDocumentScrollWorker(child), oldPost = window.postMessage;
    const replies = []; window.postMessage = (data, origin) => replies.push({ data, origin });
    const data = { type: 'cx-document-scroll-step', id: 'fixture-request' };
    try {
      child.dispatchEvent(new child.MessageEvent('message', { data, origin: 'https://other.example', source: window }));
      child.dispatchEvent(new child.MessageEvent('message', { data, origin: 'https://mooc1.chaoxing.com', source: child }));
      await flush(); assert(!box.scrollTop && !replies.length, 'worker accepted unrelated sender');
      child.dispatchEvent(new child.MessageEvent('message', { data, origin: 'https://mooc1.chaoxing.com', source: window }));
      await flush(); assert(box.scrollTop > 0 && replies.length === 1 && replies[0].origin === 'https://mooc1.chaoxing.com', 'worker did not scroll or reply');
      assert(!JSON.stringify(replies).includes('synthetic document pages'), 'worker transmitted document text');
    } finally { remove(); window.postMessage = oldPost; }
  });
  await test('inaccessible preview without a worker stays pending instead of silently completing', async (make, calls, stubs) => {
    const root = make(taskHTML('pdf'));
    const frame = root.querySelector('iframe'), doc = workPage(frame, '<iframe id="panView"></iframe>');
    const pan = doc.querySelector('iframe'), originalAttr = pan.getAttribute.bind(pan), child = pan.contentWindow;
    pan.getAttribute = (name) => name === 'src' ? 'https://mooc1.chaoxing.com/mooc-ans/screen/file' : originalAttr(name);
    Object.defineProperty(pan, 'contentDocument', { configurable: true, get() { throw new DOMException('cross-origin', 'SecurityError'); } });
    const oldPost = child.postMessage; child.postMessage = () => {};
    api.setConfig({ taskLoadTimeoutSeconds: 3, taskStableSeconds: 1 }); stubs.enableRealPdf();
    try {
      await clock(async (advance) => {
        const state = track(api.pdfTask(frame)); await advance(10000);
        assert(state.done && state.error?.message.includes('未响应') && !api.isJobComplete(root.querySelector('.ans-job-icon')), 'inaccessible viewer was silently marked read');
      });
    } finally { child.postMessage = oldPost; }
  });
  await test('uncreated quiz status on the chapter page advances without waiting for missing questions', async (make, calls) => {
    const root = make(quizStatus + '<button class="nextChapter">next</button>'); chapter(root);
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(1000);
      assert(state.done && state.value === true && clicks === 1 && !calls.length, 'uncreated chapter did not advance');
    });
  });
  await test('nested uncreated work is skipped without changing its unfinished platform marker', async (make, calls) => {
    const root = make(taskHTML('work') + '<button class="nextChapter">next</button>'); chapter(root);
    const frame = root.querySelector('iframe'), icon = root.querySelector('.ans-job-icon');
    workPage(frame, quizStatus, true);
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    api.setConfig({ autoWork: false });
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(10000);
      assert(state.done && state.value === true && clicks === 1 && !calls.length, 'nested uncreated work stayed pending');
      assert(icon.getAttribute('aria-label') === '任务点未完成' && !api.isJobComplete(icon), 'skip forged platform completion');
    });
  });
  await test('uncreated work without an icon also advances through the new card loop', async (make, calls) => {
    const root = make('<iframe src="about:blank#/ananas/modules/work/index.html"></iframe><button class="nextChapter">next</button>'); chapter(root);
    workPage(root.querySelector('iframe'));
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(10000);
      assert(state.done && state.value === true && clicks === 1 && !calls.length, 'unmarked uncreated work stayed pending');
    });
  });
  await test('real work loading detects a delayed uncreated status before the question timeout', async (make, calls, stubs) => {
    const root = make(taskHTML('work'));
    const frame = root.querySelector('iframe'), doc = workPage(frame, '', true);
    stubs.enableRealWork();
    await clock(async (advance) => {
      const state = track(api.processChapterFrame(frame, window)); await advance(2000);
      assert(!state.done, 'blank work was prematurely skipped');
      doc.body.innerHTML = quizStatus; await advance(2000);
      assert(state.done && !state.error && !calls.length, 'delayed uncreated status waited for questions or completion');
    });
  });
  await test('skipping an uncreated quiz still plays and confirms the adjacent unfinished video', async (make, calls) => {
    const root = make(taskHTML('work') + taskHTML('video') + '<button class="nextChapter">next</button>'); chapter(root);
    workPage(root.querySelector('iframe'), quizStatus, true);
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(10000);
      assert(calls.join() === 'video' && !state.done && !clicks, 'uncreated work skipped the video');
      root.querySelectorAll('.ans-job-icon')[1].setAttribute('aria-label', '任务点已完成');
      await advance(5000);
      assert(state.done && state.value === true && clicks === 1, 'confirmed video did not permit navigation');
    });
  });
  await test('hidden, busy, logged, incidental and stale uncreated messages never skip a quiz', (make) => {
    const root = make('<p>教师未创建完成该测验</p><div id="cx-panel">' + quizStatus + '</div><div hidden>' + quizStatus +
      '</div><div style="display:none">' + quizStatus + '</div><div aria-busy="true">' + quizStatus + '</div>');
    assert(!api.quizNotCreated(window), 'hidden or incidental hint triggered skip');
    root.insertAdjacentHTML('beforeend', quizStatus + '<div class="questionLi">实际题目</div>');
    assert(!api.quizNotCreated(window), 'status hid actual questions');
    root.querySelector('.questionLi').remove();
    assert(api.quizNotCreated(window), 'visible exact platform status was missed');
  });
  await test('uncreated quiz navigation respects pause and disabled automatic chapter navigation', async (make) => {
    const root = make(taskHTML('work') + '<button class="nextChapter">next</button>'); chapter(root);
    workPage(root.querySelector('iframe'));
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    api.setConfig({ autoJump: false });
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(10000);
      assert(state.done && state.value === true && !clicks, 'autoJump false ignored for uncreated quiz');
      api.setConfig({ autoJump: true }); api.setPaused(true);
      const paused = track(api.chapterLoop()); await advance(1000);
      assert(paused.done && !clicks, 'pause ignored for uncreated quiz');
    });
  });
  await test('a withdrawn uncreated status is rechecked before chapter navigation', async (make, calls) => {
    const root = make(taskHTML('work') + taskHTML('video') + '<button class="nextChapter">next</button>'); chapter(root);
    const doc = workPage(root.querySelector('iframe'));
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    api.setConfig({ taskConfirmTimeoutSeconds: 5 });
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(5000);
      assert(calls.join() === 'video', 'video was not started');
      doc.body.innerHTML = '';
      root.querySelectorAll('.ans-job-icon')[1].setAttribute('aria-label', '任务点已完成');
      await advance(10000);
      assert(!clicks && (!state.done || state.value === false), 'withdrawn skip was cached as completion');
      api.setPaused(true); await advance(1000);
    });
  });
  await test('completion accepts clear class, exact aria label and legacy parent class', (make) => {
    const root = make('<div><div class="ans-job-icon"></div></div>');
    const icon = root.querySelector('.ans-job-icon');
    assert(!api.isJobComplete(icon), 'unfinished icon passed');
    icon.setAttribute('aria-label', '任务点未完成'); assert(!api.isJobComplete(icon), 'negative label passed');
    icon.removeAttribute('aria-label'); icon.classList.add('ans-job-icon-clear'); assert(api.isJobComplete(icon), 'clear class missed');
    icon.classList.remove('ans-job-icon-clear'); icon.setAttribute('aria-label', '任务点已完成'); assert(api.isJobComplete(icon), 'aria missed');
    icon.removeAttribute('aria-label'); icon.parentElement.classList.add('ans-job-finished'); assert(api.isJobComplete(icon), 'legacy missed');
  });
  await test('hidden hints, script source and assistant logs never trigger the daily limit', (make) => {
    const root = make('<div><p hidden>今日视频任务点完成数已达上限</p><p style="display:none">今日视频任务点完成数已达上限</p><div style="visibility:hidden"><span>今日视频任务点完成数已达上限</span></div><script>今日视频任务点完成数已达上限</script><div id="cx-panel"><span>今日视频任务点完成数已达上限</span></div></div>');
    assert(!api.platformVideoLimit(window), 'hidden or log text produced a limit');
    root.insertAdjacentHTML('beforeend', '<p>今日视频任务点<span>完成数</span>已达上限</p>');
    assert(api.platformVideoLimit(window), 'visible split-span limit missed');
  });
  await test('an explicit unfinished label overrides the clear CSS class and broad ancestor state', (make) => {
    const root = make('<section class="ans-job-finished"><div><div class="ans-job-icon ans-job-video ans-job-icon-clear" aria-label="任务点未完成"></div></div></section>');
    const icon = root.querySelector('.ans-job-icon');
    assert(!api.isJobComplete(icon), 'unfinished video was marked complete from its CSS or ancestor');
    icon.removeAttribute('aria-label'); icon.classList.remove('ans-job-icon-clear');
    assert(!api.isJobComplete(icon), 'chapter ancestor completed an unrelated task');
  });
  await test('a video with a clear CSS class but unfinished label starts before any chapter jump', async (make, calls) => {
    const root = make(taskHTML('video') + '<button class="nextChapter">next</button>'); chapter(root);
    root.querySelector('.ans-job-icon').classList.add('ans-job-icon-clear');
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(10000);
      assert(calls.join() === 'video' && !clicks && !state.done, 'video skipped before playback');
      api.setPaused(true); await advance(1000);
    });
  });
  await test('a video module without an icon is scanned even beside an already completed document', async (make, calls) => {
    const root = make(taskHTML('pdf', true) + '<div><iframe src="about:blank#/ananas/modules/video/index.html"></iframe></div><button class="nextChapter">next</button>'); chapter(root);
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(10000);
      assert(calls.join() === 'video' && !clicks && !state.done, 'unmarked video was skipped');
      api.setPaused(true); await advance(1000);
    });
  });
  await test('a nested icon wrapper still resolves its sibling video iframe', async (make, calls) => {
    const root = make('<div class="task"><div class="icon-wrapper"><div class="ans-job-icon" aria-label="任务点未完成"></div></div><iframe src="about:blank#/ananas/modules/video/index.html"></iframe></div>'); chapter(root);
    await clock(async (advance) => {
      track(api.chapterLoop()); await advance(10000);
      assert(calls.join() === 'video', 'nested icon never reached its video iframe');
      api.setPaused(true); await advance(1000);
    });
  });
  await test('a completed sibling task never completes the current task', (make) => {
    const root = make(taskHTML('pdf') + taskHTML('video', true));
    const scope = api.taskJobScope(root.querySelector('iframe'));
    assert(scope === root.firstElementChild && !api.scopeJobComplete(scope), 'sibling marker leaked');
    root.querySelector('.ans-job-icon').remove();
    assert(api.taskJobScope(root.querySelector('iframe')) === null, 'unmarked frame inherited a sibling marker');
  });
  await test('chapter engine calls the real video player and waits for completion before navigating', async (make, calls, stubs) => {
    const root = make('<div class="task"><div><div class="ans-job-icon ans-job-video ans-job-icon-clear" aria-label="任务点未完成"></div></div><iframe src="about:blank#/ananas/modules/video/index.html"></iframe></div><button class="nextChapter">next</button>'); chapter(root);
    const frame = root.querySelector('iframe'), icon = root.querySelector('.ans-job-icon');
    const doc = document.implementation.createHTMLDocument(); doc.body.innerHTML = '<video id="course-video"></video>';
    let playCalls = 0, clicks = 0, paused = true;
    const player = { play() { playCalls++; paused = false; }, paused: () => paused,
      muted() {}, playbackRate() {}, on() {}, off() {} };
    doc.querySelector('video').player = player;
    Object.defineProperties(frame, {
      contentDocument: { configurable: true, value: { readyState: 'complete', URL: 'https://fixture.example/video' } },
      contentWindow: { configurable: true, value: { document: doc } }
    });
    root.querySelector('button').onclick = () => clicks++;
    stubs.enableRealVideo(); api.setConfig({ autoVideoEnd: false, dailyLimitMinutes: 0 });
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(10000);
      assert(playCalls > 0 && !state.done && !clicks, 'chapter skipped playback or failed to call the actual player');
      icon.setAttribute('aria-label', '任务点已完成'); await advance(6000);
      assert(state.done && state.value === true && clicks === 1, 'confirmed video never completed its chapter');
    });
  });
  await test('task waits through 90 seconds of lag until its own marker changes', async (make) => {
    const root = make(taskHTML('pdf'));
    await clock(async (advance) => {
      const state = track(api.waitForTaskCompletion(root.querySelector('iframe')));
      await advance(90000); assert(!state.done, 'lag treated as completion');
      root.querySelector('.ans-job-icon').classList.add('ans-job-icon-clear');
      root.querySelector('.ans-job-icon').setAttribute('aria-label', '任务点已完成');
      await advance(1000); assert(state.done && !state.error, 'late marker missed');
    });
  });
  await test('completion timeout reports pending and does not invent a success', async (make) => {
    const root = make(taskHTML('pdf'));
    await clock(async (advance) => {
      const state = track(api.waitForTaskCompletion(root.querySelector('iframe')));
      await advance(180000); assert(state.done && state.error?.message.includes('尚未收到'), 'timeout became success');
    });
  });
  await test('configured confirmation timeout controls the actual pending task wait', async (make) => {
    const root = make(taskHTML('pdf')); api.setConfig({ taskConfirmTimeoutSeconds: 4 });
    await clock(async (advance) => {
      const state = track(api.waitForTaskCompletion(root.querySelector('iframe')));
      await advance(3000); assert(!state.done, 'custom confirmation timeout too early');
      await advance(1000); assert(state.error?.message.includes('尚未收到'), 'custom confirmation timeout ignored');
    });
  });
  await test('configured load timeout controls iframe loading instead of using 180 seconds', async () => {
    api.setConfig({ taskLoadTimeoutSeconds: 2 });
    await clock(async (advance) => {
      const state = track(api.waitIframeLoaded({ contentDocument: { readyState: 'loading' } }));
      await advance(1800); assert(!state.done, 'custom load timeout too early');
      await advance(600); assert(state.error?.message.includes('加载超时'), 'custom load timeout ignored');
    });
  });
  await test('replacement task icon is re-read instead of trusting the old node', async (make) => {
    const root = make(taskHTML('pdf'));
    await clock(async (advance) => {
      const icon = root.querySelector('.ans-job-icon');
      const state = track(api.waitForTaskCompletion(root.querySelector('iframe'), icon));
      await advance(1000); icon.outerHTML = '<div class="ans-job-icon ans-job-icon-clear"></div>';
      await advance(1000); assert(state.done && !state.error, 'replacement marker missed');
    });
  });
  await test('removed module counts only when its surviving container is marked complete', async (make) => {
    const root = make(taskHTML('work'));
    await clock(async (advance) => {
      const frame = root.querySelector('iframe'); const state = track(api.waitForTaskCompletion(frame));
      frame.remove(); await advance(1000); assert(!state.done, 'removed frame became success');
      root.querySelector('.ans-job-icon').setAttribute('aria-label', '任务点已完成');
      await advance(1000); assert(state.done && !state.error, 'surviving completion missed');
    });
  });
  await test('pause releases pending confirmation without starting another task', async (make) => {
    const root = make(taskHTML('pdf'));
    await clock(async (advance) => {
      const state = track(api.waitForTaskCompletion(root.querySelector('iframe')));
      api.setPaused(true); await advance(1000); assert(state.error?.message.includes('已暂停'), 'pause ignored');
    });
  });
  await test('about:blank complete state is ignored until the real iframe document loads', async () => {
    await clock(async (advance) => {
      const frame = { contentDocument: { readyState: 'complete', URL: 'about:blank' } };
      const state = track(api.waitIframeLoaded(frame));
      await advance(90000); assert(!state.done, 'about:blank was ready');
      frame.contentDocument = { readyState: 'complete', URL: 'https://fixture.example/cards' };
      await advance(200); assert(state.done && !state.error, 'loaded page was ignored');
    });
  });
  await test('chapter waits for delayed task insertion and a stable content window', async (make) => {
    const root = make(''); const frame = chapter(root);
    await clock(async (advance) => {
      const state = track(api.waitChapterReady(frame));
      await advance(30000); assert(!state.done, 'empty chapter was ready');
      root.insertAdjacentHTML('beforeend', taskHTML('pdf'));
      await advance(2000); assert(!state.done, 'task list stability check skipped');
      await advance(2000); assert(state.done && !state.error, 'delayed task not discovered');
    });
  });
  for (const type of ['pdf', 'work', 'video', 'audio', 'img']) {
    await test(type + ' action must wait for a task marker before returning', async (make, calls) => {
      const root = make(taskHTML(type));
      await clock(async (advance) => {
        const state = track(api.processChapterFrame(root.querySelector('iframe'), window));
        await advance(20000); assert(calls.length === 1 && !state.done, 'action completion advanced task');
        root.querySelector('.ans-job-icon').classList.add('ans-job-icon-clear');
        root.querySelector('.ans-job-icon').setAttribute('aria-label', '任务点已完成');
        await advance(1000); assert(state.done && !state.error, 'confirmed action stayed pending');
      });
    });
  }
  await test('visible platform limit leaves the video pending and never calls playback', async (make, calls) => {
    const root = make('<p>今日视频任务点完成数已达上限</p>' + taskHTML('video'));
    const state = track(api.processChapterFrame(root.querySelector('iframe'), window)); await flush();
    assert(state.error?.message.includes('已达上限') && !calls.length, 'actual limit was ignored');
  });
  await test('empty chapter never clicks next even after the loading timeout', async (make) => {
    const root = make('<button class="nextChapter">next</button>'); chapter(root);
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(185000);
      assert(state.done && state.value === false && !clicks, 'empty chapter skipped forward');
    });
  });
  await test('explicit visible no-content chapter advances immediately without the task timeout', async (make, calls) => {
    const root = make('<p>暂<span>无</span>内容</p><button class="nextChapter">next</button>'); chapter(root);
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(1000);
      assert(state.done && state.value === true && clicks === 1 && !calls.length, 'explicit empty chapter waited or did not advance');
    });
  });
  await test('real nullpage with a hidden empty auditionAudio advances via the platform next button', async (make, calls) => {
    const root = make('<div class="ans-cc" id="pageDiv"><div class="nullpage"><dl><dt><img src="data:,"></dt><dd>暂无内容</dd></dl></div></div><audio id="auditionAudio" preload="auto" controls autobuffer src="" style="display:none"></audio><div id="prevNextFocusNext" class="jb_btn" role="button">下一节</div>'); chapter(root);
    let clicks = 0; root.querySelector('#prevNextFocusNext').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(1000);
      assert(state.done && state.value === true && clicks === 1 && !calls.length, 'empty auxiliary audio blocked real nullpage navigation');
    });
  });
  await test('a hidden task audio or an audition control with a source still prevents skipping', (make) => {
    const root = make('<div class="nullpage"><dd>暂无内容</dd></div><audio id="audio_html5_api" src="" style="display:none"></audio>');
    assert(!api.chapterHasNoContent(window), 'hidden pending audio task was ignored');
    const audio = root.querySelector('audio'); audio.id = 'auditionAudio'; audio.setAttribute('src', 'data:audio/wav;base64,AA==');
    assert(!api.chapterHasNoContent(window), 'audio with a source was ignored');
    audio.removeAttribute('src'); audio.innerHTML = '<source src="data:audio/wav;base64,AA==">';
    assert(!api.chapterHasNoContent(window), 'nested source was ignored');
  });
  await test('hidden no-content hints and assistant logs do not authorize an empty chapter jump', async (make) => {
    make('<div><p hidden>暂无内容</p><div style="display:none"><p>暂无内容</p></div><div style="visibility:hidden"><p>暂无内容</p></div><div id="cx-panel"><p>暂无内容</p></div><template>暂无内容</template><p>本题题干：暂无内容</p></div>');
    assert(!api.chapterHasNoContent(window), 'hidden or incidental text counted as no-content');
  });
  await test('no-content text beside an unfinished video does not skip that task', async (make, calls) => {
    const root = make('<p>暂无内容</p>' + taskHTML('video') + '<button class="nextChapter">next</button>'); chapter(root);
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(10000);
      assert(calls.join() === 'video' && !state.done && !clicks, 'local empty hint skipped a real video');
      api.setPaused(true); await advance(1000);
    });
  });
  await test('no-content handling still respects disabled automatic navigation and pause', async (make) => {
    const root = make('<p>暂无内容。</p><button class="nextChapter">next</button>'); chapter(root);
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    api.setConfig({ autoJump: false });
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(1000);
      assert(state.done && state.value === true && !clicks, 'autoJump false was ignored');
      api.setConfig({ autoJump: true }); api.setPaused(true);
      const paused = track(api.chapterLoop()); await advance(1000);
      assert(paused.done && !clicks, 'pause was ignored');
    });
  });
  await test('no-content placeholder inside a busy loading region stays pending', (make) => {
    make('<div aria-busy="true"><p>暂无内容</p></div>');
    assert(!api.chapterHasNoContent(window), 'loading placeholder counted as empty content');
  });
  await test('chapter processes tasks in order and advances only after every completion marker', async (make, calls) => {
    const root = make(taskHTML('pdf') + taskHTML('work') + '<button class="nextChapter">next</button>'); chapter(root);
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(10000);
      assert(calls.join() === 'pdf' && !clicks, 'next task began before first completion');
      root.querySelectorAll('.ans-job-icon')[0].classList.add('ans-job-icon-clear');
      root.querySelectorAll('.ans-job-icon')[0].setAttribute('aria-label', '任务点已完成'); await advance(5000);
      assert(calls.join() === 'pdf,work' && !clicks, 'work order incorrect or early chapter jump');
      root.querySelectorAll('.ans-job-icon')[1].setAttribute('aria-label', '任务点已完成'); await advance(5000);
      assert(state.done && state.value === true && clicks === 1, 'chapter failed to advance after confirmation');
    });
  });
  await test('new card without a task marker stays on the current section', async (make, calls) => {
    const root = make('<iframe src="about:blank#/ananas/modules/pdf/index.html"></iframe><button class="nextChapter">next</button>'); chapter(root);
    let clicks = 0; root.querySelector('button').onclick = () => clicks++;
    await clock(async (advance) => {
      const state = track(api.chapterLoop()); await advance(190000);
      assert(calls.join() === 'pdf' && state.value === false && !clicks, 'no-marker card advanced');
    });
  });
  await test('watcher retries the same chapter after lag timeout instead of losing its URL', async (make, calls) => {
    const root = make(''); chapter(root);
    await clock(async (advance) => {
      api.startWatch(); await advance(190000);
      root.insertAdjacentHTML('beforeend', taskHTML('pdf'));
      await advance(40000);
      assert(calls.join() === 'pdf', 'same URL was never retried');
      api.setPaused(true); await advance(1000);
    });
  });
  await test('configured retry interval and stable wait take effect in the watcher', async (make, calls) => {
    const root = make(''); chapter(root);
    api.setConfig({ taskLoadTimeoutSeconds: 2, taskStableSeconds: 1, taskRetrySeconds: 5 });
    await clock(async (advance) => {
      api.startWatch(); await advance(7000);
      root.insertAdjacentHTML('beforeend', taskHTML('pdf'));
      await advance(3000); assert(!calls.length, 'retry interval ignored');
      await advance(5000); assert(calls.join() === 'pdf', 'custom retry or stable wait ignored');
      api.setPaused(true); await advance(1000);
    });
  });
  const out = document.createElement('pre'); out.id = 'result'; out.textContent = results.join('\n'); document.body.replaceChildren(out);
}

const browser = process.env.TEST_BROWSER || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
if (!browser) throw new Error('Set TEST_BROWSER to a Chromium executable');
const tempRoot = path.resolve(os.tmpdir());
const temp = fs.mkdtempSync(path.join(tempRoot, 'cx-tasks-'));
try {
  const html = path.join(temp, 'test.html');
  const body = instrumented + '\nwindow.addEventListener("load", () => (' + runTests.toString() + ')());';
  fs.writeFileSync(html, '<!doctype html><meta charset="utf-8"><body><script>' + body.replace(/<\/script/gi, '<\\/script') + '</script>');
  const run = spawnSync(browser, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--virtual-time-budget=15000', '--user-data-dir=' + path.join(temp, 'profile'), '--dump-dom', require('node:url').pathToFileURL(html).href], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  const match = (run.stdout || '').match(/<pre id="result">([\s\S]*?)<\/pre>/);
  if (!match) throw new Error('Browser did not return results: ' + (run.error || run.stderr || run.stdout));
  console.log(match[1]);
  if (match[1].includes('FAIL ')) process.exitCode = 1;
} finally {
  if (path.dirname(path.resolve(temp)) !== tempRoot || !path.basename(temp).startsWith('cx-tasks-')) throw new Error('Unexpected test cleanup path');
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
