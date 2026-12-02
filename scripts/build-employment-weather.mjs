import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, writeFile } from 'node:fs/promises';
import terser from 'next/dist/compiled/terser/bundle.min.js';
import nextWebpack from 'next/dist/compiled/webpack/webpack.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const assetDirectory = resolve(root, 'public/backgrounds/desktop-weather');
const filename = 'employment-weather.js';
const compiler = nextWebpack.webpack({
  context: root,
  mode: 'production',
  target: ['web', 'es2022'],
  entry: './src/app/employment/weather-client.ts',
  resolve: { extensions: ['.ts', '.js'] },
  module: { rules: [
    { test: /\.[jt]s$/, resolve: { fullySpecified: false } },
    { test: /\.ts$/, loader: resolve(root, 'scripts/weather-typescript-loader.mjs') },
  ] },
  output: { path: assetDirectory, filename },
  optimization: { minimize: false },
  performance: { hints: false },
});

await new Promise((complete, fail) => {
  compiler.run((error, stats) => compiler.close(closeError => {
    if (error || closeError) return fail(error || closeError);
    if (stats.hasErrors()) return fail(new Error(stats.toString({ all: false, errors: true })));
    complete();
  }));
});

const output = resolve(assetDirectory, filename);
const { code } = await terser.minify(await readFile(output, 'utf8'), {
  ecma: 2022,
  format: { comments: /@license|@preserve|Copyright|Permission is hereby granted/i },
});
if (!code) throw new Error('The public weather bundle is empty.');
await writeFile(output, code);
