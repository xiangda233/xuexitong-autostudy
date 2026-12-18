const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');

const source = fs.readFileSync(path.join(__dirname, '..', '学习通刷课助手.user.js'), 'utf8');
const route = source.indexOf('  /* ==================== 路由 ==================== */');
if (route < 0) throw new Error('Userscript route marker missing');
const code = source.slice(0, route) + '\nwindow.fixtureRequest = requestDocumentScroll;\n})();';
const script = '<script>' + code.replace(/<\/script/gi, '<\\/script') + '</script>';
const browser = process.env.TEST_BROWSER || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
if (!browser) throw new Error('Set TEST_BROWSER to a Chromium executable');

async function main() {
  let port;
  const server = http.createServer((req, res) => {
    if (req.url === '/mooc-ans/screen/file' || req.url === '/innerurlNew') {
      res.writeHead(302, { Location: 'http://preview.chaoxing.com:' + port + '/reader/redirected' }); res.end(); return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const tabAPI = (token = 'fixture-tab-capability') => '<script>window.GM_getTab=(cb)=>cb({cxDOMExport:{token:"' + token + '",expires:Date.now()+60000}});window.GM_saveTab=()=>{};</script>';
    if (req.url === '/reader/redirected') {
      res.end('<!doctype html><html><body><style>html,body{height:100%;margin:0;overflow:hidden}</style><div id="reader" style="height:100px;overflow-y:auto"><div style="height:2200px">Synthetic pages only</div></div>' +
        '<script>window.addEventListener("message", function(e) { Object.defineProperty(e,"source",{value:null}); }, true);</script>' + tabAPI() + script + '</body></html>');
      return;
    }
    const foreign = req.url === '/foreign';
    const unauthorized = req.url === '/unauthorized';
    const book = req.url === '/book';
    const driver = `
      const frame = document.createElement('iframe');
      frame.style.cssText = 'width:500px;height:300px';
      frame.onload = async () => {
        try {
          let report;
          for (let i = 0; i < 12; i++) {
            report = await window.fixtureRequest(frame, window, 'scroll', ${book});
            if (${foreign}) {
              if (report?.bridges?.[0]?.status !== 'timeout') throw Error('foreign ancestor accepted');
              const snapshot = await window.fixtureRequest(frame, window, 'dom');
              if (snapshot?.status !== 'worker timeout') throw Error('foreign ancestor received DOM');
              document.getElementById('result').textContent = 'PASS foreign ancestor is rejected for scrolling and DOM capture across real origins'; return;
            }
            if (report?.bridges?.[0]?.transport !== 'port') throw Error('transferred port reply missing: ' + JSON.stringify(report));
            if (${unauthorized}) {
              const snapshot = await window.fixtureRequest(frame, window, 'dom');
              if (snapshot?.status !== 'worker timeout') throw Error('DOM request without matching tab capability was accepted');
              document.getElementById('result').textContent = 'PASS DOM capture requires matching userscript tab capability'; return;
            }
            if (!report.bridges[0].origin.startsWith('http://preview.chaoxing.com:') || report.bridges[0].path !== '/reader/redirected') throw Error('redirected worker was not bootstrapped');
            if (${book} && i === 0 && !report.targets.every(m => m.bottom)) throw Error('immediate mode did not propagate across origins');
            if (!report.pending && report.targets.some(m => m.top > 0) && report.targets.every(m => m.bottom)) {
              const snapshot = await window.fixtureRequest(frame, window, 'dom');
              if (snapshot?.status !== 'ok' || !snapshot.html.includes('Synthetic pages only') || !snapshot.elements.some(m => m.scroll?.top > 0)) throw Error('cross-origin DOM or geometry missing');
              document.getElementById('result').textContent = 'PASS ${book ? 'innerbook entry' : 'document entry'} cross-origin redirect and null message source support scrolling and DOM capture through transferred port'; return;
            }
          }
          throw Error('viewer did not reach bottom');
        } catch (error) { document.getElementById('result').textContent = 'FAIL ' + error.message; }
      };
      frame.src = 'http://initial.chaoxing.com:${port}${book ? '/innerurlNew' : '/mooc-ans/screen/file'}'; document.body.append(frame);
    `;
    res.end('<!doctype html><html><body><pre id="result">PENDING</pre>' + tabAPI(unauthorized ? 'wrong-tab-capability' : 'fixture-tab-capability') + script + '<script>' + driver + '</script></body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  const tempRoot = path.resolve(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(tempRoot, 'cx-doc-bridge-'));
  try {
    for (const scenario of ['main', 'book', 'foreign', 'unauthorized']) {
      const foreign = scenario === 'foreign';
      const url = 'http://' + (foreign ? 'unrelated.example' : 'course.chaoxing.com') + ':' + port + '/' + scenario;
      const args = ['--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--no-proxy-server',
        '--host-resolver-rules=MAP *.chaoxing.com 127.0.0.1, MAP unrelated.example 127.0.0.1',
        '--virtual-time-budget=12000', '--user-data-dir=' + path.join(temp, scenario), '--dump-dom', url];
      const result = await new Promise((resolve, reject) => {
        const child = spawn(browser, args, { windowsHide: true });
        let stdout = '', stderr = '';
        const timeout = setTimeout(() => { child.kill(); reject(new Error('Browser timed out')); }, 30000);
        child.stdout.on('data', (data) => { stdout += data; });
        child.stderr.on('data', (data) => { stderr += data; });
        child.on('error', (error) => { clearTimeout(timeout); reject(error); });
        child.on('exit', (exitCode) => { clearTimeout(timeout); resolve({ stdout, stderr, exitCode }); });
      });
      const match = result.stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/);
      if (!match || !match[1].startsWith('PASS ')) throw new Error(match?.[1] || result.stderr || 'No browser result');
      console.log(match[1]);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (path.dirname(path.resolve(temp)) !== tempRoot || !path.basename(temp).startsWith('cx-doc-bridge-')) throw new Error('Unexpected cleanup path');
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
