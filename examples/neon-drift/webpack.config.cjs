const fs = require('node:fs');
const path = require('node:path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const { SourceManifestPlugin } = require('./scripts/source-manifest.cjs');
const { readProjectConfig, BuildIdentityPlugin, createProjectDiagnosticsHandler } = require('react-game/project');
const config = readProjectConfig(__dirname);

const entry = path.resolve(__dirname, config.paths.entry);
const assets = path.resolve(__dirname, config.paths.assets);
const output = path.resolve(__dirname, config.paths.output);
const outputKey = output.toLowerCase();
if (['webpack.config.cjs', 'index.html', 'tsconfig.json', 'scripts/preview.cjs', 'src/Game.tsx', 'vendor/react-game.tgz'].map(filename => path.resolve(__dirname, filename).toLowerCase()).some(filename => filename === outputKey || filename.startsWith(outputKey + path.sep))) {
  throw new Error('The build output must not contain project source files.');
}

class StaticAssetsPlugin {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('StaticAssetsPlugin', compilation => {
      compilation.hooks.processAssets.tap({ name: 'StaticAssetsPlugin', stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL }, () => {
        function copy(directory) {
          compilation.contextDependencies.add(directory);
          for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
            const filename = path.join(directory, item.name);
            if (item.isSymbolicLink()) throw new Error(`Static assets must not be symbolic links: ${filename}`);
            if (item.isDirectory()) copy(filename);
            else if (item.isFile()) {
              compilation.fileDependencies.add(filename);
              const name = path.relative(assets, filename).split(path.sep).join('/');
              compilation.emitAsset(name, new compiler.webpack.sources.RawSource(fs.readFileSync(filename)));
            }
          }
        }
        copy(assets);
      });
    });
  }
}

module.exports = {
  context: __dirname,
  entry,
  output: { path: output, filename: 'game.[contenthash].js', publicPath: '', clean: true },
  resolve: { extensions: ['.tsx', '.ts', '.js'] },
  module: {
    rules: [{ test: /\.tsx?$/, use: { loader: 'ts-loader', options: { compilerOptions: { noEmit: false } } }, exclude: /node_modules/ }],
  },
  plugins: [new BuildIdentityPlugin(), new StaticAssetsPlugin(), new HtmlWebpackPlugin({ template: './index.html' }), new SourceManifestPlugin()],
  devServer: {
    host: '127.0.0.1',
    port: Number(process.env.PORT || 3000),
    static: false,
    hot: false,
    liveReload: true,
    client: { logging: 'warn' },
    setupMiddlewares(middlewares) {
      const diagnostics = createProjectDiagnosticsHandler(__dirname);
      middlewares.unshift({
        name: 'react-game-build-diagnostics',
        middleware(request, response, next) { if (!diagnostics(request, response)) next(); },
      });
      return middlewares;
    },
    onListening(server) {
      const address = server.server.address();
      if (process.connected && process.send) {
        process.send({ type: 'react-game:ready', url: `http://127.0.0.1:${address.port}` }, () => {});
      }
    },
  },
};
