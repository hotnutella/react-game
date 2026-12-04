const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const roots = ['package.json','package-lock.json','react-game.config.json','tsconfig.json','webpack.config.cjs','index.html','LICENSE.txt','THIRD_PARTY_LICENSES.txt','RUN.txt'];
const directories = ['src','public','scripts','tests','vendor'];
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function sourceFiles(root) {
  const files = [...roots];
  function walk(dir) {
    for (const item of fs.readdirSync(path.join(root,dir),{withFileTypes:true})) {
      const name = `${dir}/${item.name}`;
      if (item.isSymbolicLink()) throw new Error(`Symlink in source handoff: ${name}`);
      if (item.isDirectory()) walk(name); else if (item.isFile()) files.push(name);
    }
  }
  directories.forEach(walk);
  return Object.fromEntries(files.sort().map(file=>[file,sha(fs.readFileSync(path.join(root,file)))]));
}
class SourceManifestPlugin {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('SourceManifestPlugin',compilation=>{
      compilation.hooks.processAssets.tap({name:'SourceManifestPlugin',stage:compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_SUMMARIZE},()=>{
        const info=JSON.parse(compilation.getAsset('build-info.json').source.source().toString());
        const files=sourceFiles(__dirname+'/..');
        const data={schemaVersion:1,buildId:info.buildId,engineSha256:files['vendor/react-game.tgz'],files};
        compilation.emitAsset('game-source.json',new compiler.webpack.sources.RawSource(JSON.stringify(data,null,2)+'\n'));
      });
    });
  }
}
module.exports={SourceManifestPlugin,sourceFiles};
