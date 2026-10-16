#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const DEFAULT_BASE_PATH = './manifests/';

function normalizeBasePath(basePath = DEFAULT_BASE_PATH) {
  if (typeof basePath !== 'string' || !basePath || /[\s\\?#]/.test(basePath)) {
    throw new Error('base path must be a nonempty URL directory prefix without whitespace, backslashes, a query, or a fragment');
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(basePath)) {
    if (!/^https?:\/\//i.test(basePath)) {
      throw new Error('base path URL must use HTTP or HTTPS with //');
    }
    let url;
    try {
      url = new URL(basePath);
    } catch {
      throw new Error(`Invalid base path URL: ${basePath}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('base path URL must use HTTP or HTTPS');
    }
  } else if (basePath.startsWith('//')) {
    try {
      new URL(`https:${basePath}`);
    } catch {
      throw new Error(`Invalid base path URL: ${basePath}`);
    }
  }
  return basePath.endsWith('/') ? basePath : `${basePath}/`;
}

function parseManifestArgs(args, defaultDirectory) {
  let manifestsDir;
  let basePath;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--base-path') {
      if (basePath !== undefined) {
        throw new Error('--base-path may only be provided once');
      }
      const value = args[++index];
      if (!value || value.startsWith('-')) {
        throw new Error('--base-path requires a URL directory prefix');
      }
      basePath = value;
    } else if (argument.startsWith('-')) {
      throw new Error(`Unknown option: ${argument}`);
    } else if (manifestsDir !== undefined) {
      throw new Error(`Unexpected argument: ${argument}`);
    } else {
      manifestsDir = argument;
    }
  }
  if (manifestsDir === undefined) manifestsDir = defaultDirectory;
  if (!manifestsDir) {
    throw new Error('manifests directory required');
  }
  return { manifestsDir, basePath: normalizeBasePath(basePath) };
}

function toPascalCase(filename) {
  const name = path.basename(filename, '.json');
  const words = name.match(/[a-z\d]+/gi);
  const identifier = words && words.map(word => word[0].toUpperCase() + word.slice(1).toLowerCase()).join('');
  if (!identifier || !/^[A-Za-z][A-Za-z\d]*$/.test(identifier)) {
    throw new Error(`Cannot generate a TypeScript identifier from ${JSON.stringify(filename)}; use a name beginning with a letter`);
  }
  return identifier;
}

function generateManifestName(filename) {
  return `${toPascalCase(filename)}Assets`;
}

function readManifest(manifestsDir, filename) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(manifestsDir, filename), 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read manifest ${JSON.stringify(filename)}: ${error.message}`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
      !manifest.textures || typeof manifest.textures !== 'object' || Array.isArray(manifest.textures)) {
    throw new Error(`Invalid manifest ${JSON.stringify(filename)}: textures must be an object`);
  }
  for (const [key, value] of Object.entries(manifest.textures)) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`Invalid manifest ${JSON.stringify(filename)}: texture ${JSON.stringify(key)} must have a nonempty string URL`);
    }
  }
  return manifest;
}

function generateConsolidatedTypes(manifestsDir, basePath = DEFAULT_BASE_PATH) {
  const manifestBasePath = normalizeBasePath(basePath);
  if (!fs.existsSync(manifestsDir) || !fs.statSync(manifestsDir).isDirectory()) {
    throw new Error(`Manifests directory does not exist or is not a directory: ${manifestsDir}`);
  }

  const files = fs.readdirSync(manifestsDir).filter(file => file.endsWith('.json')).sort();
  const identifiers = new Map();
  const entries = files.map(filename => {
    const manifest = readManifest(manifestsDir, filename);
    const name = toPascalCase(filename);
    const interfaceName = `${name}Assets`;
    const hookName = `use${name}`;
    for (const identifier of [interfaceName, hookName]) {
      if (identifiers.has(identifier)) {
        throw new Error(`Manifest name collision: ${JSON.stringify(filename)} and ${JSON.stringify(identifiers.get(identifier))} both generate ${identifier}`);
      }
      identifiers.set(identifier, filename);
    }
    return { filename, interfaceName, hookName, keys: Object.keys(manifest.textures).sort() };
  });

  let importName = 'useManifestImpl';
  while (identifiers.has(importName)) importName += '_';
  const sections = [
    '// Auto-generated from JSON manifests. Do not edit manually.',
    ...(entries.length ? [`import { useManifest as ${importName} } from 'react-game';`] : []),
    ...entries.map(({ interfaceName, keys }) => `export interface ${interfaceName} {\n${keys.map(key => `  ${JSON.stringify(key)}: string;`).join('\n')}\n}`),
    ...entries.map(({ filename, interfaceName, hookName }) => `export function ${hookName}(manifestPath: string = ${JSON.stringify(manifestBasePath + encodeURIComponent(filename))}) {\n  return ${importName}<${interfaceName}>(manifestPath);\n}`),
    `export type ManifestTypes = {\n${entries.map(({ filename, interfaceName }) => `  ${JSON.stringify(path.basename(filename, '.json'))}: ${interfaceName};`).join('\n')}\n};`,
  ];
  const outputPath = path.join(manifestsDir, 'manifestTypes.ts');
  const temporaryPath = `${outputPath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, sections.join('\n\n') + '\n', { flag: 'wx' });
    fs.renameSync(temporaryPath, outputPath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
  console.log(`Generated ${outputPath} (${entries.length} manifest${entries.length === 1 ? '' : 's'})`);
  return outputPath;
}

if (require.main === module) {
  try {
    const { manifestsDir, basePath } = parseManifestArgs(process.argv.slice(2));
    generateConsolidatedTypes(manifestsDir, basePath);
  } catch (error) {
    console.error(`Error generating manifest types: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { generateConsolidatedTypes, generateManifestName, normalizeBasePath, parseManifestArgs };
