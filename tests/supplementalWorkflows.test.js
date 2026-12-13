import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { runAssistantTask } from '../src/assistantRunner.js';

function pdf(pages) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (const text of pages) {
    const id = objects.length + 1;
    const stream = text === null
      ? 'q 80 0 0 80 40 680 cm BI /W 2 /H 2 /CS /RGB /BPC 8 /F /AHx ID FF000000FF000000FFFFFFFF> EI Q\n'
      : `BT /F1 14 Tf 40 740 Td (${text}) Tj ET\n`;
    kids.push(`${id} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${id + 1} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  let text = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(text);
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  const xref = Buffer.byteLength(text);
  return Buffer.from(`${text}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

const json = (method, body) => ({ method, body: JSON.stringify(body) });
const action = (name, args) => ({ reply: '', tool: { name, args } });
const finish = { reply: '任务结束', tool: null };
const formFor = (bytes, name) => {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'application/pdf' }), name);
  return form;
};

async function library(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'yuan-workflows-'));
  let child;
  let base;
  const stop = async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  };
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  const start = async () => {
    await stop();
    child = spawn(process.execPath, ['server/index.js'], {
      env: { ...process.env, PORT: '0', YINGXING_PUBLIC: '0', YINGXING_BIND_HOST: '127.0.0.1', YINGXING_DATA_DIR: dir },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    base = await new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => reject(new Error('Local server did not start')), 15000);
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error(stderr)); });
      child.stdout.on('data', chunk => {
        stdout += chunk;
        const match = stdout.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      });
    });
  };
  await start();
  const request = (route, options = {}) => fetch(`${base}/api${route}`, {
    ...options, headers: typeof options.body === 'string' ? { 'Content-Type': 'application/json' } : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const api = async (route, options) => {
    const response = await request(route, options);
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error || `HTTP ${response.status}`), { status: response.status });
    return data;
  };
  const upload = (pages, name = '课件.pdf') => api('/docs', { method: 'POST', body: formFor(pdf(pages), name) });
  return { api, upload, request, restart: start };
}

async function mockModel(t, getChoice) {
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const choice = getChoice(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [choice] }));
    } catch (error) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { endpoint: `http://127.0.0.1:${server.address().port}/v1`, key: 'fixture-key', model: 'fixture-model' };
}

test('LIB-01 concurrent same-name imports keep separate files and reject incomplete PDF', async t => {
  const { api, request, upload } = await library(t);
  const [first, second] = await Promise.all([upload(['Thermal evidence']), upload(['Optical evidence'])]);
  assert.equal(first.filename, second.filename);
  assert.notEqual(first.id, second.id);
  await assert.rejects(api('/docs', { method: 'POST', body: formFor(Buffer.from('%PDF-1.7\nIncomplete'), '损坏.pdf') }), { status: 400 });
  assert.equal((await api('/docs/' + first.id + '/pages/1/text')).text, 'Thermal evidence');
  assert.equal((await api('/docs/' + second.id + '/pages/1/text')).text, 'Optical evidence');
  const backup = await request('/backup');
  assert.equal(backup.status, 200);
  const entries = unzipSync(new Uint8Array(await backup.arrayBuffer()));
  assert.deepEqual(Object.keys(entries).filter(name => name.endsWith('/preview.pdf')).sort(), [first, second].map(doc => `documents/${doc.id}/preview.pdf`).sort());
  assert.equal((await api('/state')).docs.length, 2);
});

test('LIB-02 concurrent notes and reordering survive an API restart', async t => {
  const { api, upload, restart } = await library(t);
  const doc = await upload(['Shared page']);
  const created = await Promise.all(Array.from({ length: 12 }, (_, i) => api('/notes', json('POST', { docId: doc.id, page: 1, title: `笔记 ${i + 1}` }))));
  assert.equal(new Set(created.map(note => note.id)).size, 12);
  assert.deepEqual(created.map(note => note.order).sort((a, b) => a - b), Array.from({ length: 12 }, (_, i) => i + 1));
  const before = await api('/state');
  await assert.rejects(api('/notes/reorder', json('POST', { ids: created.slice(1).map(note => note.id) })), /列表已更新/);
  assert.deepEqual(await api('/state'), before);
  const ids = created.toReversed().map(note => note.id);
  await api('/notes/reorder', json('POST', { ids }));
  await restart();
  assert.deepEqual((await api('/state')).notes.sort((a, b) => a.order - b.order).map(note => note.id), ids);
});

