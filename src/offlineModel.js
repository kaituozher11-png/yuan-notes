import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { pdfDocumentOptions } from './pdfAssets';
import { generateOrganizedNote, validateGenerationMode, validateAiGuidance, validateAiOutline, sourceExcerpt } from './aiNoteOutline';
import { requestAssistantTurn } from './assistantProtocol';
import { explainStickyBatch } from './stickyExplanations';
import { readVisualContent } from './visualReading';
import { requestNoteJson } from './aiNoteRequest';
import { modelServiceError, withModelRetry } from './modelRetry';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const maxResponse = 2_000_000;
let nextRequest = 0;
const requests = new Map();

export function modelOnline() {
  try { return window.YuanModelBridge ? window.YuanModelBridge.isOnline() : navigator.onLine; }
  catch { return false; }
}

export function normalizeModelEndpoint(input) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
    !url.hostname || url.hostname === 'localhost' || url.hostname.endsWith('.local') ||
    /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) throw new Error('手机模型接口必须使用公网 HTTPS 地址');
  const path = url.pathname.replace(/\/+$/, '');
  if (!path.endsWith('/chat/completions')) url.pathname = `${path}/chat/completions`;
  return url.toString();
}

function encodeRequest(value) {
  return JSON.stringify(value);
}

function nativeRequest(url, payload, key, signal) {
  signal?.throwIfAborted();
  if (!window.YuanModelBridge) return fetch(url, {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: encodeRequest(payload), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000),
  }).then(async (response) => ({ status: response.status, body: await response.text(), retryAfter: response.headers.get('retry-after') }));
  return new Promise((resolve, reject) => {
    const id = String(++nextRequest);
    const cleanup = () => { clearTimeout(timer); requests.delete(id); signal?.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); reject(signal.reason || new DOMException('已停止', 'AbortError')); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('模型请求超时')); }, 125000);
    signal?.addEventListener('abort', abort, { once: true });
    requests.set(id, (result) => { cleanup(); resolve(result); });
    try { window.YuanModelBridge.request(id, url, encodeRequest(payload), key); }
    catch (error) { cleanup(); reject(error); }
  });
}

export async function callOfflineAssistant(input) {
  if (!modelOnline()) throw new Error('智能助手需要联网，请联网后重试');
  if (!input.key || !input.model) throw new Error('请先选择并解锁模型连接');
  return requestAssistantTurn(input, async ({ messages, jsonMode, tools, toolChoice }) => {
    return offlineChat(normalizeModelEndpoint(input.endpoint), {
      model: input.model, messages, temperature: 0.2, max_tokens: 6000,
      ...(tools ? { tools, tool_choice: toolChoice } : jsonMode ? { response_format: { type: 'json_object' } } : {}),
    }, input.key, input.signal);
  });
}

export function explainOfflineStickies(input) {
  const read = input.visual ? readVisualContent : explainStickyBatch;
  return read(input, messages => offlineChat(normalizeModelEndpoint(input.endpoint),
    {model:input.model,messages,temperature:.2},input.key,input.signal));
}

export async function readOfflineText(docId, page, loadPdf) {
  const loading = pdfjs.getDocument({ data: await loadPdf(docId), ...pdfDocumentOptions });
  try {
    const source = await (await loading.promise).getPage(page);
    const content = await source.getTextContent();
    return { text: content.items.map(item => (item.str || '') + (item.hasEOL ? '\n' : ' ')).join('').slice(0, 20000) };
  } finally { await loading.destroy(); }
}

if (typeof window !== 'undefined') {
  window.__yuanModelResponse = (id, status, base64, retryAfter) => {
    const finish = requests.get(String(id));
    if (!finish) return;
    requests.delete(String(id));
    try {
      const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
      finish({ status, body: new TextDecoder().decode(bytes), retryAfter });
    } catch { finish({ status: 0, body: '' }); }
  };
}

async function offlineChat(url, payload, key, signal) {
  return withModelRetry(async () => {
    signal?.throwIfAborted();
    if (!modelOnline()) throw new Error('无法生成智能笔记，请联网');
    let response;
    try { response = await nativeRequest(url, payload, key, signal); }
    catch (error) {
      signal?.throwIfAborted();
      if (!modelOnline()) throw new Error('无法生成智能笔记，请联网');
      throw Object.assign(new Error('连接模型服务商失败或超时，请检查网络和接口地址'), { retryable: true });
    }
    signal?.throwIfAborted();
    if (response.status !== 200) {
      if (!modelOnline()) throw new Error('无法生成智能笔记，请联网');
      throw modelServiceError(response.status, response.body.slice(0, maxResponse), key, response.retryAfter);
    }
    let data;
    try { data = JSON.parse(response.body); }
    catch { throw new Error('模型返回内容不是有效 JSON'); }
    return data.choices?.[0];
  }, { signal });
}

export async function callOfflineModel({ endpoint, key, model, page, text, image, outline, mode = 'template', guidance = '', test = false, signal }) {
  if (!modelOnline()) throw new Error('无法生成智能笔记，请联网');
  if (!key || !model) throw new Error('请填写模型名称和 API 密钥');
  const url = normalizeModelEndpoint(endpoint);
  const content = test ? '请返回最小笔记 JSON。' : [{ type: 'text', text: `第 ${page} 页提取文字：\n${text || '无可提取文字，请依据页面图片，并标注需核对。'}` }, ...(image ? [{ type: 'image_url', image_url: { url: image } }] : [])];
  const request = instruction => requestNoteJson({
    messages: [{ role: 'system', content: instruction }, { role: 'user', content }], signal, test,
    send: messages => offlineChat(url, { model, messages, temperature: test ? 0 : 0.2 }, key, signal),
  });

  if (test) {
    const ai = await request('这是格式测试。只返回合法 JSON 对象：{"summary":"连接正常","concepts":[],"important":[],"cautions":[],"formula":[],"quiz":[]}。不要解释或代码块。');
    if (typeof ai.summary !== 'string') throw new Error('模型已连接，但未按要求返回笔记格式');
    return { ok: true };
  }
  return generateOrganizedNote({ page, outline, guidance, mode, signal, request });
}

export async function generateOfflinePage({ docId, page, endpoint, key, model, vision, outline, mode = 'template', guidance = '', signal, excerpt }, loadPdf) {
  if (!modelOnline()) throw new Error('无法生成智能笔记，请联网');
  validateGenerationMode(mode);
  if (mode === 'template' && outline !== undefined) validateAiOutline(outline);
  validateAiGuidance(guidance);
  const selected = sourceExcerpt(excerpt);
  if (selected) return callOfflineModel({endpoint,key,model,page,...selected,outline,mode,guidance,signal});
  const loading = pdfjs.getDocument({ data: await loadPdf(docId), ...pdfDocumentOptions });
  let text;
  let image;
  try {
    const document = await loading.promise;
    const source = await document.getPage(page);
    const content = await source.getTextContent();
    text = content.items.map((item) => item.str || '').join(' ').trim().slice(0, 20000);
    if (vision) {
      const base = source.getViewport({ scale: 1 });
      const viewport = source.getViewport({ scale: Math.min(2, 1200 / Math.max(base.width, base.height)) });
      const canvas = window.document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await source.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      image = canvas.toDataURL('image/jpeg', 0.75);
    }
  } finally { await loading.destroy(); }
  if (!text && !image) throw new Error('此页没有可提取文字，请使用支持图片的模型');
  signal?.throwIfAborted();
  return callOfflineModel({ endpoint, key, model, page, text, image, outline, mode, guidance, signal });
}
