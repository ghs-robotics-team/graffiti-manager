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

  // roster <-> sign-in access
  await p.goto('http://localhost:8765/site/index.html?as=admin#roster'); await p.waitForTimeout(500);
  await p.click('[data-pp="pp1"]'); await p.waitForTimeout(300);
  const emailInp = await p.$('.modal input[type=email], .modal input[id$="email"]') || (await p.$$('.modal input[type=text]'))[1];
  const inputs = await p.$$eval('.modal input', els => els.map(e => e.id + ':' + e.type));
  const emailId = inputs.find(x => /email/i.test(x)).split(':')[0];
  await p.fill('#' + emailId, 'kid.one@test.org');
  const accId = inputs.find(x => /_access/.test(x)).split(':')[0];
  await p.check('#' + accId);
  await p.click('.modal .btn.pri'); await p.waitForTimeout(800);
  await p.goto('http://localhost:8765/site/index.html?as=admin#roster'); await p.waitForTimeout(500);
  console.log('roster card shows key:', (await p.innerText('main')).includes('Can sign in'));
  await p.goto('http://localhost:8765/site/index.html?as=admin#settings'); await p.waitForTimeout(500);
  const st = await p.innerText('main');
  console.log('settings lists kid.one:', st.includes('kid.one@test.org'), '| shows ✓ Kid One on roster:', st.includes('✓ Kid One'));
  const before = (await p.$$('[data-tmroster]')).length;
  await p.click('#tmRosterAll'); await p.waitForTimeout(800);
  await p.goto('http://localhost:8765/site/index.html?as=admin#settings'); await p.waitForTimeout(500);
  console.log('add-to-roster buttons before/after:', before, (await p.$$('[data-tmroster]')).length);
  await p.goto('http://localhost:8765/site/index.html?as=admin#roster'); await p.waitForTimeout(500);
  await p.click('#grantAll'); await p.waitForTimeout(300);
  console.log('grant modal:', (await p.innerText('.modal')).split('\n').slice(0,3).join(' / '));
  await p.screenshot({ path: 'roster.png' });
  await p.goto('http://localhost:8765/site/index.html?as=admin#calendar'); await p.waitForTimeout(600); await p.screenshot({ path: 'calendar.png' });
  // finance: funnel total + sync check
  await p.goto('http://localhost:8765/site/index.html?as=admin#finance'); await p.waitForTimeout(500);
  let ft = await p.innerText('main');
  console.log('finance sync banner:', ft.includes('out of sync') ? ft.match(/⚠[^\n]*/)[0] : 'none');
  if (await p.$('#finFix')) { await p.click('#finFix'); await p.waitForTimeout(800); console.log('after fix, banner gone:', !(await p.innerText('main')).includes('out of sync')); }
  await p.click('[data-ft="sponsors"]'); await p.waitForTimeout(300);
  console.log('funnel received stat:', (await p.innerText('.toolbar .stat b')));
  // team forms: setup, checklist, student view, public page
  await p.goto('http://localhost:8765/site/index.html?as=admin#roster'); await p.waitForTimeout(500);
  await p.click('#formsSetup'); await p.waitForTimeout(300);
  await p.fill('.modal [data-fi="0"] [data-k="url"]', 'https://example.org/consent.pdf');
  await p.click('#fsDues'); await p.waitForTimeout(200);
  await p.click('.modal [data-yes]'); await p.waitForTimeout(500);
  await p.click('[data-rv="forms"]'); await p.waitForTimeout(300);
  console.log('forms grid columns:', (await p.$$eval('.sttable th.stc', t => t.map(x => x.innerText.split('\n')[0]))).join(' | '));
  const samRow = async () => (await p.$$('.sttable tbody tr')).find(async r => true) && (await Promise.all((await p.$$('.sttable tbody tr')).map(async r => [r, await r.innerText()]))).find(([, t]) => t.startsWith('Sam'))[0];
  await (await (await samRow()).$('[data-fst]')).click(); await p.waitForTimeout(500);
  for (let i = 0; i < 2; i++) { const bs = await (await samRow()).$$('[data-fst]'); await bs[bs.length - 1].click(); await p.waitForTimeout(400); }
  console.log('dues cell shows discussed:', (await p.innerText('.sttable tbody')).includes('💬'));
  console.log('first box ticked:', (await p.innerText('.sttable tbody')).includes('✓'));
  await p.screenshot({ path: 'forms-grid.png' });
  await p.click('tr:has(a[data-pp="pp1"]) [data-fst]'); await p.waitForTimeout(500);
  await p.click('a[data-pp="pp1"]'); await p.waitForTimeout(300);
  { const ins = await p.$$eval('.modal input', els => els.map(e => e.id + ':' + e.type)); await p.fill('#' + ins.find(x => /email/i.test(x)).split(':')[0], 'kid1@test.org'); }
  await p.click('.modal .btn.pri'); await p.waitForTimeout(800);
  console.log('formStatus email synced:', await p.evaluate(() => JSON.parse(localStorage.mockdb).docs.find(d => d.col === 'formStatus' && d.id === 'pp1').data.email));
  const s = await open('student', '#roster');
  const smf = await s.innerText('main');
  console.log('student sees dues discussed:', smf.includes('Discussed with coaches'));
  console.log('student sees My team forms:', smf.includes('My team forms'), '| turned in:', smf.includes('Turned in'), '| blank link:', await s.$('a[href="https://example.org/consent.pdf"]') !== null);
  await s.screenshot({ path: 'student-forms.png' });
  const a = await ctx.newPage(); a.on('pageerror', e => errs.push('anon: '+e.message));
  await a.goto('http://localhost:8765/site/forms.html?as=anon'); await a.waitForTimeout(800);
  const at = await a.innerText('body');
  console.log('public forms page lists:', ['Consent','Code of Conduct','Safety Contract','Student dues'].map(x => at.includes(x)).join(','), '| link:', await a.$('a[href="https://example.org/consent.pdf"]') !== null);
  await a.screenshot({ path: 'public-forms.png', fullPage: true });
  await s.goto('http://localhost:8765/site/index.html?as=student#roster'); await s.waitForTimeout(500);
  const sc = await s.content();
  console.log('student roster sees Kid One:', sc.includes('Kid One'), '| sees Peanuts/Inhaler/555:', sc.includes('Peanuts')||sc.includes('Inhaler')||sc.includes('555-1111'));
  await s.goto('http://localhost:8765/site/index.html?as=student#settings'); await s.waitForTimeout(500);
  console.log('student sees import panel:', await s.$('#impGo') !== null, '| add-member box:', await s.$('#tmAdd') !== null);
  console.log('ERRORS:', errs.length ? errs : 'none');
  await b.close();
})();
