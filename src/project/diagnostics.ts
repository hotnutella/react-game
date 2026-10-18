import * as fs from 'node:fs';
import * as path from 'node:path';
import { IncomingMessage, ServerResponse } from 'node:http';
import { readProjectConfig } from './index';
import { readProjectBuildState } from './operations';
import { PROJECT_BUILD_STATE_ASSET } from './build';

export const PROJECT_BUILD_STATE_ENDPOINT = '/__react_game__/build-state';

export interface ProjectBuildDiagnostic {
  protocolVersion: 1;
  projectId: string;
  status: 'building' | 'succeeded' | 'failed';
  requestedBuildId: string | null;
  lastSuccessfulBuildId: string | null;
  attemptId: string | null;
  /** A public summary only. Compiler output and filesystem locations remain in the CLI. */
  error: string | null;
}

/** Create a read-only local HTTP endpoint. Returns false for routes it does not own. */
export function createProjectDiagnosticsHandler(directory: string): (request: IncomingMessage, response: ServerResponse) => boolean {
  const root = fs.realpathSync(path.resolve(directory));
  const projectId = readProjectConfig(root).id;
  const fingerprint = (value: string | null) => value && /^sha256-[a-f0-9]{64}$/.test(value) ? value : null;
  return (request, response) => {
    let pathname: string;
    try { pathname = new URL(request.url || '/', 'http://localhost').pathname; }
    catch { return false; }
    if (pathname !== PROJECT_BUILD_STATE_ENDPOINT && pathname !== '/' + PROJECT_BUILD_STATE_ASSET) return false;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end('Method not allowed');
      return true;
    }
    let statusCode = 200;
    let diagnostic: ProjectBuildDiagnostic = {
      protocolVersion: 1, projectId, status: 'failed', requestedBuildId: null,
      lastSuccessfulBuildId: null, attemptId: null, error: 'Build status is unavailable.',
    };
    try {
      const state = readProjectBuildState(root);
      if (!state) throw new Error('Missing state');
      diagnostic = {
        protocolVersion: 1, projectId, status: state.status,
        requestedBuildId: fingerprint(state.requestedBuildId),
        lastSuccessfulBuildId: fingerprint(state.lastSuccessfulBuildId),
        attemptId: state.attemptId && /^[A-Za-z0-9-]{1,80}$/.test(state.attemptId) ? state.attemptId : null,
        error: state.status === 'failed' ? 'The latest project build failed.' : null,
      };
    } catch { statusCode = 503; }
    const body = JSON.stringify(diagnostic);
    response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    response.end(request.method === 'HEAD' ? undefined : body);
    return true;
  };
}
