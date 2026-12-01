// Admin chatbot: Claude reads and edits the participant-facing files in the GitHub repo.
// Each edit is a commit to the main branch, and Vercel redeploys the site from it.
// Env: ANTHROPIC_API_KEY, GITHUB_TOKEN (contents read/write on the repo), GITHUB_REPO (owner/name), GITHUB_BRANCH (default main)
const Anthropic = require('@anthropic-ai/sdk').default;
const { betaTool } = require('@anthropic-ai/sdk/helpers/beta/json-schema');

const REPO = process.env.GITHUB_REPO || 'MaxLevelAI/NewsConsumptionStudy';
const BRANCH = process.env.GITHUB_BRANCH || 'main';
// Only what participants see is editable; server, login and data code stay out of the bot's reach.
const EDITABLE = p => typeof p === 'string' && /^public\/[\w.\-/]+$/.test(p) && !p.includes('..');

async function gh(path, init = {}) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'study-admin-bot', ...init.headers },
  });
  if (!r.ok && r.status !== 404) throw new Error(`GitHub ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.status === 404 ? null : r.json();
}

const tools = [
  betaTool({
    name: 'list_files',
    description: 'List the files you can read and edit (everything under public/).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: async () => {
      const tree = await gh(`git/trees/${BRANCH}?recursive=1`);
      return tree.tree.filter(f => f.type === 'blob' && EDITABLE(f.path)).map(f => f.path).join('\n');
    },
  }),
  betaTool({
    name: 'read_file',
    description: 'Read the current content of a file, e.g. public/index.html or public/stats.json.',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    run: async ({ path }) => {
      if (!EDITABLE(path)) return 'Error: only files under public/ can be read.';
      const f = await gh(`contents/${path}?ref=${BRANCH}`);
      return f ? Buffer.from(f.content, 'base64').toString('utf8') : 'Error: file not found.';
    },
  }),
  betaTool({
    name: 'write_file',
    description: 'Replace the full content of a file under public/ and publish it. The live site updates about a minute later. Always read the file first and send the complete new content.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' }, summary: { type: 'string', description: 'One-line description of the change, used as the commit message.' } },
      required: ['path', 'content', 'summary'], additionalProperties: false,
    },
    run: async ({ path, content, summary }) => {
      if (!EDITABLE(path)) return 'Error: only files under public/ can be edited.';
      if (path.endsWith('.json')) { try { JSON.parse(content); } catch (e) { return `Error: invalid JSON, nothing saved (${e.message}).`; } }
      const existing = await gh(`contents/${path}?ref=${BRANCH}`);
      await gh(`contents/${path}`, {
        method: 'PUT',
        body: JSON.stringify({ message: `Admin chatbot: ${summary}`.slice(0, 200), content: Buffer.from(content).toString('base64'), branch: BRANCH, sha: existing?.sha }),
      });
      return `Saved ${path}. The live site will update in about a minute.`;
    },
  }),
];

const SYSTEM = `You help the researcher running a high school research study edit the study website. Participants (ages 18-25) sign a consent form, see 10 real political statistics one at a time, each randomly labeled as reported by CNN or Fox News, choose "Verify this statistic" or "Next statistic", answer a short survey, and read a debrief.

Files you can edit:
- public/index.html: every participant page (consent, instructions, statistics, survey, debrief), with inline CSS and JS.
- public/stats.json: the 10 statistics. Each has id, topic, lean (Democratic or Republican), text, source, report, url, and chart {title, unit, points: [[label, value], ...]}.

Rules:
- Read a file before you change it, change only what was asked, and send the complete file back to write_file.
- Every change goes live for participants about a minute after you save it. If a request is ambiguous, ask before saving.
- Keep every statistic accurate and tied to an official data source (Census, BLS, CDC, Treasury, etc.). Do not invent numbers. If asked for a number you are not sure of, say so.
- Keep 5 Democratic-leaning and 5 Republican-leaning statistics. Keep each statistic's id unless asked otherwise, because collected responses refer to it.
- Never remove required parts of the consent form (purpose, data collected, who sees it, feedback, voluntary participation, right to withdraw, contact information) or the debrief's disclosure that the outlet labels were randomly assigned.
- You cannot change the server, admin page, login or stored responses. If asked, explain that this needs a developer.
- Reply briefly in plain language, saying what you changed.`;

async function chat(messages) {
  if (!process.env.ANTHROPIC_API_KEY || !process.env.GITHUB_TOKEN) return { reply: 'The chatbot is not set up yet: add ANTHROPIC_API_KEY and GITHUB_TOKEN to the Vercel project settings.' };
  const history = (Array.isArray(messages) ? messages : [])
    .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-20).map(m => ({ role: m.role, content: m.content.slice(0, 8000) }));
  if (history.at(-1)?.role !== 'user') return { reply: 'Please type a message.' };

  const client = new Anthropic();
  const final = await client.beta.messages.toolRunner({
    model: 'claude-opus-5-5',
    max_tokens: 64000,
    stream: true,
    max_iterations: 12,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'medium' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM,
    tools,
    messages: history,
  }).runUntilDone();

  if (final.stop_reason === 'refusal') return { reply: 'Sorry, I can’t help with that request.' };
  const reply = final.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  return { reply: reply || 'Done.' };
}

module.exports = { chat };
