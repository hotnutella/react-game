#!/usr/bin/env node

import * as path from 'path';
import * as fs from 'fs';

const { generateConsolidatedTypes, parseManifestArgs } = require('./generate-consolidated-types');
const { watchManifestsFolder } = require('./watch-manifests');

const commands = {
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
  console.log('ReactGame CLI - Manifest Management Tools\n');
  console.log('Available commands:\n');
  Object.entries(commands).forEach(([command, info]) => {
    console.log(`  ${command.padEnd(16)} ${info.description}`);
    console.log(`  ${''.padEnd(16)} Usage: ${info.usage}`);
    console.log(`  ${''.padEnd(16)} Example: ${info.example}\n`);
  });
  console.log('--base-path defaults to ./manifests/ and controls generated hook URLs.');
  console.log('Relative texture URLs resolve from the manifest URL.');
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
