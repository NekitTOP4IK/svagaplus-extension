const path = require('path');
const webpack = require('webpack');
const CopyPlugin = require('copy-webpack-plugin');
const { version } = require('./package.json');
const { channelOf, outDirOf, BUILD_INFO_FILE } = require('./scripts/build-channel.cjs');
const { assertKeyMatchesId, withManifestKey } = require('./scripts/chrome-keys.cjs');

const DEFAULTS = {
  BACKEND_URL_PROD: 'https://svagaplus.com',
  BACKEND_URL_DEV: 'https://svaga-staging.nekittop4ik.qzz.io',
  FRONTEND_URL_PROD: 'https://svagaplus.com',
  FRONTEND_URL_DEV: 'https://svaga-staging.nekittop4ik.qzz.io',
};

function backendUrl(isProd) {
  const key = isProd ? 'BACKEND_URL_PROD' : 'BACKEND_URL_DEV';
  return (process.env[key] || DEFAULTS[key]).replace(/\/+$/, '');
}

function frontendUrl(isProd) {
  const key = isProd ? 'FRONTEND_URL_PROD' : 'FRONTEND_URL_DEV';
  return (process.env[key] || DEFAULTS[key]).replace(/\/+$/, '');
}

// Минификатор выключен, поэтому `if (staging)` вокруг импорта не убрал бы код
// инструментов из бандла. Вместо этого prod получает шов с пустыми заглушками.
function devtoolsSeamStub() {
  return new webpack.NormalModuleReplacementPlugin(/[\\/]devtools[\\/]seam$/, (resource) => {
    resource.request = resource.request.replace(/seam$/, 'seam.prod');
  });
}

module.exports = (env = {}) => {
  const isFirefox = !!env.firefox;
  const isProd = !!env.prod;
  const backend = backendUrl(isProd);
  const frontend = frontendUrl(isProd);
  const backendHost = new URL(backend).host;
  const updateUrl = backend + '/api/extension/firefox-updates.json';
  const wsBackend = backend.replace(/^http/, 'ws').replace(/^https/, 'wss');
  const channel = channelOf(env);
  const outDir = outDirOf(env);

  return {
    mode: isProd ? 'production' : 'development',
    devtool: isProd ? false : 'cheap-source-map',
    entry: {
      'src/app/content': './src/app/content.ts',
      'src/app/background': './src/app/background.ts',
      'src/popup/popup': './src/popup/popup.ts',
      ...(isProd ? {} : { 'src/devtools/log/log': './src/devtools/log/log.ts' }),
    },
    output: {
      path: path.resolve(__dirname, outDir),
      filename: '[name].js',
      clean: true,
    },
    resolve: { extensions: ['.ts', '.tsx', '.js'] },
    module: {
      rules: [{ test: /\.tsx?$/, use: 'ts-loader', exclude: /node_modules/ }],
    },
    optimization: { minimize: false },
    plugins: [
      ...(isProd ? [devtoolsSeamStub()] : []),
      new webpack.DefinePlugin({
        __BACKEND_URL__: JSON.stringify(backend),
        __FRONTEND_URL__: JSON.stringify(frontend),
        __BUILD_CHANNEL__: JSON.stringify(channel),
      }),
      new CopyPlugin({
        patterns: [
          {
            from: isFirefox ? 'manifest.firefox.json' : 'manifest.json',
            to: 'manifest.json',
            transform(content) {
              let manifest = content.toString()
                .replace(/__VERSION__/g, version)
                .replace(/__BACKEND_URL__/g, backend)
                .replace(/__FRONTEND_URL__/g, frontend)
                .replace(/__BACKEND_HOST__/g, backendHost)
                .replace(/__UPDATE_URL__/g, updateUrl);
              // Prod-сборка уходит в Chrome Web Store, где ID задаёт стор, поэтому
              // ключ получают только распакованные dev-сборки.
              if (!isFirefox && !isProd) {
                manifest = withManifestKey(manifest, assertKeyMatchesId('staging').key);
              }
              return manifest;
            },
          },
          {
            from: 'src',
            to: 'src',
            globOptions: { ignore: ['**/*.ts', '**/*.tsx', ...(isProd ? ['**/devtools/**'] : [])] },
            transform(content) {
              return content.toString()
                .replace(/__BACKEND_URL__/g, backend)
                .replace(/__BACKEND_HOST__/g, backendHost)
                .replace(/__UPDATE_URL__/g, updateUrl);
            },
          },
          { from: 'icons', to: 'icons' },
          {
            // Маркер канала. Его читают sign_firefox.* и package-chrome-prod.cjs
            // и отказываются публиковать всё, что собрано не в канале prod.
            from: 'package.json',
            to: BUILD_INFO_FILE,
            transform() {
              return JSON.stringify(
                { channel, backendUrl: backend, version, builtAt: new Date().toISOString() },
                null,
                2
              );
            },
          },
        ],
      }),
    ],
  };
};
