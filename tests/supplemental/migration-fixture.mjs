import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';

// Run against an empty local test library. The production server is never used.
const [base, outputDirectory] = process.argv.slice(2);
assert.match(base || '', /^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(outputDirectory);
const request = async (route, options = {}) => {
  const response = await fetch(`${base}/api${route}`, { ...options, signal: AbortSignal.timeout(30000) });
  assert.ok(response.ok, `${route}: HTTP ${response.status}`);
  return response;
};
const get = async (route, options) => (await request(route, options)).json();
const post = (route, body) => get(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const library = await get('/state');
assert.deepEqual(library, { docs: [], notes: [], templates: [], folders: [] });

const folder = await post('/folders', { name: '物理复习' });
const form = new FormData();
form.append('file', new Blob([await readFile('tests/fixtures/energy.pdf')], { type: 'application/pdf' }), '迁移回归课件.pdf');
form.append('folderId', folder.id);
form.append('course', '力学');
const doc = await get('/docs', { method: 'POST', body: form });
const imageForm = new FormData();
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lN8AAAAASUVORK5CYII=';
imageForm.append('image', new Blob([Buffer.from(png, 'base64')], { type: 'image/png' }), 'diagram.png');
const image = await get('/images', { method: 'POST', body: imageForm });
const blocks = [
  { id: 'combined', type: 'mixed', parts: [
    { id: 'text', type: 'text', text: '迁移校验正文' },
    { id: 'formula', type: 'formula', text: 'E=mc^2' },
    { id: 'image', type: 'image', data: image.url, text: '图像校验', width: 45, align: 'left' },
  ] },
  { id: 'map', type: 'mindmap', width: 1200, height: 700,
    nodes: [{ id: 'energy', text: '能量守恒', x: 100, y: 100 }, { id: 'exercise', text: '课后习题', x: 400, y: 100 }],
    edges: [{ id: 'example', from: 'energy', to: 'exercise', text: '应用' }] },
];
const links = [{ id: 'reference', page: 1, quote: 'Energy conservation rule', rect: { x: .08, y: .08, width: .3, height: .06 },
  annotations: [{ id: 'annotation', type: 'image', data: image.url, text: '原文配图' }] }];
await post('/notes', { docId: doc.id, page: 1, title: '迁移回归笔记', blocks, links });
await get(`/docs/${doc.id}/pages/1/markup`, {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    strokes: [{ tool: 'pen', color: '#176d72', size: 3, points: [[.1, .2], [.3, .4]] }],
    stickies: [{ id: 'reminder', text: '课后复核', x: .2, y: .3, collapsed: true }],
  }),
});
const original = new Uint8Array(await (await request('/backup')).arrayBuffer());
const entries = unzipSync(original);
const imageName = image.url.slice('/api/'.length);
const pdfName = `documents/${doc.id}/preview.pdf`;
assert.ok(entries[imageName]?.length && entries[pdfName]?.length);
const duplicates = await get('/state');
duplicates.docs.push({ ...duplicates.docs[0], name: '重复资料编号', pages: 2 });
const without = name => Object.fromEntries(Object.entries(entries).filter(([key]) => key !== name));
await mkdir(outputDirectory, { recursive: true });
await Promise.all(Object.entries({
  'valid.zip': original,
  'missing-image.zip': zipSync(without(imageName)),
  'missing-pdf.zip': zipSync(without(pdfName)),
  'duplicate-doc.zip': zipSync({ ...entries, 'state.json': strToU8(JSON.stringify(duplicates)) }),
}).map(([name, bytes]) => writeFile(path.join(outputDirectory, name), bytes)));
