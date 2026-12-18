const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const source = fs.readFileSync(path.join(__dirname, '..', '学习通刷课助手.user.js'), 'utf8');
const route = source.indexOf('  /* ==================== 路由 ==================== */');
if (route < 0) throw new Error('Cannot locate userscript route');
const instrumented = source.slice(0, route) + '\nwindow.testApi = { OCS_FONT, decodeFont, fontChecks, applyDecodedText, hasEncryptedText, workTask, extractQuizQuestion, extractWorkQuestion, setQuizAnswer, parseAIAnswer, prepareAIQuestion, channelAI, aiChecks, answerNow, exportDiagnostics, snapshotDOMDocument, snapshotDOMTree, scanQuestionFrames, solveElement, initPanel, showConfigUI, log, setAnswers(fn) { getAnswers = fn; }, setConfig(cfg) { Object.assign(CONFIG, cfg); } };\n})();';
async function runTests() {
  const { applyDecodedText, extractQuizQuestion, extractWorkQuestion, setQuizAnswer } = window.testApi;
  const results = [];
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const fixture = (html) => { const el = document.createElement('div'); el.innerHTML = html; document.body.append(el); return el; };
  const declaredFont = (doc, family = 'font-cxsecret') => {
    const face = new doc.defaultView.FontFace(family, 'url("data:font/woff2;base64,AA==")');
    doc.fonts.add(face); return face;
  };
  const test = (name, fn) => { try { fn(); results.push('PASS ' + name); } catch (e) { results.push('FAIL ' + name + ': ' + e.message); } };
  const quiz = (type, work = false) => fixture(`<input name="answertype1" value="${type}"><div class="${work ? 'mark_name' : 'Zy_TItle'}">题干</div><ul>${['甲', '乙', '丙'].map((t, i) => `<li><input type="${type === '1' ? 'checkbox' : 'radio'}" name="answer${Math.random()}" value="${i}"><span class="${work ? 'answer_p' : 'after'}">${t}</span></li>`).join('')}</ul>`);
  test('decode preserves nodes, listeners, images, line breaks and nested markup', () => {
    const el = fixture('<div class="font-cxsecret">甲<span class="font-cxsecret">乙</span><input type="radio"><img src="data:,"><br></div>');
    const input = el.querySelector('input'); let clicks = 0; input.addEventListener('click', () => clicks++);
    applyDecodedText([...el.querySelectorAll('.font-cxsecret')], new Map([['甲', '乙'], ['乙', '丙']]));
    assert(el.textContent === '乙丙', 'mapping cascaded or nested node processed twice');
    assert(el.querySelector('input') === input && el.querySelector('img') && el.querySelector('br'), 'DOM replaced');
    input.click(); assert(clicks === 1, 'listener lost');
    assert(!el.querySelector('.font-cxsecret'), 'encrypted class retained');
  });
  test('old quiz selects B once and rerun is idempotent', () => {
    const el = quiz('0'); let clicks = 0;
    el.querySelectorAll('input[type=radio]').forEach((n) => { n.name = 'single-old'; n.addEventListener('click', () => clicks++); });
    const q = extractQuizQuestion(el);
    assert(setQuizAnswer(['B'], q, el, window), 'selection failed');
    assert(el.querySelectorAll('input[type=radio]')[1].checked, 'wrong option');
    assert(setQuizAnswer(['B'], q, el, window) && clicks === 1, 'duplicate clicks');
    assert(setQuizAnswer(['C'], q, el, window), 'old radio not replaced');
  });
  test('work answer_p mapping ignores unrelated li', () => {
    const el = quiz('0', true); const extra = document.createElement('li'); extra.textContent = '说明'; el.prepend(extra);
    el.querySelectorAll('input[type=radio]').forEach((n) => n.name = 'single-work');
    const q = extractWorkQuestion(el);
    assert(q.options.join(',') === '甲,乙,丙', 'option index mismatch');
    assert(setQuizAnswer(['B'], q, el, window) && el.querySelectorAll('input[type=radio]')[1].checked, 'wrong work option');
  });
  test('chapter judgment selects custom true/false rows from diagnostics', () => {
    const el = fixture('<input name="answertype1" value="3"><div class="Zy_TItle">题干</div><ul><li class="before-after"><span class="num_option">B</span><span class="after">错</span></li><li class="before-after"><span class="num_option">A</span><span class="after">对</span></li></ul>');
    const rows = [...el.querySelectorAll('li')];
    let clicks = 0;
    rows.forEach((row) => {
      row.onclick = () => {
        clicks++;
        rows.forEach((option) => option.querySelector('.num_option').classList.toggle('check_answer', option === row));
      };
    });
    const q = extractQuizQuestion(el);
    assert(setQuizAnswer(['错误'], q, el, window) && rows[0].querySelector('.check_answer'), 'false option was not selected');
    assert(setQuizAnswer(['错误'], q, el, window) && clicks === 1, 'rerun clicked the same option');
    assert(setQuizAnswer(['正确'], q, el, window) && rows[1].querySelector('.check_answer') && !rows[0].querySelector('.check_answer'), 'true option did not replace false');
  });
  test('work judgment supports legacy radio values', () => {
    const el = fixture('<input name="answertype1" value="3"><div class="mark_name">题干</div><ul><li><input type="radio" name="judgment" value="true"><span class="answer_p">A</span></li><li><input type="radio" name="judgment" value="false"><span class="answer_p">B</span></li></ul>');
    const radios = el.querySelectorAll('input[type=radio]');
    assert(setQuizAnswer(['False'], extractWorkQuestion(el), el, window) && radios[1].checked && !radios[0].checked, 'legacy radio not selected');
  });
  test('judgment rejects ambiguous answers and verifies custom clicks', () => {
    const el = fixture('<input name="answertype1" value="3"><div class="Zy_TItle">题干</div><ul><li class="before-after"><span class="after">对</span></li><li class="before-after"><span class="after">错</span></li></ul>');
    let clicks = 0;
    el.querySelectorAll('li').forEach((row) => { row.onclick = () => clicks++; });
    const q = extractQuizQuestion(el);
    assert(!setQuizAnswer(['正确', '错误'], q, el, window) && clicks === 0, 'ambiguous answer attempted a click');
    assert(!setQuizAnswer(['错误'], q, el, window) && clicks === 1, 'unverified click counted as a successful fill');
  });
  test('AI judgment distinguishes negations and declines unrecognized responses', () => {
    const { parseAIAnswer } = window.testApi;
    assert(parseAIAnswer('3', '答案：不正确。')[0] === '错误', 'negation flipped the answer');
    assert(parseAIAnswer('3', 'TRUE')[0] === '正确', 'uppercase boolean not accepted');
    assert(!parseAIAnswer('3', '无法确定').length, 'unrecognized response was treated as false');
  });
  test('AI choices reject image errors and explanations instead of extracting arbitrary letters', () => {
    const { parseAIAnswer } = window.testApi;
    assert(!parseAIAnswer('0', 'Image input is not supported').length
      && !parseAIAnswer('0', 'The answer may be B').length && !parseAIAnswer('0', 'AB').length, 'error text became an option');
    assert(parseAIAnswer('0', '答案：**B**。').join('') === 'B'
      && parseAIAnswer('1', 'Answer: A, C').join('') === 'AC', 'valid answer format rejected');
  });
  test('multi choice replaces stale selection and remains selected on rerun', () => {
    const el = quiz('1'); const inputs = [...el.querySelectorAll('input[type=checkbox]')]; inputs[0].checked = true;
    const q = extractQuizQuestion(el);
    assert(setQuizAnswer(['BC'], q, el, window), 'multi selection failed');
    assert(!inputs[0].checked && inputs[1].checked && inputs[2].checked, 'wrong multi state');
    assert(setQuizAnswer(['BC'], q, el, window), 'rerun cleared selection');
  });
  test('custom row handler receives one click', () => {
    const el = fixture('<input name="answertype1" value="0"><div class="Zy_TItle">题干</div><ul><li><input type="radio"><div class="answerBg"><span class="after">甲</span></div></li></ul>');
    const row = el.querySelector('li'); let clicks = 0;
    row.addEventListener('click', () => { clicks++; row.querySelector('input').checked = true; });
    assert(setQuizAnswer(['A'], extractQuizQuestion(el), el, window) && clicks === 1, 'double click');
  });
  test('decorative container falls back to native input only when necessary', () => {
    const el = fixture('<div class="Zy_TItle">题干</div><ul><li><div class="answerBg"></div><input type="radio"><span class="after">甲</span></li></ul>');
    let clicks = 0; el.querySelector('input').addEventListener('click', () => clicks++);
    assert(setQuizAnswer(['A'], extractQuizQuestion(el), el, window) && clicks === 1, 'native fallback failed');
  });
  test('missing and disabled controls are not reported as success', () => {
    const el = quiz('0'); el.querySelectorAll('input[type=radio]')[1].disabled = true;
    assert(!setQuizAnswer(['B'], extractQuizQuestion(el), el, window), 'disabled control counted');
    const noInput = fixture('<div class="Zy_TItle">题干</div><ul><li><span class="after">甲</span></li></ul>');
    assert(!setQuizAnswer(['A'], extractQuizQuestion(noInput), noInput, window), 'unverified click counted');
  });
  test('ambiguous single answer is rejected', () => {
    const el = quiz('0'); assert(!setQuizAnswer(['AB'], extractQuizQuestion(el), el, window), 'ambiguous single accepted');
  });
  test('empty text does not shift remaining option indexes', () => {
    const el = quiz('0'); el.querySelector('.after').textContent = '';
    el.querySelectorAll('input[type=radio]').forEach((n) => n.name = 'single-empty');
    assert(setQuizAnswer(['B'], extractQuizQuestion(el), el, window) && el.querySelectorAll('input[type=radio]')[1].checked, 'index shifted');
  });
  const testAsync = async (name, fn) => { try { await fn(); results.push('PASS ' + name); } catch (e) { results.push('FAIL ' + name + ': ' + e.message); } };
  test('quiz and work preserve image positions, lazy URLs, formula signs and iframe base URL', () => {
    for (const work of [false, true]) {
      const el = fixture(`<div class="${work ? 'mark_name' : 'Zy_TItle'}">函数<img src="/formula.png">的值</div><ul><li><span class="${work ? 'answer_p' : 'after'}">-<img class="ans-latex-moudle" data="%22%5C%5Cfrac%7B1%7D%7B3%7D%22" data-original="//p.ananas.chaoxing.com/fraction.png" src="data:,">x<sup>2</sup></span></li><li><span class="${work ? 'answer_p' : 'after'}"><img data-src="../b.png"></span></li></ul>`);
      const q = work ? extractWorkQuestion(el) : extractQuizQuestion(el);
      q.baseUrl = 'https://course.chaoxing.com/frame/page.html';
      const prepared = window.testApi.prepareAIQuestion(q);
      assert(prepared.images.length === 3 && prepared.images[0].url === 'https://course.chaoxing.com/formula.png'
        && prepared.images[1].url === 'https://p.ananas.chaoxing.com/fraction.png'
        && prepared.images[2].url === 'https://course.chaoxing.com/b.png', 'image URL missing or resolved against the wrong frame');
      assert(prepared.question.options[0].startsWith('-[选项A图片1]') && prepared.question.options[0].includes('\\frac{1}{3}')
        && prepared.question.options[0].includes('x^(2)') && prepared.question.options[1] === '[选项B图片1]', 'formula sign, exponent or option position lost');
      assert(!prepared.question.question.includes('<img') && el.querySelectorAll('img').length === 3, 'raw HTML leaked or page DOM mutated');
      el.remove();
    }
  });
  await testAsync('panel layout and real-time balance query', async () => {
    const api = window.testApi;
    api.setConfig({aiKey:'fixture',aiUrl:'https://api.deepseek.com/v1/chat/completions'});
    api.initPanel();
    const panel=document.getElementById('cx-panel');
    const logs=document.getElementById('cxLogs');
    logs.textContent='fixture '.repeat(300);
    assert(logs.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom + 1,'log area clipped');
    logs.textContent='';
    api.showConfigUI();
    let calls=0;
    window.GM_xmlhttpRequest = r => {
      calls++;
      assert(r.url==='https://api.deepseek.com/user/balance' && r.method==='GET' && !r.data, 'wrong balance endpoint');
      r.onload({status:200,responseText:JSON.stringify({is_available:true,balance_infos:[{currency:'CNY',total_balance:'8.13'}]})});
    };
    try {
      await document.getElementById('cfgProbe').onclick();
      assert(calls===1 && document.getElementById('cfgProbeResult').textContent.includes('8.13 CNY'), 'balance not displayed');
    } finally { document.getElementById('cfgClose').click(); delete window.GM_xmlhttpRequest; }
  });
  await testAsync('400 image fetch error retries with inline data and no API token sent to image host', async () => {
    const api = window.testApi;
    const q={question:'<img src="https://p.ananas.chaoxing.com/q.png">',type:'0',options:['AA','BB']};
    let posts=0, gets=0;
    window.GM_xmlhttpRequest = r => {
      if (r.method==='GET') {
        gets++;
        assert(!r.headers && r.anonymous && r.url.includes('chaoxing.com/'),'image auth leak');
        return r.onload({status:200,response:new Uint8Array([137,80,78,71,13,10,26,10,0]).buffer});
      }
      if (++posts===1) return r.onload({status:400,responseText:'Failed to download image from source'});
      assert(r.data.includes('data:image/png;base64,'),'no inline image');
      r.onload({status:200,responseText:JSON.stringify({choices:[{message:{content:'B'}}]})});
    };
    try {
      const result=await api.channelAI(q);
      assert(result.answer.join('')==='B' && posts===2 && gets===1,'retry failed');
    } finally { delete window.GM_xmlhttpRequest; }
  });
  await testAsync('image failure never fetches arbitrary URLs or submits text without an image', async () => {
    let calls=0;
    window.GM_xmlhttpRequest=r=>{calls++;r.onload({status:400,responseText:'Failed to download image'});};
    try {
      const answer=await window.testApi.channelAI({type:'0',question:'<img src="https://localhost/secret">',options:['a','b']});
      assert(!answer.answer.length && calls===1,'unsafe or unlimited retry');
    } finally {delete window.GM_xmlhttpRequest;}
  });
  for (const mode of ['partial','changed','missing','late','complete']) {
    await testAsync('submission guard '+mode,async()=>{
      const api=window.testApi;
      const frame=document.createElement('iframe'); document.body.append(frame);
      const inner=frame.contentDocument.createElement('iframe'); frame.contentDocument.body.append(inner);
      const doc=inner.contentDocument;
      doc.body.innerHTML=[1,2,3].map(i=>'<div class="TiMu"><div class="Zy_TItle">题目'+i+'</div><ul><li><input type="radio" name="r'+i+'"><span class="after">甲</span></li><li><input type="radio" name="r'+i+'"><span class="after">乙</span></li></ul></div>').join('');
      if(mode==='missing')doc.body.insertAdjacentHTML('beforeend','<div class="TiMu"></div>');
      let submits=0, count=0;
      inner.contentWindow.btnBlueSubmit=()=>submits++;
      api.setConfig({aiEnabled:true,aiKey:'fixture',useTiku:false,autoSubmit:true,minAccuracy:0.6,answerIntervalMin:0,answerIntervalMax:0,submitDelayMin:mode==="late"?0.4:0,submitDelayMax:mode==="late"?0.4:0});
      window.GM_xmlhttpRequest=r=>{
        count++;
        if(mode==='late' && count===3) setTimeout(()=>doc.querySelector('input:checked').checked=false,50);
        if(mode==='changed' && count===3)doc.querySelector('input:checked').checked=false;
        if(mode==='partial' && count===3)return r.onload({status:500,responseText:'error'});
        r.onload({status:200,responseText:JSON.stringify({choices:[{message:{content:'B'}}]})});
      };
      try {
        await api.workTask(frame);
        assert(count===3 && submits===(mode==='complete'?1:0),'requests='+count+', submits='+submits);
      } finally {
        frame.remove(); delete window.GM_xmlhttpRequest;
        api.setConfig({autoSubmit:false,aiEnabled:false,aiKey:''});
      }
    });
  }
  for (const repeated of [false,true]) {
    await testAsync('402 available balance retry is bounded, repeated='+repeated,async()=>{
      const api=window.testApi; let probes=0,posts=0;
      api.setConfig({aiEnabled:true,aiKey:'fixture',aiUrl:'https://api.deepseek.com/v1/chat/completions'});
      window.GM_xmlhttpRequest=req=>{
        if(req.method==='GET'){
          probes++;
          return req.onload({status:200,responseText:JSON.stringify({is_available:true})});
        }
        if(++posts===1 || repeated)return req.onload({status:402,responseText:'Insufficient Balance'});
        req.onload({status:200,responseText:JSON.stringify({choices:[{message:{content:'A'}}]})});
      };
      try{
        const r=await api.channelAI({type:'0',question:'fixture',options:['1','2']});
        assert(posts===2 && probes===1 && r.answer.join('')===(repeated?'':'A'),'unexpected retries or wrong response');
        if(repeated)assert(document.getElementById('cxAiError').textContent.includes('余额可用'),'misleading 402 warning');
      }finally{
        delete window.GM_xmlhttpRequest;api.showConfigUI();document.getElementById('cfgSave').click();
      }
    });
  }
  await testAsync('402 stops repeats and saving credentials immediately restores answer requests', async () => {
    let count=0;
    const api=window.testApi, q={type:'0',question:'fixture',options:['a','b']};
    api.setConfig({aiEnabled:true,aiKey:'fixture-key',useTiku:false});
    window.GM_xmlhttpRequest = req => req.method==='GET' ?
      req.onload({status:200,responseText:JSON.stringify({is_available:false,balance_infos:[]})}) : req.onload(++count===1 ? {status:402,responseText:'Insufficient Balance'} :
      {status:200,responseText:JSON.stringify({choices:[{finish_reason:'stop',message:{content:'B'}}]})});
    try {
      await api.channelAI(q); await api.channelAI(q);
      assert(count===1,'repeated billing failures');
      api.showConfigUI(); document.getElementById('cfgAIKey').value='fixture-new';
      document.getElementById('cfgSave').click();
      assert((await api.channelAI(q)).answer.join('')==='B' && count===2,'stale cooldown');
    } finally { delete window.GM_xmlhttpRequest; }
  });
  await testAsync('official DeepSeek routes image questions to vision and keeps every image on retry', async () => {
    const q = { type: '0', question: '题干<img src="https://p.ananas.chaoxing.com/stem.png">',
      options: ['a', 'b', 'c', 'd'].map((x) => `<img src="https://p.ananas.chaoxing.com/${x}.png">`) };
    const requests = [];
    window.testApi.setConfig({ aiModel: 'deepseek-reasoner', aiVisionModel: '', aiUrl: 'https://api.deepseek.com/v1/chat/completions' });
    window.GM_xmlhttpRequest = (req) => {
      requests.push({ body: JSON.parse(req.data), timeout: req.timeout });
      req.onload({ status: 200, responseText: JSON.stringify({ usage: { completion_tokens: requests.length === 1 ? 16384 : 200 }, choices: [{
        finish_reason: requests.length === 1 ? 'length' : 'stop',
        message: requests.length === 1 ? { content: '', reasoning_content: 'fixture-reasoning' } : { content: 'B' }
      }] }) });
    };
    try {
      const result = await window.testApi.channelAI(q);
      assert(result.answer.join('') === 'B' && requests.length === 2, 'vision retry did not finish');
      for (const { body, timeout } of requests) {
        const content = body.messages[1].content;
        assert(body.model === 'deepseek-flash' && body.thinking.type === 'enabled', 'wrong image model');
        assert(content.filter((part) => part.type === 'image_url').length === 5 && content[0].text.includes('选项D图片1'), 'stem or option images dropped');
        assert(!JSON.stringify(content).includes('<img') && timeout >= 120000 && !('temperature' in body), 'HTML sent as text or short reasoning timeout');
      }
      assert(requests[0].body.max_tokens === 16384 && requests[1].body.max_tokens === 32768, 'reasoning budget not increased');
      const checks = window.testApi.aiChecks.slice(-2);
      assert(checks[0].reasoningChars > 0 && checks[0].contentChars === 0 && checks[0].finishReason === 'length'
        && checks[1].imageCount === 5, 'diagnostics cannot distinguish reasoning exhaustion from final text');
    } finally { delete window.GM_xmlhttpRequest; }
  });
  await testAsync('custom vision model uses the same endpoint and key, text questions keep the main model', async () => {
    const requests = [];
    window.testApi.setConfig({ aiUrl: 'https://fixture.example/v1/chat/completions', aiModel: 'text-fixture', aiVisionModel: 'vision-fixture', aiKey: 'fixture-key' });
    window.GM_xmlhttpRequest = (req) => {
      requests.push({ ...req, body: JSON.parse(req.data) });
      req.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'A' } }] }) });
    };
    try {
      await window.testApi.channelAI({ type: '0', question: '图<img src="https://fixture.example/a.png">', options: ['一', '二'] });
      await window.testApi.channelAI({ type: '0', question: '纯文字题', options: ['一', '二'] });
      assert(requests[0].body.model === 'vision-fixture' && Array.isArray(requests[0].body.messages[1].content)
        && requests[1].body.model === 'text-fixture' && typeof requests[1].body.messages[1].content === 'string', 'model routing wrong');
      assert(requests.every((r) => r.url === 'https://fixture.example/v1/chat/completions' && r.headers.Authorization === 'Bearer fixture-key'), 'endpoint or key changed');
      assert(requests[0].body.max_tokens === 1024 && requests[1].timeout === 30000, 'non-reasoning budgets changed');
    } finally {
      delete window.GM_xmlhttpRequest;
      window.testApi.setConfig({ aiUrl: 'https://api.deepseek.com/v1/chat/completions', aiModel: 'deepseek-reasoner', aiVisionModel: '' });
    }
  });
  await testAsync('invalid images and known text models never produce blind text-only requests', async () => {
    let calls = 0;
    window.GM_xmlhttpRequest = () => { calls++; throw new Error('unexpected request'); };
    try {
      const missing = await window.testApi.channelAI({ type: '0', question: '图<img src="data:,">', options: ['A'] });
      window.testApi.setConfig({ aiUrl: 'https://fixture.example/v1/chat/completions', aiModel: 'deepseek-reasoner', aiVisionModel: '' });
      const textOnly = await window.testApi.channelAI({ type: '0', question: '图<img src="https://fixture.example/a.png">', options: ['A'] });
      assert(!calls && !missing.answer.length && !textOnly.answer.length, 'blind request sent');
    } finally {
      delete window.GM_xmlhttpRequest;
      window.testApi.setConfig({ aiUrl: 'https://api.deepseek.com/v1/chat/completions' });
    }
  });
  await testAsync('saved short-answer limit updates the next prompt and rejects oversized text', async () => {
    const root = fixture('<div class="TiMu"><input type="hidden" name="answertype1" value="4"><div class="Zy_TItle">题干（至少800字）</div><textarea></textarea></div>');
    const el = root.firstElementChild;
    const field = el.querySelector('textarea');
    const defaultAnswer = '甲'.repeat(199) + '。';
    const shortened = '乙'.repeat(79) + '。';
    const tooLong = '乙'.repeat(80) + '。';
    const replies = [defaultAnswer, tooLong, shortened, tooLong, tooLong];
    const requests = [];
    let saved;
    window.testApi.setConfig({ aiEnabled: true, aiKey: 'fixture-key', useTiku: false });
    window.GM_xmlhttpRequest = (req) => {
      requests.push(JSON.parse(req.data));
      req.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: replies.shift() } }] }) });
    };
    window.GM_setValue = (key, value) => { if (key === 'cxConfig') saved = { ...value }; };
    try {
      window.testApi.showConfigUI();
      const setting = document.getElementById('cfgShortAnswerMaxChars');
      assert(setting.valueAsNumber === 200, 'missing default in settings');
      const q = extractQuizQuestion(el);
      const solve = () => window.testApi.solveElement(q, el, window);
      const result = await solve();
      assert(result.ok && field.value === defaultAnswer && requests[0].messages[1].content.includes('最多 200 字'), 'default limit was not applied to the prompt');
      setting.value = '80';
      document.getElementById('cfgSave').click();
      assert(saved?.shortAnswerMaxChars === 80, 'setting was not persisted');
      assert(saved.aiVisionModel === '', 'vision model setting was not persisted');
      const rewritten = await solve();
      assert(rewritten.ok && field.value === shortened && requests[1].messages[1].content.includes('最多 80 字')
        && requests[2].messages[1].content.includes('上次答复超出字数'), 'the saved limit was not applied on the next request or the oversized answer was written');
      const invalid = await solve();
      assert(!invalid.ok && field.value === shortened && requests.length === 5, 'repeated over-limit answer overwrote existing text');
    } finally {
      delete window.GM_xmlhttpRequest;
      delete window.GM_setValue;
      document.getElementById('cxCfgPanel')?.remove();
      window.testApi.setConfig({ aiEnabled: false, aiKey: '', shortAnswerMaxChars: 200 });
      root.remove();
    }
  });
  await testAsync('short answers retry clipped completions and never write reasoning text', async () => {
    const root = fixture('<div class="TiMu"><input type="hidden" name="answertype1" value="4"><div class="Zy_TItle">第一题</div><textarea></textarea></div><div class="TiMu"><input type="hidden" name="answertype2" value="4"><div class="Zy_TItle">第二题</div><textarea></textarea></div><div class="TiMu"><input type="hidden" name="answertype3" value="4"><div class="Zy_TItle">第三题</div><textarea></textarea></div>');
    const complete = ['这是第一题的完整答案。', '这是第二题的完整答案。', '这是第三题的完整答案。'];
    const incomplete = [
      { finish_reason: 'length', message: { content: '第一题被截断，' } },
      { finish_reason: 'stop', message: { content: null, reasoning_content: '需要先列提纲，再扩写正文' } },
      { message: { content: '兼容接口返回的正文、' } }
    ];
    const responses = incomplete.flatMap((choice, i) => [choice, { finish_reason: 'stop', message: { content: complete[i] } }]);
    const budgets = [];
    window.testApi.setConfig({ aiEnabled: true, aiKey: 'fixture-key', useTiku: false });
    window.GM_xmlhttpRequest = (req) => {
      budgets.push(JSON.parse(req.data).max_tokens);
      req.onload({ status: 200, responseText: JSON.stringify({ choices: [responses.shift()] }) });
    };
    try {
      for (const el of root.children) await window.testApi.solveElement(extractQuizQuestion(el), el, window);
      assert(!responses.length && budgets.every((budget, i) => budget > (i % 2 ? budgets[i - 1] : 300)), 'incomplete responses were not retried with a larger budget');
      assert([...root.querySelectorAll('textarea')].every((node, i) => node.value === complete[i]), 'partial text or reasoning was written');
    } finally { delete window.GM_xmlhttpRequest; root.remove(); }
  });
  await testAsync('two incomplete completions preserve the existing short answer', async () => {
    const root = fixture('<div class="questionLi"><input type="hidden" name="answertype1" value="4"><div class="mark_name">简答题</div><textarea>已有的手写答案。</textarea></div>');
    const el = root.firstElementChild;
    let calls = 0;
    window.GM_xmlhttpRequest = (req) => {
      calls++;
      req.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '只生成了部分正文。' } }] }) });
    };
    try {
      const result = await window.testApi.solveElement(extractWorkQuestion(el), el, window);
      assert(calls === 2 && !result.ok && !result.answers.length && el.querySelector('textarea').value === '已有的手写答案。', 'retry was unbounded or partial answer overwrote the existing answer');
    } finally {
      delete window.GM_xmlhttpRequest;
      window.testApi.setConfig({ aiEnabled: false, aiKey: '' });
      root.remove();
    }
  });
  await testAsync('OCS recognizes scrambled real glyphs with the official offline reference table', async () => {
    const style = document.createElement('style'); style.id = 'fixture-font';
    style.textContent = '@font-face{font-family:font-cxsecret;src:url("data:font/otf;base64,' + window.fontFixture + '")}';
    document.head.append(style);
    const el = fixture('<div class="font-cxsecret">奣<span class="font-cxsecret">奦奪奯</span><input type="radio"><img src="data:,"></div>');
    const input = el.querySelector('input'); let clicks = 0; input.addEventListener('click', () => clicks++);
    assert(await window.testApi.decodeFont(window), 'decryption failed');
    assert(el.textContent === '精神文化', 'wrong mapping: ' + el.textContent);
    assert(el.querySelector('input') === input && el.querySelector('img'), 'controls destroyed'); input.click();
    assert(clicks === 1 && !el.querySelector('.font-cxsecret'), 'listener lost or font marker retained');
    const report = window.testApi.fontChecks.get(document);
    assert(report.method === 'ocs-bitmap-frb2' && report.changedCharacters === 4 && report.details.length === 4, 'missing OCS diagnostic');
    el.remove();
  });
  await testAsync('OCS completes text decoding when image-only font markers remain', async () => {
    const el = fixture('<div class="font-cxsecret">奪奯</div><div class="font-cxsecret"><img src="data:,"></div>');
    const imageRoot = el.lastElementChild;
    try {
      assert(await window.testApi.decodeFont(window), 'image marker made successful decoding incomplete');
      assert(el.firstElementChild.textContent === '文化' && !window.testApi.hasEncryptedText(el), 'text not decoded');
      assert(imageRoot.classList.contains('font-cxsecret') && imageRoot.querySelector('img'), 'image markup changed');
      assert(window.testApi.fontChecks.get(document).skippedRoots === 1, 'skipped image root missing from diagnostics');
    } finally { el.remove(); }
  });
  await testAsync('OCS reuses a document font mapping for newly rendered encrypted text', async () => {
    const original = window.testApi.OCS_FONT.crackFont;
    window.testApi.OCS_FONT.crackFont = () => { throw new Error('cached glyph should not be recognized twice'); };
    const el = fixture('<div class="font-cxsecret">奪奯</div>');
    try { assert(await window.testApi.decodeFont(window), 'incremental decryption failed'); assert(el.textContent === '文化', 'cache mapping incorrect'); }
    finally { window.testApi.OCS_FONT.crackFont = original; el.remove(); document.getElementById('fixture-font').remove(); }
  });
  await testAsync('image-only quiz and work questions without a font send all images and retain option indexes', async () => {
    const requests = [];
    window.testApi.setConfig({ aiEnabled: true, aiKey: 'fixture-key', useTiku: false, aiModel: 'deepseek-reasoner', aiVisionModel: '' });
    window.GM_xmlhttpRequest = (req) => {
      requests.push(JSON.parse(req.data));
      req.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'C' } }] }) });
    };
    try {
      for (const work of [false, true]) {
        const el = fixture(`<input name="answertype1" value="0"><div class="${work ? 'mark_name' : 'Zy_TItle'} font-cxsecret">\n&nbsp;\u200b<img alt="题干图片" src="https://fixture.example/stem.png"></div><ul>${['1', '2', '<img src="https://fixture.example/c.png">', '<img src="https://fixture.example/d.png">'].map((value) => `<li class="font-cxsecret before-after"><input type="radio" name="image-${work}"><span class="num_option">ABCD</span><span class="${work ? 'answer_p' : 'after'}">${value}</span></li>`).join('')}</ul>`);
        const image = el.querySelector('img'), row = el.querySelectorAll('li')[2];
        let clicks = 0; row.addEventListener('click', () => { clicks++; row.querySelector('input').checked = true; });
        try {
          assert(await window.testApi.decodeFont(window), 'image-only document required a font definition');
          const report = window.testApi.fontChecks.get(document);
          assert(!report.error && report.skippedRoots === 5 && report.totalCharacters === 0, 'false font error in diagnostics');
          const q = work ? extractWorkQuestion(el) : extractQuizQuestion(el);
          assert(!q.encrypted, 'image-only question marked encrypted');
          assert((await window.testApi.solveElement(q, el, window)).ok, 'image-only selection failed');
          assert(el.querySelectorAll('input[type=radio]')[2].checked && clicks === 1, 'option indexes or handlers changed');
          assert(el.querySelector('img') === image && row.classList.contains('font-cxsecret'), 'page markup replaced');
        } finally { el.remove(); }
      }
      assert(requests.length === 2 && requests.every((body) => body.model === 'deepseek-flash'
        && body.messages[1].content.filter((part) => part.type === 'image_url').length === 3), 'images lost before vision request');
    } finally { delete window.GM_xmlhttpRequest; window.testApi.setConfig({ aiEnabled: false, aiKey: '' }); }
  });
  await testAsync('five image formula rows with Chinese instructions and type labels need no absent font', async () => {
    const root = fixture(Array.from({ length: 5 }, (_, i) => `<div class="questionLi"><input type="hidden" name="answertype${i}" value="0"><div class="mark_name font-cxsecret"><span>【单选题】</span>求<img src="https://fixture.example/stem-${i}.png">（ ）<span>（20.0分）</span></div><ul>${['1', '2', '<img src="https://fixture.example/c.png">', '<img src="https://fixture.example/d.png">'].map((value, j) => `<li class="font-cxsecret before-after"><input type="radio" name="formula-${i}"><span class="num_option">${'ABCD'[j]}</span><a class="answer_p">${value}</a></li>`).join('')}</ul></div>`).join(''));
    const requests = [];
    window.testApi.setConfig({ aiEnabled: true, aiKey: 'fixture-key', useTiku: false });
    window.GM_xmlhttpRequest = (req) => {
      requests.push(JSON.parse(req.data));
      req.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'C' } }] }) });
    };
    try {
      assert(await window.testApi.decodeFont(window), 'plain Chinese instruction was classified as a failed font');
      const report = window.testApi.fontChecks.get(document);
      assert(!report.error && report.roots === 25 && report.skippedRoots === 25, 'five title roots still need decryption');
      for (const el of root.children) {
        const q = extractWorkQuestion(el);
        assert(!q.encrypted && q.question.startsWith('求'), 'Chinese stem was blocked or dropped');
        assert((await window.testApi.solveElement(q, el, window)).ok
          && el.querySelectorAll('input[type=radio]')[2].checked, 'formula answer did not retain option C');
      }
      assert(requests.length === 5 && requests.every((body) => body.messages[1].content[0].text.includes('求')
        && body.messages[1].content.filter((part) => part.type === 'image_url').length === 3), 'plain instruction or formula images lost');
    } finally { delete window.GM_xmlhttpRequest; root.remove(); window.testApi.setConfig({ aiEnabled: false, aiKey: '' }); }
  });
  test('unbacked font classes preserve ordinary Chinese and full-width formula punctuation', () => {
    const root = fixture('<div class="font-cxsecret"><div class="TiMu"><div class="Zy_TItle">【单选题】若<img src="https://fixture.example/stem.png">，则结果为（　）</div><ul><li><span class="after">π</span></li><li><span class="after">不存在</span></li></ul></div></div>');
    try {
      const q = extractQuizQuestion(root.querySelector('.TiMu'));
      assert(!q.encrypted && q.question.startsWith('若') && q.options[1] === '不存在', 'unbacked marker blocked readable Unicode text');
    } finally { root.remove(); }
  });
  await testAsync('font detection scopes inherited markers to each question and checks dynamically added text', async () => {
    const face = declaredFont(document);
    const root = fixture('<div class="font-cxsecret"><div class="TiMu"><div class="Zy_TItle"><img src="https://fixture.example/stem.png"></div></div><div class="TiMu"><div class="Zy_TItle">奣<img src="https://fixture.example/mixed.png"></div></div><textarea>奣</textarea></div>');
    const script = document.createElement('script'); script.type = 'application/json'; script.textContent = '奣';
    root.firstElementChild.append(script);
    const [image, mixed] = root.querySelectorAll('.TiMu');
    try {
      assert(!window.testApi.hasEncryptedText(image) && window.testApi.hasEncryptedText(mixed), 'sibling text contaminated inherited marker detection');
      assert(!extractQuizQuestion(image).encrypted && extractQuizQuestion(mixed).encrypted, 'mixed image/text classification wrong');
      mixed.remove();
      assert(await window.testApi.decodeFont(window), 'script or textarea content treated as question text');
      image.querySelector('.Zy_TItle').append('奣');
      assert(window.testApi.hasEncryptedText(image) && !await window.testApi.decodeFont(window), 'new encrypted text bypassed the font guard');
    } finally { root.remove(); document.fonts.delete(face); }
  });
  await testAsync('a declared font with a different family still blocks unresolved text and is checked afresh', async () => {
    const face = declaredFont(document, 'course-cipher');
    const root = fixture('<div class="font-cxsecret" style="font-family:course-cipher">奣<img src="https://fixture.example/formula.png"></div>');
    try {
      assert(window.testApi.hasEncryptedText(root) && !await window.testApi.decodeFont(window), 'external or script font bypassed decoding');
      document.fonts.delete(face);
      assert(!window.testApi.hasEncryptedText(root), 'removed definition remained cached');
      document.fonts.add(face);
      assert(window.testApi.hasEncryptedText(root), 'newly registered definition was ignored');
    } finally { root.remove(); document.fonts.delete(face); }
  });
  test('font definitions stay scoped to their own iframe document', () => {
    const root = fixture('<iframe></iframe><iframe></iframe>');
    const [a, b] = root.querySelectorAll('iframe');
    const face = declaredFont(a.contentDocument);
    a.contentDocument.body.innerHTML = '<div class="font-cxsecret">奣</div>';
    b.contentDocument.body.innerHTML = '<div class="font-cxsecret">求<img src="https://fixture.example/stem.png">（ ）</div>';
    try {
      assert(window.testApi.hasEncryptedText(a.contentDocument.body) && !window.testApi.hasEncryptedText(b.contentDocument.body), 'font evidence leaked between documents');
    } finally { a.contentDocument.fonts.delete(face); root.remove(); }
  });
  await testAsync('chapter task accepts image-only font markers without a font definition', async () => {
    const outer = document.createElement('iframe'); document.body.append(outer);
    const inner = outer.contentDocument.createElement('iframe'); outer.contentDocument.body.append(inner);
    const doc = inner.contentDocument;
    doc.body.innerHTML = '<div class="TiMu"><div class="Zy_TItle font-cxsecret">【单选题】求<img src="https://fixture.example/stem.png">（ ）</div><ul><li class="font-cxsecret"><input type="radio" name="chapter-image"><span class="after"><img src="https://fixture.example/a.png"></span></li><li class="font-cxsecret"><input type="radio" name="chapter-image"><span class="after">2</span></li></ul></div>';
    let requests = 0, submits = 0;
    inner.contentWindow.noSubmit = () => {};
    inner.contentWindow.btnBlueSubmit = () => submits++;
    window.testApi.setConfig({ aiEnabled: true, aiKey: 'fixture-key', useTiku: false, autoSubmit: false, answerIntervalMin: 0, answerIntervalMax: 0 });
    window.GM_xmlhttpRequest = (req) => {
      requests++;
      assert(JSON.parse(req.data).messages[1].content.filter((part) => part.type === 'image_url').length === 2, 'chapter images omitted');
      req.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'B' } }] }) });
    };
    try {
      await window.testApi.workTask(outer);
      assert(requests === 1 && doc.querySelectorAll('input[type=radio]')[1].checked && !submits, 'chapter skipped an image-only question');
    } finally { delete window.GM_xmlhttpRequest; outer.remove(); window.testApi.setConfig({ aiEnabled: false, aiKey: '' }); }
  });
  await testAsync('declared but undecodable font preserves the font marker and blocks API queries', async () => {
    const face = declaredFont(document);
    const el = quiz('0'); el.querySelector('.Zy_TItle').classList.add('font-cxsecret');
    let requests = 0; window.testApi.setAnswers(async () => { requests++; return ['B']; });
    assert(!await window.testApi.decodeFont(window), 'missing font reported as decoded');
    const q = extractQuizQuestion(el); const result = await window.testApi.solveElement(q, el, window);
    assert(!result.ok && !requests && el.querySelector('.font-cxsecret'), 'encrypted question sent to AI or marker removed');
    el.remove(); document.fonts.delete(face);
  });
  test('non-native before-after options select and verify through their original handlers', () => {
    const el = fixture('<div class="Zy_TItle">题干</div><ul><li class="before-after"><span class="num_option">A</span><span class="after">甲</span></li><li class="before-after"><span class="num_option">B</span><span class="after">乙</span></li></ul>');
    el.querySelectorAll('li').forEach((li) => li.onclick = () => { el.querySelectorAll('li').forEach((row) => row.classList.remove('check_answer')); li.classList.add('check_answer'); });
    assert(setQuizAnswer(['B'], extractQuizQuestion(el), el, window), 'custom single selection failed');
    assert(el.querySelectorAll('li')[1].classList.contains('check_answer'), 'wrong non-native option');
  });
  await testAsync('answer now finds nested frame without waiting for video and does not submit', async () => {
    document.body.replaceChildren();
    const video = document.createElement('video'); document.body.append(video);
    const frame = document.createElement('iframe'); document.body.append(frame);
    const style = frame.contentDocument.createElement('style');
    style.textContent = '@font-face{font-family:font-cxsecret;src:url("data:font/otf;base64,' + window.fontFixture + '")}';
    frame.contentDocument.head.append(style);
    frame.contentDocument.body.innerHTML = '<div class="questionLi"><input name="answertype1" value="0"><div class="mark_name font-cxsecret">奣奦</div><ul><li><input type="radio" name="nested"><span class="answer_p font-cxsecret">奪奯</span></li><li><input type="radio" name="nested"><span class="answer_p font-cxsecret">奣奦</span></li></ul></div>';
    let requests = 0, submits = 0;
    window.testApi.setAnswers(async (q) => {
      requests++;
      assert(q.question === '精神' && q.options.join(',') === '文化,精神', 'AI received encrypted text');
      return ['B'];
    });
    window.btnBlueSubmit = frame.contentWindow.btnBlueSubmit = () => submits++;
    window.testApi.initPanel();
    const button = document.getElementById('cxAnswerNow'); assert(button && document.getElementById('cxDiagnose'), 'buttons missing');
    await window.testApi.answerNow();
    assert(requests === 1 && frame.contentDocument.querySelectorAll('input[type=radio]')[1].checked, 'nested question not answered');
    assert(video.currentTime === 0 && submits === 0 && !button.disabled, 'manual action changed video, submitted, or button stayed disabled');
  });
  await testAsync('answer now answers all five Chinese-instruction formula rows with custom controls and no font source', async () => {
    document.body.replaceChildren();
    const frame = document.createElement('iframe'); document.body.append(frame);
    const doc = frame.contentDocument;
    doc.body.innerHTML = Array.from({ length: 5 }, (_, i) => `<div class="questionLi"><div class="mark_name font-cxsecret"><span>【单选题】</span>求<img src="https://fixture.example/stem-${i}.png">( )</div><ul>${['1', '2', '<img src="https://fixture.example/c.png">', '<img src="https://fixture.example/d.png">'].map((value, j) => `<li class="font-cxsecret before-after"><span class="num_option">${'ABCD'[j]}</span><a class="answer_p">${value}</a></li>`).join('')}</ul></div>`).join('');
    for (const el of doc.querySelectorAll('.questionLi')) {
      el.querySelectorAll('li').forEach((row) => row.onclick = () => {
        el.querySelectorAll('.num_option').forEach((node) => node.classList.remove('check_answer'));
        row.querySelector('.num_option').classList.add('check_answer');
      });
    }
    let requests = 0, submits = 0;
    frame.contentWindow.btnBlueSubmit = () => submits++;
    window.testApi.setConfig({ aiEnabled: true, aiKey: 'fixture-key', useTiku: false });
    window.testApi.setAnswers(async (q) => (await window.testApi.channelAI(q)).answer);
    window.GM_xmlhttpRequest = (req) => {
      const body = JSON.parse(req.data);
      requests++;
      assert(body.messages[1].content[0].text.includes('求')
        && body.messages[1].content.filter((part) => part.type === 'image_url').length === 3, 'manual request lost Chinese text or images');
      req.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'C' } }] }) });
    };
    try {
      await window.testApi.answerNow();
      const rows = [...doc.querySelectorAll('.questionLi')];
      assert(requests === 5 && rows.every((el) => el.querySelectorAll('.num_option')[2].classList.contains('check_answer')), 'manual flow skipped or misselected formula rows');
      assert(!submits && rows.every((el) => !window.testApi.hasEncryptedText(el)), 'unexpected submission or stale font guard');
    } finally { delete window.GM_xmlhttpRequest; window.testApi.setConfig({ aiEnabled: false, aiKey: '' }); }
  });
  await testAsync('answer now handles image-only quiz and work rows while blocking unresolved mixed text', async () => {
    document.body.replaceChildren();
    const frame = document.createElement('iframe'); document.body.append(frame);
    const doc = frame.contentDocument;
    doc.body.innerHTML = [false, true].map((work) => `<div class="${work ? 'questionLi' : 'TiMu'}"><div class="${work ? 'mark_name' : 'Zy_TItle'} font-cxsecret"><img src="https://fixture.example/stem.png"></div><ul><li class="font-cxsecret"><input type="radio" name="manual-image-${work}"><span class="${work ? 'answer_p' : 'after'}">1</span></li><li class="font-cxsecret"><input type="radio" name="manual-image-${work}"><span class="${work ? 'answer_p' : 'after'}"><img src="https://fixture.example/b.png"></span></li></ul></div>`).join('')
      + '<div class="TiMu"><div class="Zy_TItle font-cxsecret">奣<img src="https://fixture.example/mixed.png"></div></div>';
    declaredFont(doc);
    let requests = 0;
    window.testApi.setAnswers(async (q) => {
      requests++;
      assert(!q.encrypted && window.testApi.prepareAIQuestion(q).images.length === 2, 'wrong question reached AI');
      return ['B'];
    });
    await window.testApi.answerNow();
    assert(requests === 2 && [...doc.querySelectorAll('input[type=radio]')].filter((input) => input.checked).length === 2, 'manual image questions skipped');
    assert(window.testApi.hasEncryptedText(doc.body.lastElementChild), 'mixed text guard was cleared');
  });
  await testAsync('synthetic public-font fixture allows all five formula rows through answer now', async () => {
    document.body.replaceChildren();
    const frame = document.createElement('iframe'); document.body.append(frame);
    const doc = frame.contentDocument, data = window.diagnosticFixture;
    const faces = data.fontContext.families.map((family) => declaredFont(doc, family));
    const publicStack = data.questions[0].markedTextSamples[0].fontFamily;
    doc.body.style.fontFamily = publicStack;
    // 仅重建合成样例的图片地址和文字选项。
    const optionHtml = (option) => {
      const src = option.text.match(/<img\b[^>]*\bsrc="([^"]+)"/i)?.[1];
      const node = doc.createElement(src ? 'img' : 'span');
      if (src) node.src = src; else node.textContent = option.text;
      return node.outerHTML;
    };
    doc.body.innerHTML = data.questions.map((item) => `<div class="TiMu"><input type="hidden" name="answertype" value="${item.type}"><div class="Zy_TItle"><div class="clearfix font-cxsecret fontLabel">${item.question}</div></div><ul>${item.options.map((option, i) => `<li class="${option.rowClass}"><span class="num_option">${'ABCD'[i]}</span><a class="after">${optionHtml(option)}</a></li>`).join('')}</ul></div>`).join('');
    for (const row of doc.querySelectorAll('li')) {
      row.onclick = () => {
        row.parentElement.querySelectorAll('.num_option').forEach((node) => node.classList.remove('check_answer'));
        row.querySelector('.num_option').classList.add('check_answer');
      };
    }
    let requests = 0, submits = 0;
    frame.contentWindow.btnBlueSubmit = () => submits++;
    window.testApi.setConfig({ aiEnabled: true, aiKey: 'fixture-key', useTiku: false });
    window.testApi.setAnswers(async (q) => (await window.testApi.channelAI(q)).answer);
    window.GM_xmlhttpRequest = (req) => {
      const body = JSON.parse(req.data), parts = body.messages[1].content;
      const expectedStem = new DOMParser().parseFromString(data.questions[requests].question, 'text/html').querySelector('img').src;
      requests++;
      assert(parts[0].text.includes('求') && parts.filter((part) => part.type === 'image_url').length === 3
        && parts.some((part) => part.image_url?.url === expectedStem), 'diagnostic stem or option images lost');
      req.onload({ status: 200, responseText: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'C' } }] }) });
    };
    try {
      assert(doc.fonts.size === data.fontContext.families.length, 'public font fixture not registered');
      assert(await window.testApi.decodeFont(frame.contentWindow), 'public CXChineseQuote font triggered a decode failure');
      const report = window.testApi.fontChecks.get(doc);
      assert(!report.error && report.roots === 25 && report.skippedRoots === 25, 'diagnostic roots still blocked: ' + JSON.stringify(report));
      await window.testApi.answerNow();
      const questions = [...doc.querySelectorAll('.TiMu')];
      assert(requests === 5 && questions.every((el) => el.querySelectorAll('.num_option')[2].classList.contains('check_answer'))
        && !submits, 'diagnostic five-question flow did not fill all answers');
    } finally {
      delete window.GM_xmlhttpRequest; faces.forEach((face) => doc.fonts.delete(face)); frame.remove();
      window.testApi.setConfig({ aiEnabled: false, aiKey: '' });
    }
  });
  test('a normal inherited web font is not evidence of character encryption', () => {
    const root = fixture('<iframe></iframe>'), doc = root.firstElementChild.contentDocument;
    const face = declaredFont(doc, 'course-body');
    doc.body.style.fontFamily = 'course-body, sans-serif';
    doc.body.innerHTML = '<div class="font-cxsecret"><span>求</span><img src="https://fixture.example/stem.png"></div>';
    try { assert(!window.testApi.hasEncryptedText(doc.body), 'inherited page typography was treated as encryption'); }
    finally { doc.fonts.delete(face); root.remove(); }
  });
  test('public platform fonts applied directly to a marker do not hide a real cipher font', () => {
    const root = fixture('<iframe></iframe>'), doc = root.firstElementChild.contentDocument;
    const faces = window.diagnosticFixture.fontContext.families.map((family) => declaredFont(doc, family));
    doc.body.innerHTML = '<div class="font-cxsecret">【单选题】求</div>';
    const title = doc.body.firstElementChild;
    try {
      for (const family of window.diagnosticFixture.fontContext.families) {
        title.style.fontFamily = family;
        assert(!window.testApi.hasEncryptedText(title), family + ' was treated as a cipher font');
      }
      const secret = declaredFont(doc);
      try { assert(window.testApi.hasEncryptedText(title), 'public fonts masked a declared cxsecret font'); }
      finally { doc.fonts.delete(secret); }
    } finally { faces.forEach((face) => doc.fonts.delete(face)); root.remove(); }
  });
  test('a custom cipher font introduced by an outer marker also protects nested marked text', () => {
    const root = fixture('<iframe></iframe>'), doc = root.firstElementChild.contentDocument;
    const face = declaredFont(doc, 'course-cipher');
    doc.body.innerHTML = '<div class="font-cxsecret" style="font-family:course-cipher"><div class="font-cxsecret"><span>奣</span></div></div>';
    try { assert(window.testApi.hasEncryptedText(doc.querySelector('span')), 'nested marker lost the outer font evidence'); }
    finally { doc.fonts.delete(face); root.remove(); }
  });
  await testAsync('answer now writes three short answers to their own UEditor instances', async () => {
    document.body.replaceChildren();
    const frame = document.createElement('iframe'); document.body.append(frame);
    const doc = frame.contentDocument;
    const texts = ['第一道的独立答案 & 分析', '第二道的独立答案', '第三道的独立答案'];
    const rows = texts.map((_, i) => {
      const row = doc.createElement('div');
      row.className = 'questionLi';
      row.innerHTML = `<input type="hidden" name="answertype${i}" value="4"><div class="mark_name">简答题 ${i}</div><div><iframe id="ueditor_${i}"></iframe></div>`;
      doc.body.append(row);
      return row;
    });
    const editors = rows.map((row, i) => {
      const iframe = row.querySelector('iframe');
      const body = iframe.contentDocument.body;
      body.contentEditable = 'true';
      body.textContent = texts[i].slice(0, 6) + '需要替换的旧内容';
      return { iframe, body, container: iframe.parentElement,
        getContent() { return body.innerHTML; },
        setContent(html) { body.innerHTML = html; } };
    });
    frame.contentWindow.UE = { instants: { third: editors[2], first: editors[0], second: editors[1] } };
    window.testApi.setAnswers(async (q) => [texts[Number(q.question.at(-1))]]);
    await window.testApi.answerNow();
    assert(editors.every((ed, i) => ed.body.innerText === texts[i]), 'answers were skipped, shared, or written to the wrong editor');
  });
  test('missing editor never falls back to another question or a global editor', () => {
    const other = fixture('<div class="questionLi"><textarea>保留另一题的内容</textarea><div contenteditable="true">保留全页其他编辑器的内容</div></div>');
    const missing = fixture('<div class="questionLi"><input type="hidden" name="answertype1" value="4"><div class="mark_name">没有答题框</div></div>').firstElementChild;
    const body = other.querySelector('[contenteditable]');
    const previous = window.UE;
    const choice = () => setQuizAnswer(['这道题没有自己的答题框'], extractWorkQuestion(missing), missing, window);
    try {
      window.UE = { instants: { other: { body, getContent: () => body.innerHTML, setContent: (html) => { body.innerHTML = html; } } } };
      assert(!choice() && body.textContent === '保留全页其他编辑器的内容', 'unrelated registered editor was used');
      delete window.UE;
      assert(!choice() && body.textContent === '保留全页其他编辑器的内容' && other.querySelector('textarea').value === '保留另一题的内容', 'unrelated DOM fallback was used');
    } finally { window.UE = previous; other.remove(); missing.parentElement.remove(); }
  });
  test('text fallback replaces only local content and verifies the entire answer', () => {
    const root = fixture('<div class="TiMu"><input type="hidden" name="answertype1" value="4"><div class="Zy_TItle">简答题</div><iframe id="ueditor_dom"></iframe></div><div class="TiMu"><input type="hidden" name="answertype2" value="2"><div class="Zy_TItle">填空题</div><input type="text"><input type="text"></div>');
    const [rich, blanks] = root.children;
    const body = rich.querySelector('iframe').contentDocument.body;
    body.contentEditable = 'true';
    body.textContent = '这里是需要完整替换的旧答案';
    assert(setQuizAnswer(['第一段 & 内容<br>第二段'], extractQuizQuestion(rich), rich, window)
      && body.innerText === '第一段 & 内容\n第二段', 'local iframe lost part of the answer');
    const inputs = [...blanks.querySelectorAll('input[type=text]')];
    assert(setQuizAnswer(['第一个', '第二个'], extractQuizQuestion(blanks), blanks, window) && inputs.map((n) => n.value).join('/') === '第一个/第二个', 'fill-in values went to the wrong field');
    inputs[1].addEventListener('change', () => { inputs[1].value = '保留前六字但内容并不匹配'.slice(0, 6); });
    assert(!setQuizAnswer(['第一个', '保留前六字但内容并不匹配'], extractQuizQuestion(blanks), blanks, window), 'partial stored answer counted as success');
    root.remove();
  });
  await testAsync('parallel requests for same question share one API call', async () => {
    const el = quiz('0'); el.querySelectorAll('input[type=radio]').forEach((n) => n.name = 'shared');
    const q = extractQuizQuestion(el); let requests = 0;
    window.testApi.setAnswers(async () => { requests++; await Promise.resolve(); return ['B']; });
    const outcomes = await Promise.all([window.testApi.solveElement(q, el, window), window.testApi.solveElement(q, el, window)]);
    assert(requests === 1 && outcomes.every((o) => o.ok), 'concurrent API calls or writes');
  });
  await testAsync('an answer arriving after its page closes is discarded without touching null document', async () => {
    const el = quiz('0'); let finish, currentDoc = document;
    const win = { get document() { return currentDoc; } };
    window.testApi.setAnswers(() => new Promise((resolve) => { finish = resolve; }));
    try {
      const task = window.testApi.solveElement(extractQuizQuestion(el), el, win);
      currentDoc = null; finish(['B']);
      const outcome = await task;
      assert(outcome.cancelled && !el.querySelector('input:checked'), 'closed page was written to');
    } finally { el.remove(); }
  });
  await testAsync('pausing an automatic task discards its pending answer without affecting manual solving', async () => {
    const el = quiz('0'); let finish, active = true;
    window.testApi.setAnswers(() => new Promise((resolve) => { finish = resolve; }));
    try {
      const task = window.testApi.solveElement(extractQuizQuestion(el), el, window, () => active);
      active = false; finish(['B']);
      const outcome = await task;
      assert(outcome.cancelled && !el.querySelector('input:checked'), 'cancelled automatic answer was written');
    } finally { el.remove(); }
  });
  await testAsync('DOM snapshot retains full structure, scrolling geometry, iframe hierarchy and open shadow roots without changing the page', async () => {
    const root = fixture('<div id="snapshot-reader" style="height:80px;overflow:auto"><p>' + 'synthetic content '.repeat(150) + '</p><div style="height:1000px"></div></div><div id="shadow-host"></div><iframe></iframe>');
    const reader = root.querySelector('#snapshot-reader'); reader.scrollTop = 75;
    root.querySelector('#shadow-host').attachShadow({ mode: 'open' }).innerHTML = '<strong id="shadow-element">shadow text</strong>';
    root.querySelector('iframe').contentDocument.body.innerHTML = '<div id="nested-dom">nested fixture</div>';
    try {
      const snapshot = await window.testApi.snapshotDOMTree(window);
      assert(snapshot.status === 'ok' && snapshot.html.includes('synthetic content '.repeat(150)), 'DOM text or markup was truncated');
      const html = new DOMParser().parseFromString(snapshot.html, 'text/html');
      const id = html.querySelector('#snapshot-reader').getAttribute('data-cx-diagnostic-id');
      const metrics = snapshot.elements.find((node) => node.id === id);
      assert(metrics.scroll.top === 75 && metrics.scroll.height > metrics.scroll.viewportHeight && metrics.style.overflowY === 'auto', 'scroll geometry missing');
      assert(snapshot.shadowRoots.some((item) => item.html.includes('shadow-element')) && snapshot.children.some((item) => item.snapshot.html?.includes('nested-dom')), 'shadow root or nested frame missing');
      assert(reader.scrollTop === 75 && !reader.hasAttribute('data-cx-diagnostic-id'), 'snapshot changed the live page');
    } finally { root.remove(); }
  });
  test('DOM snapshot redacts credentials, form text, URL parameters, inline code and structured attributes', () => {
    const root = fixture('<input id="snapshot-password" type="password" value="fixture-password"><textarea>private-form-text</textarea><input name="answertype1" value="0"><a href="https://fixture.example/read?token=url-secret#private-fragment">link</a><button onclick="window.secret=\'handler-secret\'">button</button><script>window.secret="script-secret"</script><div id="structured-secret"></div><div id="cxCfgPanel"><input value="panel-secret"></div>');
    root.querySelector('#structured-secret').setAttribute('data', JSON.stringify({ token: 'structured-token', url: 'https://fixture.example/view?sig=structured-url-secret', name: 'fixture-title' }));
    try {
      const snapshot = window.testApi.snapshotDOMDocument(window, ['secret-test-key']).snapshot;
      const text = JSON.stringify(snapshot);
      for (const secret of ['fixture-password', 'private-form-text', 'url-secret', 'private-fragment', 'handler-secret', 'script-secret', 'structured-token', 'structured-url-secret', 'panel-secret']) assert(!text.includes(secret), 'DOM exposed ' + secret);
      assert(snapshot.html.includes('answertype1') && snapshot.html.includes('fixture-title') && snapshot.html.includes('value="0"'), 'useful non-secret attributes were removed');
    } finally { root.remove(); }
  });
  await testAsync('unreadable iframe is explicitly recorded in DOM diagnostics', async () => {
    const root = fixture('<iframe></iframe>'), frame = root.querySelector('iframe');
    frame.getAttribute = (name) => name === 'src' ? 'https://unrelated.example/view?token=not-exported' : null;
    Object.defineProperty(frame, 'contentDocument', { configurable: true, get() { throw new DOMException('cross-origin', 'SecurityError'); } });
    try {
      const snapshot = await window.testApi.snapshotDOMTree(window);
      const child = snapshot.children.find((item) => item.src.includes('unrelated.example'));
      assert(child?.snapshot.status.includes('inaccessible') && !JSON.stringify(child).includes('not-exported'), 'unreadable frame was omitted or URL token leaked');
    } finally { root.remove(); }
  });
  await testAsync('diagnostic export includes answers and state but excludes API key', async () => {
    const plain = fixture('<div class="TiMu"><div class="Zy_TItle font-cxsecret">【单选题】求<img src="https://fixture.example/stem.png">（ ）</div></div>');
    window.testApi.setConfig({ aiEnabled: true, aiKey: 'secret-test-key' });
    let captured;
    const create = URL.createObjectURL, revoke = URL.revokeObjectURL, click = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (blob) => { captured = blob; return 'blob:diagnostic-test'; };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = () => {};
    try {
      await window.testApi.exportDiagnostics();
      const text = await captured.text(); const data = JSON.parse(text);
      assert(data.dom?.status === 'ok' && data.dom.html.includes('font-cxsecret') && Array.isArray(data.dom.elements), 'full DOM missing from exported JSON');
      assert(!text.includes('secret-test-key') && data.checks.length >= 2, 'missing checks or exposed key');
      assert(data.taskConfig.taskLoadTimeoutSeconds === 180 && Array.isArray(data.taskLogs)
        && data.frames.every((frame) => Array.isArray(frame.tasks.jobs) && Array.isArray(frame.tasks.videos)), 'missing task timing or playback diagnostics');
      const stem = data.frames.flatMap((frame) => frame.questions).find((q) => q.question?.includes('求'));
      assert(stem && !stem.encrypted && !stem.fontContext.embeddedSource && Array.isArray(stem.fontContext.families)
        && stem.markedTextSamples.some((sample) => sample.text.includes('求') && sample.fontFamily), 'stem and font evidence missing from diagnostics');
      assert(data.ai.requests.some((r) => r.model === 'deepseek-flash' && r.imageCount === 5)
        && !text.includes('fixture-reasoning') && !text.includes('fixture-key'), 'missing image diagnostics or exposed reasoning/key');
      assert(data.checks.at(-1).after.options[1].checked && data.checks.at(-1).answers[0] === 'B', 'missing state or answer');
      const written = data.checks.filter((check) => check.before.type === '4' && check.after.textFields?.[0]?.kind === 'ueditor').slice(-3);
      assert(written.length === 3 && written.every((check, i) => check.after.textFields[0].id === `ueditor_${i}`
        && check.after.textFields[0].textLength === check.answers[0].length), 'missing the editor or the final answer length for each question');
    } finally { URL.createObjectURL = create; URL.revokeObjectURL = revoke; HTMLAnchorElement.prototype.click = click; plain.remove(); }
  });
  test('question text in logs is rendered as text', () => {
    window.testApi.log('<img id="injected-log-node" src=x>');
    assert(!document.getElementById('injected-log-node'), 'HTML injected through log');
  });
  const out = document.createElement('pre'); out.id = 'result'; out.textContent = results.join('\n'); document.body.replaceChildren(out);
}
const browser = process.env.TEST_BROWSER || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
if (!browser) throw new Error('Set TEST_BROWSER to a Chromium executable');
const tempRoot = path.resolve(os.tmpdir());
const temp = fs.mkdtempSync(path.join(tempRoot, 'cx-regression-'));
try {
  const html = path.join(temp, 'test.html');
  const fixtureBase64 = fs.readFileSync(path.join(__dirname, 'fixtures/encrypted-source-han.otf')).toString('base64');
  const diagnosticFixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/image-formula-diagnostic.json'), 'utf8'));
  fs.writeFileSync(html, '<!doctype html><meta charset="utf-8"><body><script>window.fontFixture=' + JSON.stringify(fixtureBase64)
    + ';window.diagnosticFixture=' + JSON.stringify(diagnosticFixture).replace(/</g, '\\u003c') + ';\n'
    + instrumented.replace(/<\/script/gi, '<\\/script') + ('\n(' + runTests.toString() + ')();').replace(/<\/script/gi, '<\\/script') + '</script>');
  const run = spawnSync(browser, ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--virtual-time-budget=15000', '--user-data-dir=' + path.join(temp, 'profile'), '--dump-dom', require('node:url').pathToFileURL(html).href], { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
  const match = (run.stdout || '').match(/<pre id="result">([\s\S]*?)<\/pre>/);
  if (!match) {
    const failure = path.join(__dirname, '..', '.local', 'choice-regression-failure.html');
    fs.mkdirSync(path.dirname(failure), { recursive: true });
    fs.writeFileSync(failure, run.stdout || '');
    throw new Error('Browser did not return results; saved DOM to ' + failure + ': ' + (run.error || (run.stderr || '').slice(-500)));
  }
  console.log(match[1]);
  if (match[1].includes('FAIL ')) process.exitCode = 1;
} finally {
  if (path.dirname(path.resolve(temp)) !== tempRoot || !path.basename(temp).startsWith('cx-regression-')) throw new Error('Unexpected test cleanup path');
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
