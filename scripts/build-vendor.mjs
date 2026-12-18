// Menyalin/membundel semua aset pihak ketiga ke repo agar tidak ada CDN saat runtime.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('vendor', { recursive: true });
mkdirSync('fonts', { recursive: true });

await build({
  entryPoints: ['src/firebase-sdk.js'],
  outfile: 'vendor/firebase-sdk.js',
  bundle: true, minify: true, format: 'esm', target: 'es2020', legalComments: 'eof'
});

copyFileSync('node_modules/lucide/dist/umd/lucide.min.js', 'vendor/lucide.min.js');
for (const w of [400, 500, 600, 700, 800]) {
  copyFileSync(`node_modules/@fontsource/inter/files/inter-latin-${w}-normal.woff2`, `fonts/inter-latin-${w}-normal.woff2`);
}
console.log('vendor + fonts OK');
