// Admin chatbot backend. Each conversation is a GitHub issue labeled "site-edit"; every message mentions @claude,
// which starts .github/workflows/claude.yml (Claude Code on the researcher's Pro/Max plan).
// Env: GITHUB_TOKEN (fine-grained, this repo only: Issues + Contents read/write), GITHUB_REPO (owner/name)
const crypto = require('node:crypto');

const REPO = process.env.GITHUB_REPO || 'MaxLevelAI/NewsConsumptionStudy';
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const MAX_IMAGES = 3, MAX_IMAGE_BYTES = 1_000_000;
const USAGE_RE = /<!-- usage (\{.*?\}) -->/;

async function gh(path, init = {}) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'study-admin', ...init.headers },
  });
  if (!r.ok) throw new Error(`GitHub ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.status === 204 ? null : r.json();
}
const ready = () => !!process.env.GITHUB_TOKEN;
const NOT_READY = 'The chatbot is not set up yet: add GITHUB_TOKEN to the Vercel project settings.';

// Images are committed to public/uploads/ so Claude can look at them and use them on the site.
async function uploadImages(images) {
  if (!Array.isArray(images)) return [];
  if (images.length > MAX_IMAGES) throw new Error(`Attach at most ${MAX_IMAGES} images.`);
  const out = [];
  for (const img of images) {
    const ext = IMAGE_TYPES[img?.type];
    if (!ext || typeof img.data !== 'string') throw new Error('Images must be PNG, JPEG, GIF or WebP.');
    const bytes = Buffer.from(img.data, 'base64');
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('Each image must be under 1 MB.');
    const name = `${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    await gh(`contents/public/uploads/${name}`, { method: 'PUT', body: JSON.stringify({ message: `Admin chatbot: upload ${name}`, content: bytes.toString('base64') }) });
    out.push(`public/uploads/${name}`);
  }
  return out;
}

async function send({ message, issue, images }) {
  if (!ready()) return { error: NOT_READY };
  const text = typeof message === 'string' ? message.trim().slice(0, 8000) : '';
  if (!text && !images?.length) return { error: 'Please type a message.' };
  const files = await uploadImages(images);
  const attached = files.length
    ? '\n\nAttached images (open them with the Read tool):\n' + files.map(f => `- ${f}\n\n  ![](https://raw.githubusercontent.com/${REPO}/main/${f})`).join('\n')
    : '';
  const body = `@claude ${text}${attached}`;
  if (Number.isInteger(issue) && issue > 0) {
    const c = await gh(`issues/${issue}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
    return { issue, since: c.created_at };
  }
  const created = await gh('issues', { method: 'POST', body: JSON.stringify({ title: `Site edit: ${(text || 'image').slice(0, 60)}`, body, labels: ['site-edit'] }) });
  // Public repo: lock so only collaborators can comment on the conversation Claude reads.
  await gh(`issues/${created.number}/lock`, { method: 'PUT', body: JSON.stringify({ lock_reason: 'resolved' }) }).catch(() => {});
  return { issue: created.number, since: created.created_at };
}

// Bot replies posted since the researcher's latest message. done = the workflow's final usage comment has arrived.
async function poll(issue, since) {
  if (!ready()) return { error: NOT_READY };
  const comments = await gh(`issues/${issue}/comments?per_page=100`);
  const bots = comments.filter(c => c.user?.type === 'Bot' && c.updated_at >= since);
  const clean = s => s.replace(/<!--[\s\S]*?-->/g, '').replace(/<img[^>]*>/g, '').trim();
  return {
    replies: bots.map(c => ({ author: c.user.login, body: clean(c.body), url: c.html_url })),
    done: bots.some(c => USAGE_RE.test(c.body)),
    url: `https://github.com/${REPO}/issues/${issue}`,
  };
}

// Totals from the usage comments the workflow posts after every run.
async function usage() {
  if (!ready()) return { error: NOT_READY };
  const now = Date.now(), weekAgo = new Date(now - 7 * 864e5).toISOString();
  const comments = await gh(`issues/comments?since=${weekAgo}&per_page=100&sort=created&direction=desc`);
  const total = () => ({ runs: 0, tokens: 0, cost: 0 });
  const h5 = total(), d7 = total();
  for (const c of comments) {
    const m = c.user?.type === 'Bot' && USAGE_RE.exec(c.body);
    if (!m) continue;
    let u; try { u = JSON.parse(m[1]); } catch { continue; }
    const age = now - Date.parse(c.created_at);
    for (const [t, win] of [[h5, 5 * 36e5], [d7, 7 * 864e5]]) if (age <= win) { t.runs++; t.tokens += +u.tokens || 0; t.cost += +u.cost || 0; }
  }
  return { h5, d7 };
}

module.exports = { send, poll, usage };
