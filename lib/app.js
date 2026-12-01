// All dynamic routes: participant API + admin. Used by server.js (local) and api/index.js (Vercel).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const store = require('./store');
const STATS = require('../public/stats.json');
const STAT_IDS = new Set(STATS.map(s => s.id));
const OUTLETS = ['CNN', 'Fox News'];
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const MAX_FAILS = 10, MAX_FAILS_TOTAL = 50, LOCK_SECONDS = 15 * 60;

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NA = v => (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) ? 'N/A' : Array.isArray(v) ? v.join('; ') : v);

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

async function rawBody(req, limit) {
  let data = '';
  for await (const c of req) { data += c; if (data.length > limit) throw new Error('Request too large'); }
  return data;
}
const jsonBody = async (req, limit = 10000) => { try { return JSON.parse((await rawBody(req, limit)) || '{}'); } catch (e) { throw new Error(e.message === 'Request too large' ? e.message : 'Bad JSON'); } };

// Login: HTTP Basic auth, with a lockout after repeated wrong passwords from one IP.
async function checkAdmin(req) {
  if (!ADMIN_PASSWORD) return 'disabled';
  // On Vercel these headers are set by the platform, not the client; locally use the socket address.
  const ip = process.env.VERCEL ? String(req.headers['x-vercel-forwarded-for'] || req.headers['x-real-ip'] || '').split(',')[0].trim() : req.socket.remoteAddress;
  const key = `fail:${ip}`;
  if ((await store.count(key)) >= MAX_FAILS || (await store.count('fail:all')) >= MAX_FAILS_TOTAL) return 'locked';
  const [scheme, b64] = (req.headers.authorization || '').split(' ');
  if (scheme !== 'Basic') return 'no';
  const pass = Buffer.from(b64 || '', 'base64').toString().split(':').slice(1).join(':');
  const a = crypto.createHash('sha256').update(pass).digest(), b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  if (crypto.timingSafeEqual(a, b)) return 'ok';
  await store.hit(key, LOCK_SECONDS);
  await store.hit('fail:all', LOCK_SECONDS);
  return 'no';
}

// ---- participant API ----
async function api(req, res, route) {
  const body = await jsonBody(req);
  if (route === '/api/start') {
    const signature = str(body.signature, 100);
    if (!body.agree || !body.ageConfirmed || signature.length < 2) return send(res, 400, { error: 'Consent and signature are required.' });
    const p = { id: crypto.randomBytes(4).toString('hex').toUpperCase(), signature, consentDate: new Date().toISOString(), answers: {}, survey: {}, completedAt: null };
    await store.put(p);
    return send(res, 200, { id: p.id });
  }
  const p = typeof body.id === 'string' && /^[0-9A-F]{8}$/.test(body.id) ? await store.get(body.id) : null;
  if (!p) return send(res, 404, { error: 'Unknown participant.' });
  if (route === '/api/answer') {
    if (!STAT_IDS.has(body.statId) || !OUTLETS.includes(body.outlet)) return send(res, 400, { error: 'Bad answer.' });
    p.answers[body.statId] = { outlet: body.outlet, verified: !!body.verified, order: Number(body.order) || 0 };
  } else if (route === '/api/survey') {
    p.survey = {
      age: str(body.age, 3), affiliation: str(body.affiliation, 40), watchesMore: str(body.watchesMore, 40),
      newsFrequency: str(body.newsFrequency, 40),
      newsSources: Array.isArray(body.newsSources) ? body.newsSources.map(s => str(s, 60)).filter(Boolean).slice(0, 10) : [],
      otherSource: str(body.otherSource, 100),
    };
    p.completedAt = new Date().toISOString();
  } else return send(res, 404, { error: 'Not found' });
  await store.put(p);
  send(res, 200, { ok: true });
}

// ---- admin ----
function rows(db) {
  return db.map(p => {
    const r = { ID: p.id, Signature: p.signature, 'Consent date': p.consentDate, Completed: p.completedAt ? 'Yes' : 'No',
      Age: NA(p.survey.age), Affiliation: NA(p.survey.affiliation), 'Watches more': NA(p.survey.watchesMore),
      'News frequency': NA(p.survey.newsFrequency), 'News sources': NA([...(p.survey.newsSources || []), p.survey.otherSource].filter(Boolean)) };
    let cnn = 0, fox = 0;
    for (const s of STATS) {
      const a = p.answers[s.id];
      r[s.id] = a ? `${a.outlet}: ${a.verified ? 'Verified' : 'Skipped'}` : 'N/A';
      if (a?.verified) a.outlet === 'CNN' ? cnn++ : fox++;
    }
    r['CNN verified'] = cnn; r['Fox verified'] = fox;
    return r;
  });
}

