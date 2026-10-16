#!/usr/bin/env node

import * as path from 'path';
import * as fs from 'fs';
import { createProject, CreateProjectOptions } from '../project';

const { generateConsolidatedTypes, parseManifestArgs } = require('./generate-consolidated-types');
const { watchManifestsFolder } = require('./watch-manifests');

const commands = {
  'create': {
    description: 'Create an original Canvas starter in a new or empty directory',
    usage: 'react-game create <directory> [--id <project-id>] [--engine-package <local.tgz>]',
    example: 'react-game create signal-garden --engine-package ./react-game-0.1.0.tgz'
  },
  'generate-types': {
    description: 'Generate TypeScript types from manifest files',
    usage: 'react-game generate-types <manifests-dir> [--base-path <URL prefix>]',
    example: 'react-game generate-types public/manifests --base-path ./manifests/'
  },
  'watch-manifests': {
    description: 'Watch manifest files and auto-regenerate types',
    usage: 'react-game watch-manifests <manifests-dir> [--base-path <URL prefix>]',
    example: 'react-game watch-manifests public/manifests --base-path /game/manifests/'
  },
  'init-manifests': {
    description: 'Initialize manifest system in your project',
    usage: 'react-game init-manifests [manifests-dir] [--base-path <URL prefix>]',
    example: 'react-game init-manifests public/manifests'
  }
};

function showHelp() {
  console.log('ReactGame CLI - Project and Manifest Tools\n');
  console.log('Available commands:\n');
  Object.entries(commands).forEach(([command, info]) => {
    console.log(`  ${command.padEnd(16)} ${info.description}`);
    console.log(`  ${''.padEnd(16)} Usage: ${info.usage}`);
    console.log(`  ${''.padEnd(16)} Example: ${info.example}\n`);
  });
  console.log('--base-path defaults to ./manifests/ and controls generated hook URLs.');
  console.log('Relative texture URLs resolve from the manifest URL.');
}

function createStarter(args: string[]) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(commands.create.usage);
    return;
  }
  if (!args[0] || args[0].startsWith('-')) throw new Error('Project directory required');
  const options: CreateProjectOptions = { directory: args[0] };
  const seen = new Set<string>();
  for (let index = 1; index < args.length; index += 2) {
    const flag = args[index];
    if (!['--id', '--engine-package'].includes(flag)) throw new Error(`Unknown create option: ${flag}`);
    if (seen.has(flag)) throw new Error(`Duplicate create option: ${flag}`);
    const value = args[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`Value required for ${flag}`);
    seen.add(flag);
    if (flag === '--id') options.id = value;
    else options.enginePackage = value;
  }
  const result = createProject(options);
  console.log(`Created ${result.config.id} in ${result.directory}`);
  console.log(`Project contract: ${result.configPath}`);
  console.log('From that directory, run:');
  console.log('  npm install');
  console.log('  npm run dev');
  console.log('  npm run build');
  console.log('  npm run preview');
  console.log('Send a pulse to light the garden; reset to play again.');
}

function initManifests(manifestsDir: string, basePath: string) {
  fs.mkdirSync(manifestsDir, { recursive: true });
  const exampleManifest = {
    textures: {
      hero: '../assets/hero.png',
      enemy: '../assets/enemy.png',
      background: '../assets/background.jpg'
    },
    metadata: {
      version: '1.0.0',
      name: 'Game Assets',
      description: 'Main game asset manifest'
    }
  };
  const manifestPath = path.join(manifestsDir, 'game_manifest.json');
  if (!fs.existsSync(manifestPath)) {
    fs.writeFileSync(manifestPath, JSON.stringify(exampleManifest, null, 2) + '\n');
    console.log(`Created example manifest: ${manifestPath}`);
  }
  generateConsolidatedTypes(manifestsDir, basePath);
  console.log('Manifest system initialized.');
  console.log(`Edit ${manifestPath}, then serve this directory at ${basePath}.`);
  console.log('Import useGameManifest from the generated manifestTypes file.');
  console.log('Each generated hook also accepts an explicit manifest URL.');
}

function main() {
  const [,, command, ...args] = process.argv;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    showHelp();
    return;
  }
  if (!Object.prototype.hasOwnProperty.call(commands, command)) {
    console.error(`Unknown command: ${command}`);
    console.error('Run "react-game help" to see available commands');
    process.exitCode = 1;
    return;
  }

  try {
    if (command === 'create') {
      createStarter(args);
      return;
    }
    const { manifestsDir, basePath } = parseManifestArgs(args, command === 'init-manifests' ? 'src/manifests' : undefined);
    switch (command) {
      case 'generate-types':
        generateConsolidatedTypes(manifestsDir, basePath);
        break;
      case 'watch-manifests':
        watchManifestsFolder(manifestsDir, basePath);
        break;
      case 'init-manifests':
        initManifests(manifestsDir, basePath);
        break;
    }
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    console.error(`Usage: ${commands[command as keyof typeof commands].usage}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

export { main };
