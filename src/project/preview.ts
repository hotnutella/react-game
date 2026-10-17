import * as fs from 'node:fs';
import * as path from 'node:path';
import * as http from 'node:http';
import { readProjectConfig } from './index';
import { readProjectBuildState, validateCurrentBuild } from './operations';
import { createProjectDiagnosticsHandler } from './diagnostics';

export interface ProjectPreviewOptions {
  directory: string;
  /** Loopback port; zero selects an available port. Defaults to PORT or 4173. */
  port?: number;
}

export interface ProjectPreview {
  url: string;
  close(): Promise<void>;
}

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
};

/** Serve an existing successful build locally; close owns all server connections. */
export async function startProjectPreview(options: ProjectPreviewOptions): Promise<ProjectPreview> {
  const project = fs.realpathSync(path.resolve(options.directory));
  const config = readProjectConfig(project);
  const initialState = validateCurrentBuild(project);
  const output = fs.realpathSync(path.resolve(project, config.paths.output));
  if (!output.startsWith(project + path.sep)) throw new Error('The output must stay inside the project directory.');
  if (!fs.statSync(path.join(output, 'index.html')).isFile()) throw new Error('Build the game first: npm run build');
  const port = options.port ?? Number(process.env.PORT || 4173);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer between 0 and 65535.');
  const buildId = initialState.buildId;
  const diagnostics = createProjectDiagnosticsHandler(project);
  const server = http.createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (diagnostics(request, response)) return;
    // The operation runner owns artifact validation. Its durable state prevents
    // this already-running preview from claiming a failed rebuild is current.
    try {
      const state = readProjectBuildState(project);
      const metadata = JSON.parse(fs.readFileSync(path.join(output, 'build-info.json'), 'utf8'));
      if (metadata.buildId !== buildId || !state || state.status !== 'succeeded' || state.buildId !== buildId || state.artifactDigest !== initialState.artifactDigest) {
        response.writeHead(503).end('The build is not current. Run npm run build and restart the preview.');
        return;
      }
    } catch {
      response.writeHead(503).end('Build status is unavailable.');
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end('Method not allowed');
      return;
    }
    let pathname: string;
    try { pathname = decodeURIComponent(new URL(request.url!, 'http://localhost').pathname); }
    catch { response.writeHead(400).end('Bad request'); return; }
    if (pathname.includes('\0') || pathname.includes('\\')) {
      response.writeHead(400).end('Bad request');
      return;
    }
    const filename = path.resolve(output, '.' + (pathname.endsWith('/') ? pathname + 'index.html' : pathname));
    if (!filename.startsWith(output + path.sep)) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    fs.realpath(filename, (realError, realFilename) => {
      if (realError) { response.writeHead(404).end('Not found'); return; }
      if (!realFilename.startsWith(output + path.sep)) {
        response.writeHead(403).end('Forbidden');
        return;
      }
      fs.readFile(realFilename, (error, content) => {
        if (error) { response.writeHead(404).end('Not found'); return; }
        response.writeHead(200, {
          'Content-Type': mime[path.extname(realFilename)] || 'application/octet-stream',
          'Content-Length': content.length,
        });
        response.end(request.method === 'HEAD' ? undefined : content);
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const address = server.address() as import('node:net').AddressInfo;
  let closing: Promise<void> | undefined;
  return {
    url: `http://127.0.0.1:${address.port}`,
    close() {
      if (!closing) closing = new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections?.();
      });
      return closing;
    },
  };
}
