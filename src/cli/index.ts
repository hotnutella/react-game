#!/usr/bin/env node

import * as path from 'path';
import * as fs from 'fs';
import {
  createProject, CreateProjectOptions, runProjectOperation, startProjectOperation,
  ProjectOperationResult,
  exportProject, readExportArtifact, createProjectHandoff, verifyProjectHandoff,
  prepareFlyRelease, publishFlyRelease, rollbackFlyRelease, getFlyReleaseStatus,
} from '../project';

const { generateConsolidatedTypes, parseManifestArgs } = require('./generate-consolidated-types');
const { watchManifestsFolder } = require('./watch-manifests');

const commands: Record<string, { description: string; usage: string; example: string }> = {
  export: {
    description: 'Export the verified production build as a portable web directory and ZIP',
    usage: 'react-game export <project> <destination>',
    example: 'react-game export . ../night-port-export',
  },
  'verify-export': {
    description: 'Verify an exported artifact without project or engine sources',
    usage: 'react-game verify-export <artifact>', example: 'react-game verify-export ../night-port-export',
  },
  handoff: {
    description: 'Create a checked source handoff with locked dependencies',
    usage: 'react-game handoff <project> <destination>', example: 'react-game handoff . ../night-port-source',
  },
  'verify-handoff': {
    description: 'Verify the source handoff inventory before installation',
    usage: 'react-game verify-handoff <directory>', example: 'react-game verify-handoff ../night-port-source',
  },
  'release-prepare': {
    description: 'Prepare a Fly.io container context from a checked export; no network activity',
    usage: 'react-game release-prepare <artifact> <destination> --app <name> --region <region>',
    example: 'react-game release-prepare ../night-port-export ../night-port-release --app my-game --region mad',
  },
  ...Object.fromEntries(['publish', 'update'].map(name => [`release-${name}`, {
    description: `${name === 'publish' ? 'Publish' : 'Update'} a prepared release to its selected Fly.io application`,
    usage: `react-game release-${name} <prepared-release> --history <directory>`,
    example: `react-game release-${name} ../night-port-release --history ../night-port-history`,
  }])),
  'release-status': {
    description: 'Check the live release against every recorded artifact file',
    usage: 'react-game release-status --history <directory>',
    example: 'react-game release-status --history ../night-port-history',
  },
  'release-rollback': {
    description: 'Restore a recorded immutable Fly.io image without changing project source',
    usage: 'react-game release-rollback <release-id> --history <directory>',
    example: 'react-game release-rollback <release-id> --history ../night-port-history',
  },
  ...Object.fromEntries(['dev', 'check', 'build', 'preview'].map(name => [name, {
    description: `Run the configured project ${name} operation`,
    usage: `react-game ${name} [directory] [--json]${['dev', 'preview'].includes(name) ? ' [--port <0-65535>]' : ''}`,
    example: `react-game ${name} . --json`,
  }])),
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

async function artifactOperation(command: string, args: string[]) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) { console.log(commands[command].usage); return; }
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  const allowed = command === 'release-prepare' ? ['--app', '--region'] : command.startsWith('release-') ? ['--history'] : [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith('-')) { positional.push(arg); continue; }
    if (!allowed.includes(arg) || flags[arg] !== undefined) throw new Error(`Unknown or duplicate option: ${arg}`);
    const value = args[++index];
    if (!value || value.startsWith('-')) throw new Error(`Value required for ${arg}`);
    flags[arg] = value;
  }
  const count = ['export', 'handoff', 'release-prepare'].includes(command) ? 2 : command === 'release-status' ? 0 : 1;
  if (positional.length !== count || allowed.some(flag => !flags[flag])) throw new Error('Required arguments are missing or unexpected arguments were supplied');
  let result: unknown;
  const options = { historyDirectory: flags['--history'], onOutput: (text: string) => process.stderr.write(text) };
  switch (command) {
    case 'export': result = exportProject({ directory: positional[0], destination: positional[1] }); break;
    case 'verify-export': result = readExportArtifact(positional[0]).manifest; break;
    case 'handoff': result = createProjectHandoff({ directory: positional[0], destination: positional[1] }); break;
    case 'verify-handoff': result = verifyProjectHandoff(positional[0]); break;
    case 'release-prepare': result = prepareFlyRelease({ artifactDirectory: positional[0], destination: positional[1], app: flags['--app'], region: flags['--region'] }); break;
    case 'release-publish':
    case 'release-update': result = await publishFlyRelease({ ...options, directory: positional[0], operation: command === 'release-publish' ? 'publish' : 'update' }); break;
    case 'release-rollback': result = await rollbackFlyRelease({ ...options, releaseId: positional[0] }); break;
    case 'release-status': {
      const status = await getFlyReleaseStatus(options); result = status;
      if (status.status === 'mismatch') process.exitCode = 1;
      break;
    }
  }
  console.log(JSON.stringify(result, null, 2));
}

