import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const source = dirname(fileURLToPath(import.meta.url));
const repo = dirname(source);
const options = {};
for (let i = 2; i < process.argv.length; i += 2) {
  if (!['--demo-dir', '--kit', '--source-revision'].includes(process.argv[i]) || !process.argv[i + 1]) {
    throw new Error('Usage: node website/build.mjs [--demo-dir <accepted-export>] [--kit <accepted-kit.tar.gz>] [--source-revision <40-hex-commit>]');
  }
  options[process.argv[i]] = process.argv[i] === '--source-revision' ? process.argv[i + 1] : resolve(process.argv[i + 1]);
}
const commit = options['--source-revision'] ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Source revision must be the full 40-character lowercase commit hash recorded with the source package.');
const demo = options['--demo-dir'] ?? join(repo, '.local-plans/verification/pt120/garden-web');
const kit = options['--kit'] ?? join(repo, '.local-plans/verification/pt120/react-game-demo-kit.tar.gz');
const inputs = JSON.parse(readFileSync(join(source, 'inputs.json'), 'utf8'));
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const walk = (directory, prefix = '') => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
  const relative = prefix + entry.name;
  if (entry.isSymbolicLink()) throw new Error(`Symlink is not a site input: ${relative}`);
  return entry.isDirectory() ? walk(join(directory, entry.name), `${relative}/`) : [relative];
});
if (!existsSync(demo) || !existsSync(kit)) throw new Error('Accepted preview inputs are missing. Supply --demo-dir and --kit; see website/inputs.json for exact identities.');
const expectedFiles = Object.keys(inputs.demoFiles).sort();
if (JSON.stringify(walk(demo).sort()) !== JSON.stringify(expectedFiles)) throw new Error('Demo inventory differs from the accepted export.');
for (const [name, hash] of Object.entries(inputs.demoFiles)) {
  if (digest(join(demo, name)) !== hash) throw new Error(`Demo hash mismatch: ${name}`);
}
if (digest(kit) !== inputs.kitSha256) throw new Error('Kit hash mismatch.');
const output = join(source, 'dist');
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
cpSync(join(source, 'public'), output, { recursive: true });
mkdirSync(join(output, 'downloads'), { recursive: true });
cpSync(kit, join(output, 'downloads/react-game-demo-kit.tar.gz'));
cpSync(demo, join(output, 'play/signal-garden'), { recursive: true });

const pages = [
  ['index', 'React Game — Small worlds. Built with React.', 'Build Canvas games with familiar React components, a working starter and editable source.'],
  ['showcase', 'Showcase — React Game', 'Play Signal Garden and explore the existing Night Port example.'],
  ['getting-started', 'Getting started — React Game', 'Create a playable Signal Garden project, change two rules and export the result.'],
  ['docs', 'Documentation — React Game', 'Learn the supported Canvas renderer, UI components, asset tools and project workflow.'],
  ['feedback', 'Early access and feedback — React Game', 'Share developer feedback or volunteer for one independent walkthrough.'],
];
const layout = readFileSync(join(source, 'layout.html'), 'utf8');
for (const [name, title, description] of pages) {
  let content = readFileSync(join(source, 'pages', `${name}.html`), 'utf8');
  if (['getting-started', 'docs', 'feedback'].includes(name)) content = `<div class="wrap">${content}</div>`;
  let page = layout.replace('{{title}}', title).replace('{{description}}', description).replace('{{content}}', content);
  page = page.replace(/\{\{nav_([^}]+)\}\}/g, (_, nav) => nav === name ? 'aria-current="page"' : '');
  if (/\{\{[^}]+\}\}/.test(page)) throw new Error(`Unresolved layout variable in ${name}`);
  writeFileSync(join(output, `${name}.html`), page);
}
writeFileSync(join(output, 'build-info.json'), JSON.stringify({ sourceCommit: commit, engineRevision: inputs.engineRevision, demoBuildId: inputs.demoBuildId, kitSha256: inputs.kitSha256 }, null, 2) + '\n');
const files = Object.fromEntries(walk(output).sort().map(name => [name, digest(join(output, name))]));
writeFileSync(join(output, 'site-manifest.json'), JSON.stringify({ schemaVersion: 1, files }, null, 2) + '\n');
console.log(`Built ${pages.length} pages and ${Object.keys(files).length} verified static files in website/dist.`);
console.log(`Source commit: ${commit}; Garden export and kit bytes preserved.`);