test('SRC-01 merges independent editor and agent writes and rejects a conflicting edit', async t => {
  const { api, upload } = await library(t);
  const doc = await upload(['Source marking evidence']);
  const route = `/docs/${doc.id}/pages/1/markup`;
  const original = { strokes: [], stickies: [{ id: 'manual', text: '原有说明', x: .1, y: .2, collapsed: false }] };
  const stroke = { tool: 'highlighter', color: '#e4c13d', size: 14, points: [[.2, .2]], rect: { x: .2, y: .2, width: .25, height: .03 } };
  await api(route, json('PUT', original));
  const moved = { ...original.stickies[0], x: .4 };
  const [addition] = await Promise.all([
    api(route, json('PATCH', { strokes: [stroke] })),
    api(route, json('PUT', { ...original, base: original, stickies: [moved] })),
  ]);
  assert.equal(addition.added, 1);
  const expected = { strokes: [stroke], stickies: [moved] };
  assert.deepEqual((await api('/state')).docs[0].markup[1], expected);
  await assert.rejects(api(route, json('PUT', { ...original, base: original, stickies: [{ ...moved, x: .6 }] })), /同时发生了修改/);
  assert.deepEqual((await api('/state')).docs[0].markup[1], expected);
});

test('NOTE-01 concurrent confirmation of one preview saves a single new version', async t => {
  const { api, request, upload } = await library(t);
  const doc = await upload(['Review original content']);
  const old = await api('/notes', json('POST', { docId: doc.id, page: 1, kind: 'ai', ai: { sections: [{ title: '旧标题', content: '旧说明' }] }, blocks: [{ id: 'personal', type: 'text', text: '自己的推导' }] }));
  const model = await mockModel(t, payload => {
    assert.match(JSON.stringify(payload.messages), /Review original content/);
    return { finish_reason: 'stop', message: { content: JSON.stringify({ sections: [{ content: '新生成的内容' }] }) } };
  });
  const { token } = await api('/generate', json('POST', { ...model, docId: doc.id, page: 1, outline: ['复习'], preview: true }));
  assert.deepEqual((await api('/state')).notes, [old]);
  const responses = await Promise.all([1, 2].map(() => request('/generate/commit', json('POST', { token }))));
  await Promise.all(responses.map(response => response.json()));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 410]);
  const notes = (await api('/state')).notes;
  assert.equal(notes.length, 2);
  assert.deepEqual(notes.find(note => note.id === old.id), old);
  assert.equal(notes.find(note => note.id !== old.id).ai.sections[0].content, '新生成的内容');
});

