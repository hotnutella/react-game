const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { readProjectConfig } = require('react-game/project');

const project = fs.realpathSync(path.resolve(__dirname, '..'));
const config = readProjectConfig(project);
const output = path.resolve(project, config.paths.output);
if (!fs.existsSync(path.join(output, 'index.html'))) throw new Error('Build the game first: npm run build');
const directory = fs.realpathSync(output);
if (!directory.startsWith(project + path.sep)) throw new Error('The output must not link outside the project directory.');
const port = Number(process.env.PORT || 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer between 0 and 65535.');

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
};

const server = http.createServer((request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end('Method not allowed');
    return;
  }
  let pathname;
  try { pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); }
  catch { response.writeHead(400).end('Bad request'); return; }
  if (pathname.includes('\0') || pathname.includes('\\')) {
    response.writeHead(400).end('Bad request');
    return;
  }
  const filename = path.resolve(directory, '.' + (pathname.endsWith('/') ? pathname + 'index.html' : pathname));
  if (!filename.startsWith(directory + path.sep)) {
    response.writeHead(403).end('Forbidden');
    return;
  }
  fs.realpath(filename, (realError, realFilename) => {
    if (realError) { response.writeHead(404).end('Not found'); return; }
    if (!realFilename.startsWith(directory + path.sep)) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    fs.readFile(realFilename, (error, content) => {
      if (error) { response.writeHead(404).end('Not found'); return; }
      response.writeHead(200, {
        'Content-Type': mime[path.extname(realFilename)] || 'application/octet-stream',
        'Content-Length': content.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(request.method === 'HEAD' ? undefined : content);
    });
  });
});

server.on('error', error => { console.error(error.message); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => {
  console.log(`Signal Garden: http://127.0.0.1:${server.address().port}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  server.closeAllConnections?.();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