function summary(db, groupBy, label) {
  const g = {};
  for (const p of db) {
    const key = p.survey[groupBy] || 'N/A';
    g[key] ??= { CNN: [0, 0], 'Fox News': [0, 0], n: 0 };
    g[key].n++;
    for (const a of Object.values(p.answers)) { g[key][a.outlet][1]++; if (a.verified) g[key][a.outlet][0]++; }
  }
  const pct = ([v, t]) => (t ? `${Math.round((100 * v) / t)}% (${v}/${t})` : 'N/A');
  return `<h2>Verification rate by ${label}</h2><table><tr><th>${label}</th><th>Participants</th><th>CNN-labeled stats verified</th><th>Fox-labeled stats verified</th></tr>` +
    Object.entries(g).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.n}</td><td>${pct(v.CNN)}</td><td>${pct(v['Fox News'])}</td></tr>`).join('') + '</table>';
}

const CHAT_HTML = fs.readFileSync(path.join(__dirname, 'chat-widget.html'), 'utf8');
function adminPage(db) {
  const data = rows(db), cols = data[0] ? Object.keys(data[0]) : [];
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Study admin</title><style>
body{font:14px system-ui,sans-serif;margin:24px;color:#1a1a1a}table{border-collapse:collapse;margin-bottom:28px}
th,td{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f2f2f2}td.na{color:#999}
.wrap{overflow-x:auto}button{cursor:pointer}</style></head><body>
<h1>Study responses (${db.length} participants, ${db.filter(p => p.completedAt).length} completed)</h1>
<p><a href="/admin.csv">Download all responses as CSV</a></p>
${summary(db, 'affiliation', 'Political affiliation')}${summary(db, 'watchesMore', 'Outlet watched more')}
<h2>All participants</h2><p>Stat columns show which outlet the stat was labeled as for that person, and whether they verified it.</p>
<div class="wrap"><table><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}<th></th></tr>
${data.map(r => `<tr>${cols.map(c => `<td${r[c] === 'N/A' ? ' class="na"' : ''}>${esc(r[c])}</td>`).join('')}
<td><form method="post" action="/admin/delete" onsubmit="return confirm('Permanently delete participant ${esc(r.ID)}? Use this when someone withdraws.')">
<input type="hidden" name="id" value="${esc(r.ID)}"><button>Delete</button></form></td></tr>`).join('')}
</table></div>${CHAT_HTML}</body></html>`;
}

function csv(db) {
  const data = rows(db), cols = data[0] ? Object.keys(data[0]) : ['ID'];
  const q = v => `"${String(v).replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`; // leading ' stops spreadsheet formulas
  return [cols.map(q).join(','), ...data.map(r => cols.map(c => q(r[c])).join(','))].join('\r\n');
}

async function admin(req, res, url) {
  const auth = await checkAdmin(req);
  if (auth === 'locked') return send(res, 429, 'Too many wrong passwords. Try again in 15 minutes.', 'text/plain');
  if (auth !== 'ok') {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Study admin"', 'Content-Type': 'text/plain' });
    return res.end(auth === 'disabled' ? 'Set the ADMIN_PASSWORD environment variable to enable the admin page.' : 'Login required');
  }
  // Browsers resend Basic auth on cross-site requests, so block admin POSTs that come from another site.
  if (req.method === 'POST' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(res, 403, { error: 'Cross-site request blocked' });
  const chat = require('./chat');
  if (url === '/admin/chat' && req.method === 'POST') {
    if (!String(req.headers['content-type']).startsWith('application/json')) return send(res, 415, { error: 'JSON required' });
    const out = await chat.send(await jsonBody(req, 4_200_000)); // up to 3 images of 1 MB, base64-encoded
    return send(res, out.error ? 400 : 200, out);
  }
  if (url === '/admin/chat') {
    const q = new URL(req.url, 'http://x').searchParams, issue = Number(q.get('issue'));
    if (!Number.isInteger(issue) || issue < 1) return send(res, 400, { error: 'Bad issue' });
    return send(res, 200, await chat.poll(issue, q.get('since') || ''));
  }
  if (url === '/admin/usage') return send(res, 200, await chat.usage());
  if (url === '/admin/delete' && req.method === 'POST') {
    const id = new URLSearchParams(await rawBody(req, 1000)).get('id');
    if (id) await store.del(id);
    res.writeHead(303, { Location: '/admin' }); return res.end();
  }
  const db = (await store.all()).sort((a, b) => a.consentDate.localeCompare(b.consentDate));
  if (url === '/admin.csv') {
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="responses.csv"', 'Cache-Control': 'no-store' });
    return res.end('﻿' + csv(db));
  }
  send(res, 200, adminPage(db), 'text/html; charset=utf-8');
}

async function handler(req, res) {
  // On Vercel every route is rewritten to /api/index?route=<original path> (vercel.json).
  const u = new URL(req.url, 'http://x'), url = u.searchParams.get('route') || u.pathname;
  try {
    if (req.method === 'POST' && url.startsWith('/api/')) return await api(req, res, url);
    if (url.startsWith('/admin')) return await admin(req, res, url);
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: e.message });
  }
}

module.exports = { handler };