test('AGT-01 follows three expected actions despite early finish, wrong target and repeated write', async t => {
  const { api, upload } = await library(t);
  const doc = await upload(['Reference evidence', 'Wrong page']);
  const quote = 'Reference evidence';
  const noteTitle = '第 1 页复习笔记';
  const rect = { x: .08, y: .05, width: .21, height: .03 };
  const mark = { docId: doc.id, page: 1, target: 'text', quote };
  const create = { docId: doc.id, page: 1, title: noteTitle };
  const plan = action('plan_task', { steps: [
    { goal: '高亮第 1 页证据', tool: 'mark_source', args: mark },
    { goal: '在第 1 页创建复习笔记', tool: 'create_note', args: create },
    { goal: '关联原文', tool: 'link_source', args: { page: 1, quote } },
  ] });
  const steps = [plan, action('locate_source', mark), finish, action('create_note', { ...create, page: 2 }),
    action('mark_source', mark), action('create_note', create), action('create_note', create)];
  let decision = 0;
  const model = await mockModel(t, payload => {
    const index = decision++;
    let turn = steps[index];
    if (index === steps.length) {
      const notes = payload.messages.flatMap(message => {
        if (typeof message.content !== 'string' || !message.content.startsWith('工具执行结果')) return [];
        const result = JSON.parse(message.content.slice(message.content.indexOf('：') + 1)).result;
        return result?.title === noteTitle ? [result.id] : [];
      });
      assert.equal(notes.length, 1);
      turn = action('link_source', { noteId: notes[0], page: 1, quote, rect });
    }
    if (index === steps.length + 1) turn = finish;
    assert.ok(turn);
    return { finish_reason: 'stop', message: { content: JSON.stringify(turn) } };
  });
  const edits = [];
  const tracked = async (route, options) => {
    const result = await api(route, options);
    if (['POST', 'PUT', 'PATCH'].includes(options?.method) && route !== '/assistant/turn') edits.push(route);
    return result;
  };
  const events = [];
  const outcome = await runAssistantTask({
    history: [{ role: 'user', content: '高亮第 1 页 Reference evidence，再创建复习笔记并关联该原文' }],
    context: async () => ({}), env: { api: tracked, usePlanner: true,
      openPdf: async () => ({ locate: async () => ({ readable: true, targets: [{ text: quote, rects: [rect] }] }), close: async () => {} }),
    },
    ask: input => api('/assistant/turn', json('POST', { ...model, ...input, namedTools: true })),
    confirm: async () => true, refresh: async () => {}, emit: item => events.push(item),
  });
  const saved = await api('/state');
  const storedDoc = saved.docs.find(item => item.id === doc.id);
  const note = saved.notes.find(item => item.page === 1 && item.title === noteTitle);
  const strokes = storedDoc.markup?.[1]?.strokes ?? [];
  const expected = [strokes.length === 1 && strokes[0].tool === 'highlighter' &&
    JSON.stringify(strokes[0].rect) === JSON.stringify(rect), Boolean(note),
  note?.links[0]?.quote === quote && note.links[0].page === 1];
  const matched = expected.filter(Boolean).length;
  t.diagnostic(`Action Recall ${matched}/3; Action Precision ${matched}/${edits.length}; decisions ${decision}`);
  assert.deepEqual(expected, [true, true, true]);
  assert.deepEqual(edits, [`/docs/${doc.id}/pages/1/markup`, '/notes', `/notes/${note.id}`]);
  assert.deepEqual(Object.keys(storedDoc.markup), ['1']);
  assert.equal(saved.notes.length, 1);
  assert.equal(note.links.length, 1);
  assert.deepEqual(note.links[0].rect, rect);
  assert.equal(decision, 9);
  assert.equal(outcome.observations.filter(item => !item.ok).length, 2);
  assert.match(outcome.observations.find(item => !item.ok).error, /目标参数与计划不符/);
  assert.match(outcome.observations.filter(item => !item.ok).at(-1).error, /不重复/);
  const completion = events.findIndex(item => item.type === 'assistant' && item.text === finish.reply);
  const lastWrite = events.findLastIndex(item => item.type === 'action' && item.status === 'done');
  assert.ok(completion > lastWrite && lastWrite >= 0);
  assert.equal(outcome.reply, finish.reply);
});

test('AGT-02 waits for a scanned page to be visually read before creating a whole-paper map', async t => {
  const { api, upload } = await library(t);
  const doc = await upload(['Method', null, 'Conclusion']);
  assert.equal((await api(`/docs/${doc.id}/pages/2/text`)).text, '');
  const map = action('create_note', { docId: doc.id, page: 1, title: '全篇导图', parts: [
    { type: 'mindmap', nodes: [{ id: 'root', text: '实验方法与图像证据' }], edges: [] },
  ] });
  const turns = [action('read_pages', { docId: doc.id, pages: [1, 2, 3] }),
    action('read_page', { docId: doc.id, page: 2 }), map,
    action('read_visual', { docId: doc.id, page: 2, question: '读取该页图像' }), map, finish];
  let beforeVisual;
  let visualReads = 0;
  const readVisual = async () => { visualReads++; return { text: '页内图像为四色图块' }; };
  const result = await runAssistantTask({
    history: [{ role: 'user', content: '阅读全文并生成一张全篇导图' }], context: async () => ({}),
    env: { model: { vision: true }, api: (route, options) => route === '/assistant/visual' ? readVisual() : api(route, options),
    openPdf: async () => ({ crop: async () => 'data:image/jpeg;base64,YWJj', close: async () => {} }) },
    ask: async () => {
      if (turns.length === 3) beforeVisual = (await api('/state')).notes.length;
      return turns.shift();
    },
    confirm: async () => true, refresh: async () => {}, emit: () => {},
  });
  const afterVisual = (await api('/state')).notes;
  t.diagnostic(`Notes before visual read ${beforeVisual}; visual reads ${visualReads}; final notes ${afterVisual.length}`);
  assert.equal(beforeVisual, 0, 'blank text does not cover an image-only page');
  assert.equal(visualReads, 1);
  assert.equal(afterVisual.length, 1);
  assert.ok(result.observations.some(item => item.tool === 'create_note' && !item.ok && /第|这些页/.test(item.error)));
});
