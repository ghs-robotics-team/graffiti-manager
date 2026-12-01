const { chromium } = require('/opt/npm-tools/node_modules/playwright');
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await b.newContext();
  const errs = [];
  const open = async (role, hash='') => { const p = await ctx.newPage(); p.on('pageerror', e => errs.push(role+': '+e.message)); p.on('console', m => { if (m.type()==='error') errs.push(role+' console: '+m.text()); }); await p.goto(`http://localhost:8765/site/index.html?as=${role}${hash}`); await p.waitForTimeout(800); return p; };
  { const z = await ctx.newPage(); await z.goto('http://localhost:8765/site/config.js'); await z.evaluate(() => localStorage.clear()); await z.close(); }
  // admin imports
  let p = await open('admin', '#settings');
  await p.setInputFiles('#impFile', 'sample-export.json');
  await p.click('#impGo'); await p.waitForTimeout(1500);
  console.log('IMPORT:', (await p.textContent('#impMsg')).replace(/\n/g,' | '));
  // tabs
  for (const t of ["calendar","weekly","tasks","purchases","notes","actions","events","roster","finance","settings"]) {
    await p.goto(`http://localhost:8765/site/index.html?as=admin#${t}`); await p.waitForTimeout(500);
    const txt = await p.innerText('main');
    console.log('admin', t, txt.length, txt.includes('Not connected') ? 'NOT CONNECTED' : 'ok');
  }
  await p.goto('http://localhost:8765/site/index.html?as=admin#tasks'); await p.waitForTimeout(500);
  const img = await p.$eval('img[data-lb]', i => i.src.slice(0,22)).catch(()=> 'no img');
  console.log('task photo src:', img);
  await p.goto('http://localhost:8765/site/index.html?as=admin#roster'); await p.waitForTimeout(500);
  console.log('admin roster shows allergy/medical data:', (await p.content()).includes('Peanuts') || (await p.content()).includes('⚠'));
  // add team member
  await p.goto('http://localhost:8765/site/index.html?as=admin#settings'); await p.waitForTimeout(500);
  await p.fill('#tmEmail','new@test.org'); await p.fill('#tmName','New Kid'); await p.click('#tmAdd'); await p.waitForTimeout(500);
  console.log('team list has new:', (await p.innerText('main')).includes('new@test.org'));
  console.log('owner name resolves (not Teammate):', !(await p.innerText('main')).includes('Teammate'));
  await p.screenshot({ path: 'settings.png', fullPage: true });
  await p.goto('http://localhost:8765/site/index.html?as=admin#calendar'); await p.waitForTimeout(600); await p.screenshot({ path: 'calendar.png' });
  // student
  const s = await open('student', '#roster');
  const sc = await s.content();
  console.log('student roster sees Kid One:', sc.includes('Kid One'), '| sees Peanuts/Inhaler/555:', sc.includes('Peanuts')||sc.includes('Inhaler')||sc.includes('555-1111'));
  await s.goto('http://localhost:8765/site/index.html?as=student#settings'); await s.waitForTimeout(500);
  console.log('student sees import panel:', await s.$('#impGo') !== null, '| add-member box:', await s.$('#tmAdd') !== null);
  console.log('ERRORS:', errs.length ? errs : 'none');
  await b.close();
})();
