import plugin from '@dtsx/bun'

await Bun.build({
  entrypoints: ['./src/index.ts'],
  outdir: './dist',
  target: 'bun',
  format: 'esm',
  splitting: true,
  sourcemap: 'external',
  minify: true,
  plugins: [plugin()],
})

console.log('Build complete!')
