// Vercel function: every /api/* and /admin* request is rewritten here (see vercel.json).
module.exports = require('../lib/app').handler;
