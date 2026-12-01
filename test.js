// Self-check: `node test.js`. Starts the server on a temp data file and runs one full + one partial participant.
const { spawn } = require('node:child_process');
const assert = require('node:assert');
const os = require('node:os'), path = require('node:path');
const PORT = 3999, base = `http://localhost:${PORT}`, auth = { Authorization: 'Basic ' + Buffer.from('admin:pw').toString('base64') };
const srv = spawn(process.execPath, ['server.js'], { cwd: __dirname, env: { ...process.env, PORT, ADMIN_PASSWORD: 'pw', DATA_FILE: path.join(os.tmpdir(), `study-test-${Date.now()}.json`) } });
const post = (u, b) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });

setTimeout(async () => {
  try {
    assert.equal((await post('/api/start', { signature: 'X', agree: true })).status, 400, 'consent without age/signature rejected');
    const { id } = await (await post('/api/start', { signature: 'Jane <b>Doe</b>', agree: true, ageConfirmed: true })).json();
    assert.equal((await post('/api/answer', { id, statId: 'inflation', outlet: 'CNN', verified: true })).status, 200);
    assert.equal((await post('/api/answer', { id, statId: 'nope', outlet: 'CNN' })).status, 400, 'unknown stat rejected');
    await post('/api/survey', { id, affiliation: 'Democrat' });
    await post('/api/start', { signature: 'Partial Person', agree: true, ageConfirmed: true });

    assert.equal((await fetch(base + '/admin')).status, 401, 'admin needs password');
    const html = await (await fetch(base + '/admin', { headers: auth })).text();
    assert(html.includes('Jane &lt;b&gt;Doe&lt;/b&gt;'), 'signature shown and escaped');
    assert(html.includes('CNN: Verified') && html.includes('N/A'), 'answers and N/A shown');
    assert(html.includes('100% (1/1)'), 'summary computed');
    const csv = await (await fetch(base + '/admin.csv', { headers: auth })).text();
    assert(csv.includes('"Partial Person"') && csv.includes('"N/A"'));
    await fetch(base + '/admin/delete', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'id=' + id, redirect: 'manual' });
    assert(!(await (await fetch(base + '/admin.csv', { headers: auth })).text()).includes('Jane'), 'delete works');
    const chat = await (await fetch(base + '/admin/chat', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) })).json();
    assert(chat.error?.includes('GITHUB_TOKEN'), 'chat explains missing setup');
    assert.equal((await fetch(base + '/admin/delete', { method: 'POST', headers: { ...auth, Origin: 'https://evil.example' }, body: 'id=x' })).status, 403, 'cross-site POST blocked');
    await post('/api/start', { signature: '=HYPERLINK("x")', agree: true, ageConfirmed: true });
    assert((await (await fetch(base + '/admin.csv', { headers: auth })).text()).includes(`"'=HYPERLINK`), 'CSV formula neutralized');
    for (const s of require('./public/stats.json')) assert(s.chart?.points.length >= 3, `chart for ${s.id}`);
    const bad = { Authorization: 'Basic ' + Buffer.from('admin:wrong').toString('base64') };
    for (let i = 0; i < 10; i++) await fetch(base + '/admin', { headers: bad });
    assert.equal((await fetch(base + '/admin', { headers: auth })).status, 429, 'locked out after 10 wrong passwords');
    console.log('All checks passed');
  } catch (e) { console.error('FAILED:', e.message); process.exitCode = 1; }
  srv.kill();
}, 500);
