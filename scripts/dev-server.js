'use strict';

// Tiny local server so the app can be run with `npm run dev` and no Vercel.
// Serves the static files and mounts the same api/*.js handlers Vercel runs.

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendStatic(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
    res.setHeader('content-type', TYPES[path.extname(filePath)] || 'application/octet-stream');
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname.startsWith('/api/')) {
    const name = url.pathname.replace('/api/', '').replace(/\/$/, '');
    const file = path.join(ROOT, 'api', `${name}.js`);
    if (!fs.existsSync(file)) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'no_such_api' }));
      return;
    }
    req.query = Object.fromEntries(url.searchParams.entries());
    try {
      require(file)(req, res);
    } catch (err) {
      console.error(err);
      res.statusCode = 500;
      res.end(JSON.stringify({ error: 'handler_crashed', message: err.message }));
    }
    return;
  }

  let filePath = path.join(ROOT, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!path.extname(filePath)) {
    if (fs.existsSync(`${filePath}.html`)) filePath = `${filePath}.html`;
  }
  sendStatic(res, filePath);
});

server.listen(PORT, () => console.log(`dev server on http://localhost:${PORT}`));