async function projectOperation(command: 'dev' | 'check' | 'build' | 'preview', args: string[]) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(commands[command].usage);
    return;
  }
  let directory = '.';
  let positional = false;
  let json = false;
  let port: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--json') {
      if (json) throw new Error('Duplicate --json option');
      json = true;
    } else if (argument === '--port') {
      if (!['dev', 'preview'].includes(command)) throw new Error('--port is only supported for dev and preview');
      if (port !== undefined) throw new Error('Duplicate --port option');
      const value = args[++index];
      if (!value || !/^\d+$/.test(value) || Number(value) > 65535) throw new Error('--port must be an integer between 0 and 65535');
      port = String(Number(value));
    } else if (argument.startsWith('-')) {
      throw new Error(`Unknown ${command} option: ${argument}`);
    } else {
      if (positional || !argument) throw new Error('Only one project directory is allowed');
      positional = true;
      directory = argument;
    }
  }
  const report = (result: ProjectOperationResult) => {
    if (json) console.log(JSON.stringify(result));
    else {
      const identity = result.buildId ? ` (${result.buildId})` : '';
      console.log(`${result.operation}: ${result.status}${identity}${result.url ? ` ${result.url}` : ''}`);
      if (result.error) console.error(result.error);
    }
  };
  const failureCode = (value: number | null) => value !== null && value > 0 && value <= 255 ? value : 1;
  const options = {
    env: port === undefined ? undefined : { PORT: port },
    onStatus: report,
    onOutput: (chunk: string, stream: 'stdout' | 'stderr') => {
      (json || stream === 'stderr' ? process.stderr : process.stdout).write(chunk);
    },
  };
  if (command === 'check' || command === 'build') {
    const controller = new AbortController();
    let signalCode: number | undefined;
    const interrupt = () => { signalCode ??= 130; controller.abort(); };
    const terminate = () => { signalCode ??= 143; controller.abort(); };
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', terminate);
    try {
      const result = await runProjectOperation(directory, command, { ...options, signal: controller.signal });
      process.exitCode = signalCode ?? (result.status === 'succeeded' ? 0 : failureCode(result.exitCode));
    } finally {
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', terminate);
    }
    return;
  }
  const handle = startProjectOperation(directory, command, options);
  let signalCode: number | undefined;
  const interrupt = () => { signalCode ??= 130; void handle.stop(); };
  const terminate = () => { signalCode ??= 143; void handle.stop(); };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  try {
    const result = await handle.result;
    process.exitCode = signalCode ?? (result.status === 'stopped' ? 0 : failureCode(result.exitCode));
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', terminate);
  }
}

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
  console.log('After stopping preview, export the built game or hand off its source:');
  console.log('  npm run export -- ../game-export');
  console.log('  npm run handoff -- ../game-source');
  console.log('Send a pulse to light the garden; reset to play again.');
  console.log('Optional resource recipe: edit src/garden.config.ts (goal and chargeCapacity).');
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

async function main() {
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
    if (['export', 'verify-export', 'handoff', 'verify-handoff'].includes(command) || command.startsWith('release-')) {
      await artifactOperation(command, args);
      return;
    }
    if (command === 'dev' || command === 'check' || command === 'build' || command === 'preview') {
      await projectOperation(command, args);
      return;
    }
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
