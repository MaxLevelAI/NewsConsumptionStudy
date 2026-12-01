// The app server: `node server.js` locally; Vercel also runs this file as the app (zero-config Node server).
// Env: PORT (default 3000), ADMIN_PASSWORD, DATA_FILE (default ./data/responses.json)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { handler } = require('./lib/app');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x').pathname;
  if (req.method !== 'GET' || url.startsWith('/admin')) return handler(req, res);
  const file = path.join(PUBLIC, url === '/' ? 'index.html' : path.normalize(url));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`Study running at http://localhost:${PORT}  (admin: /admin)`));
