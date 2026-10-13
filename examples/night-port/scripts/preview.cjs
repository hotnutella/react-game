const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const directory = path.resolve(__dirname, '../dist');
if (!fs.existsSync(path.join(directory, 'index.html'))) {
  throw new Error('Build the application first: npm run build');
}
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8' };
http.createServer((request, response) => {
  let pathname;
  try { pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); }
  catch { response.writeHead(400).end(); return; }
  const filename = path.resolve(directory, '.' + (pathname.endsWith('/') ? pathname + 'index.html' : pathname));
  if (!filename.startsWith(directory + path.sep)) {
    response.writeHead(403).end(); return;
  }
  fs.readFile(filename, (error, content) => {
    if (error) { response.writeHead(404).end('Not found'); return; }
    response.writeHead(200, { 'Content-Type': mime[path.extname(filename)] || 'application/octet-stream' });
    response.end(content);
  });
}).listen(4173, '127.0.0.1', () => console.log('Night Port: http://127.0.0.1:4173'));
