const fs = require('node:fs');
const path = require('node:path');

module.exports = {
  mode: 'production',
  context: __dirname,
  entry: './src/main.tsx',
  output: { path: path.join(__dirname, 'dist'), filename: 'bundle.js', clean: true },
  optimization: { minimize: false },
  resolve: { extensions: ['.tsx', '.ts', '.js'], modules: [path.join(__dirname, 'node_modules')] },
  module: {
    rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: [{
      loader: require.resolve('ts-loader'),
      options: { configFile: path.join(__dirname, 'tsconfig.json') },
    }] }],
  },
  plugins: [{ apply(compiler) {
    compiler.hooks.thisCompilation.tap('ManifestFixtureAssets', compilation => {
      compilation.hooks.processAssets.tap({
        name: 'ManifestFixtureAssets', stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
      }, () => {
        const copy = (directory, prefix = '') => {
          for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const filename = path.join(directory, entry.name);
            const assetName = prefix + entry.name;
            if (entry.isDirectory()) copy(filename, assetName + '/');
            else if (!entry.name.endsWith('.ts')) {
              compilation.emitAsset(assetName, new compiler.webpack.sources.RawSource(fs.readFileSync(filename)));
            }
          }
        };
        copy(path.join(__dirname, 'public'));
      });
    });
  } }],
  performance: false,
  stats: 'errors-warnings',
};
