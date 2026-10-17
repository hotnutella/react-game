const path = require('node:path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const { readProjectConfig, BuildIdentityPlugin, createProjectDiagnosticsHandler } = require('react-game/project');
const config = readProjectConfig(__dirname);
const output = path.resolve(__dirname, config.paths.output);
const outputKey = output.toLowerCase();
if (['webpack.config.cjs', 'index.html', 'tsconfig.json', 'scripts/preview.cjs', 'vendor/react-game-0.1.0.tgz'].map(filename => path.resolve(__dirname, filename).toLowerCase()).some(filename => filename === outputKey || filename.startsWith(outputKey + path.sep))) {
  throw new Error('The build output must not contain project source files.');
}

module.exports = {
  context: __dirname,
  entry: path.resolve(__dirname, config.paths.entry),
  output: {
    path: output,
    filename: 'game.[contenthash].js',
    assetModuleFilename: 'assets/[name].[contenthash][ext]',
    publicPath: '',
    clean: true,
  },
  resolve: { extensions: ['.tsx', '.ts', '.js'] },
  module: {
    rules: [
      { test: /\.tsx?$/, use: { loader: 'ts-loader', options: { compilerOptions: { noEmit: false } } }, exclude: /node_modules/ },
      { test: /\.(svg|png)$/, type: 'asset/resource' },
    ],
  },
  plugins: [new BuildIdentityPlugin(), new HtmlWebpackPlugin({ template: './index.html' })],
  devServer: {
    host: '127.0.0.1',
    port: Number(process.env.PORT || 3001),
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
