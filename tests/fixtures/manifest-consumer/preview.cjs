const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function createPreviewServer(directory = path.join(__dirname, 'dist')) {
  const root = path.resolve(directory);
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8' };
  return http.createServer((request, response) => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); }
    catch { response.writeHead(400).end(); return; }
    if (pathname === '/nested') { response.writeHead(302, { Location: '/nested/' }).end(); return; }
    if (pathname.startsWith('/nested/')) pathname = pathname.slice('/nested'.length);
    const filename = path.resolve(root, '.' + (pathname.endsWith('/') ? pathname + 'index.html' : pathname));
    if (!filename.startsWith(root + path.sep)) { response.writeHead(403).end(); return; }
    fs.readFile(filename, (error, content) => {
      if (error) { response.writeHead(404).end('Not found'); return; }
      response.writeHead(200, { 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream' });
      response.end(content);
    });
  });
}

module.exports = { createPreviewServer };
if (require.main === module) {
  const port = Number(process.env.PORT || 4186);
  createPreviewServer().listen(port, '127.0.0.1', () => {
    console.log(`Manifest fixture: http://127.0.0.1:${port}/ and http://127.0.0.1:${port}/nested/`);
  });
}
