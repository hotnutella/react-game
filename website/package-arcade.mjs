import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const rootFiles = [
  'package.json', 'package-lock.json', 'react-game.config.json', 'tsconfig.json',
  'webpack.config.cjs', 'index.html', 'LICENSE.txt', 'THIRD_PARTY_LICENSES.txt', 'RUN.txt',
];
const sourceDirectories = ['src', 'public', 'scripts', 'tests', 'vendor'];
const sha256 = value => createHash('sha256').update(value).digest('hex');

function readRegular(root, relative, files) {
  if (!/^[\w./-]+$/.test(relative) || relative.split('/').some(part => part.startsWith('.'))) {
    throw new Error(`Unsupported archive path: ${relative}`);
  }
  const file = join(root, relative);
  const stat = lstatSync(file);
  if (stat.isSymbolicLink()) throw new Error(`Source archive cannot include symlinks: ${relative}`);
  if (stat.isDirectory()) {
    for (const name of readdirSync(file).sort()) readRegular(root, `${relative}/${name}`, files);
  } else {
    if (!stat.isFile() || !/\.(?:[cm]?[jt]sx?|json|html|css|svg|txt|tgz)$/.test(relative)) {
      throw new Error(`Unsupported source archive file: ${relative}`);
    }
    files.set(relative, readFileSync(file));
  }
}

// Small, deterministic USTAR writer: regular files only, no owner paths,
// timestamps, executable hooks, symlinks, external command or package dependency.
function archive(files) {
  const blocks = [];
  for (const [relative, contents] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const name = `neon-drift/${relative}`;
    if (Buffer.byteLength(name) > 100) throw new Error(`Archive path too long: ${name}`);
    const header = Buffer.alloc(512);
    const octal = (value, length) => value.toString(8).padStart(length - 1, '0') + '\0';
    header.write(name, 0, 100, 'utf8');
    header.write(octal(0o644, 8), 100);
    header.write(octal(0, 8), 108);
    header.write(octal(0, 8), 116);
    header.write(octal(contents.length, 12), 124);
    header.write(octal(0, 12), 136);
    header.fill(32, 148, 156);
    header.write('0', 156);
    header.write('ustar\0', 257);
    header.write('00', 263);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(header, contents, Buffer.alloc((512 - contents.length % 512) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks), { level: 9 });
}

export function prepareArcade(root, sourceCommit, engineRevision, expectedEngineSha256) {
  const files = new Map();
  for (const name of [...rootFiles, ...sourceDirectories]) readRegular(root, name, files);
  if (files.size > 200 || [...files.values()].reduce((sum, data) => sum + data.length, 0) > 32 * 1024 * 1024) {
    throw new Error('Arcade source inventory exceeds this bounded example.');
  }
  const engineSha256 = sha256(files.get('vendor/react-game.tgz'));
  if (engineSha256 !== expectedEngineSha256) throw new Error('Arcade engine differs from the accepted engine archive.');
  const build = JSON.parse(readFileSync(join(root, 'dist/build-info.json'), 'utf8'));
  const capturedSource = JSON.parse(readFileSync(join(root, 'dist/game-source.json'), 'utf8'));
  const hashes = Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b)).map(([name, data]) => [name, sha256(data)]));
  if (!/^sha256-[a-f0-9]{64}$/.test(build.buildId) || build.mode !== 'production' || capturedSource.buildId !== build.buildId) {
    throw new Error('Arcade build identity is missing or inconsistent.');
  }
  if (capturedSource.engineSha256 !== engineSha256 ||
      JSON.stringify(Object.entries(capturedSource.files).sort()) !== JSON.stringify(Object.entries(hashes).sort())) {
    throw new Error('Arcade source changed after its build, or the captured inventory differs. Rebuild the arcade.');
  }
  const manifest = { schemaVersion: 1, name: 'Neon Drift', sourceCommit, engineRevision, engineSha256, build, files: hashes };
  files.set('SOURCE_MANIFEST.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  const bytes = archive(files);
  return {
    bytes,
    manifest: { ...manifest, archive: { file: 'neon-drift-source.tar.gz', sha256: sha256(bytes), byteSize: bytes.length } },
  };
}
