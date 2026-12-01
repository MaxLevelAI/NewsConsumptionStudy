// Storage: Upstash Redis on Vercel (env vars set by the Marketplace integration), a JSON file when run locally.
const fs = require('node:fs');
const path = require('node:path');

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(...commands) { // one round trip for any number of commands
  const r = await fetch(`${URL_}/pipeline`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(commands) });
  if (!r.ok) throw new Error(`Database error ${r.status}`);
  const out = await r.json();
  const err = out.find(x => x.error);
  if (err) throw new Error(err.error);
  return out.map(x => x.result);
}

const redisStore = {
  async all() {
    const [ids] = await redis(['SMEMBERS', 'participants']);
    if (!ids.length) return [];
    const [vals] = await redis(['MGET', ...ids.map(id => `p:${id}`)]);
    return vals.filter(Boolean).map(v => JSON.parse(v)).sort((a, b) => a.consentDate.localeCompare(b.consentDate));
  },
  async get(id) { const [v] = await redis(['GET', `p:${id}`]); return v ? JSON.parse(v) : null; },
  async put(p) { await redis(['SET', `p:${p.id}`, JSON.stringify(p)], ['SADD', 'participants', p.id]); },
  async del(id) { await redis(['DEL', `p:${id}`], ['SREM', 'participants', id]); },
  async hit(key, ttl) { const [n] = await redis(['INCR', key], ['EXPIRE', key, ttl, 'NX']); return n; },
  async count(key) { const [n] = await redis(['GET', key]); return Number(n) || 0; },
};

function fileStore() {
  const file = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'responses.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let db = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  const save = () => { fs.writeFileSync(file + '.tmp', JSON.stringify(db, null, 2)); fs.renameSync(file + '.tmp', file); };
  const hits = new Map(); // shortcut: login counters reset on restart, fine for local use only
  return {
    async all() { return db; },
    async get(id) { return db.find(p => p.id === id) || null; },
    async put(p) { db = db.filter(x => x.id !== p.id).concat(p); save(); },
    async del(id) { db = db.filter(p => p.id !== id); save(); },
    async hit(key) { hits.set(key, (hits.get(key) || 0) + 1); return hits.get(key); },
    async count(key) { return hits.get(key) || 0; },
  };
}

if (process.env.VERCEL && !URL_) throw new Error('No database connected: add Upstash Redis to this Vercel project.');
module.exports = URL_ ? redisStore : fileStore();
