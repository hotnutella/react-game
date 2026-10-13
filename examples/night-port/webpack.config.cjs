const path = require('node:path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const { BuildIdentityPlugin } = require('./scripts/build-identity.cjs');

module.exports = {
  context: __dirname,
  entry: './src/main.tsx',
  output: {
    path: path.join(__dirname, 'dist'),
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
    port: 3001,
    hot: false,
    liveReload: true,
    client: { logging: 'warn' },
  },
};
