#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { generateConsolidatedTypes, normalizeBasePath, parseManifestArgs } = require('./generate-consolidated-types');

function watchManifestsFolder(manifestsDir, basePath) {
  const manifestBasePath = normalizeBasePath(basePath);
  if (!fs.existsSync(manifestsDir) || !fs.statSync(manifestsDir).isDirectory()) {
    throw new Error(`Manifests directory does not exist or is not a directory: ${manifestsDir}`);
  }

  function regenerateTypes() {
    try {
      generateConsolidatedTypes(manifestsDir, manifestBasePath);
    } catch (error) {
      console.error(`Error generating manifest types: ${error.message}`);
    }
  }

  let pending;
  let watcher;
  let polling;
  let closed = false;
  function scheduleGeneration() {
    if (closed) return;
    clearTimeout(pending);
    pending = setTimeout(regenerateTypes, 100);
  }
  function snapshot() {
    return JSON.stringify(fs.readdirSync(manifestsDir).filter(file => file.endsWith('.json')).sort().map(file => {
      try {
        const stat = fs.statSync(path.join(manifestsDir, file));
        return [file, stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino];
      } catch (error) {
        if (error.code === 'ENOENT') return [file, 'removed'];
        throw error;
      }
    }));
  }
  let previous = snapshot();
  const close = () => {
    closed = true;
    clearTimeout(pending);
    clearInterval(polling);
    if (watcher) watcher.close();
  };
  function startPolling(error) {
    if (polling || closed) return;
    if (watcher) watcher.close();
    console.warn(`Native manifest watching unavailable (${error.code || error.message}); using polling.`);
    polling = setInterval(() => {
      try {
        const current = snapshot();
        if (current !== previous) {
          previous = current;
          scheduleGeneration();
        }
      } catch (error) {
        console.error(`Error watching manifests: ${error.message}`);
        process.exitCode = 1;
        close();
      }
    }, 250);
  }
  try {
    watcher = fs.watch(manifestsDir, (eventType, filename) => {
      if (!filename || filename.endsWith('.json')) scheduleGeneration();
    });
    watcher.on('error', startPolling);
  } catch (error) {
    startPolling(error);
  }
  regenerateTypes();
  console.log(`Watching ${manifestsDir} for manifest changes. Press Ctrl+C to stop.`);
  return { close };
}

if (require.main === module) {
  try {
    const { manifestsDir, basePath } = parseManifestArgs(process.argv.slice(2));
    watchManifestsFolder(manifestsDir, basePath);
  } catch (error) {
    console.error(`Error watching manifests: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { watchManifestsFolder };
