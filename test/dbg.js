const { chromium } = require('/opt/npm-tools/node_modules/playwright');
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const p = await b.newPage();
  p.on('pageerror', e => console.log('PAGEERR', e.message)); p.on('console', m => console.log('CONSOLE', m.type(), m.text()));
  await p.goto('http://localhost:8765/site/index.html?as=admin#settings'); await p.waitForTimeout(2000);
  console.log((await p.textContent('body')).slice(0,600));
  await b.close();
})();
