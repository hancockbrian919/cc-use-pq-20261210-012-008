import { brotliCompressSync } from 'node:zlib';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rollup } from 'rollup';

async function render(output, format, options = {}) {
  const { input = 'portal/main.js', templatePath = 'portal/index.html',
    htmlName = 'index.html', manifestName = 'manifest.json',
    entryFileNames = 'chunks/visit-[hash].js', copyCss = true } = options;
  const template = await readFile(templatePath, 'utf8');
  await mkdir(output, { recursive: true });
  const graph = await rollup({ input });
  try {
    const { output: files } = await graph.write({ dir: output, format: 'es',
      entryFileNames, chunkFileNames: 'chunks/[name]-[hash].js',
      inlineDynamicImports: format === 'single' });
    const chunks = files.filter(row => row.type === 'chunk').map(row => ({
      file: '/' + row.fileName, entry: row.isEntry,
      modules: Object.entries(row.modules).filter(([, info]) => info.renderedLength)
        .map(([filename]) => relative(process.cwd(), filename)).sort(),
      static: row.imports.map(item => '/' + item),
      lazy: row.dynamicImports.map(item => '/' + item),
      bytes: Buffer.byteLength(row.code), brotli: brotliCompressSync(row.code).length,
    }));
    const entry = chunks.find(row => row.entry).file;
    const result = { format, entry, chunks };
    const writes = [
      writeFile(join(output, htmlName), template.replace('__ENTRY__', entry)),
      writeFile(join(output, manifestName), JSON.stringify(result, null, 2) + '\n'),
    ];
    if (copyCss) writes.push(copyFile('portal/field.css', join(output, 'field.css')));
    await Promise.all(writes);
    return result;
  } finally { await graph.close(); }
}
export async function build(path = 'dist') {
  const split = await render(join(path, 'split'), 'split');
  const single = await render(join(path, 'single'), 'single');
  // 农户公开摘要使用独立的极小入口与页面，避免工作台代码进入 390px 冷开预算。
  const publicSplit = await render(join(path, 'split'), 'split', {
    input: 'portal/public.js', templatePath: 'portal/public.html', htmlName: 'public.html',
    manifestName: 'public-manifest.json', entryFileNames: 'chunks/public-[hash].js',
  });
  const publicSingle = await render(join(path, 'single'), 'single', {
    input: 'portal/public.js', templatePath: 'portal/public.html', htmlName: 'public.html',
    manifestName: 'public-manifest.json', entryFileNames: 'chunks/public-[hash].js',
  });
  return { split, single, public: { split: publicSplit, single: publicSingle } };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(JSON.stringify(await build(), null, 2));
}
