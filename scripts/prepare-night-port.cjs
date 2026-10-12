const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repository = path.resolve(__dirname, '..');
const application = path.join(repository, 'examples/night-port');
const vendor = path.join(application, 'vendor');
mkdirSync(vendor, { recursive: true });

// prepack builds the public library. No symlink or alias to its source is used.
execFileSync('npm', ['pack', '--pack-destination', vendor], {
  cwd: repository,
  stdio: 'inherit',
});
execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund',
  `./vendor/react-game-${require('../package.json').version}.tgz`], {
  cwd: application,
  stdio: 'inherit',
});
