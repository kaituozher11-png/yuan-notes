import { pageText, pageImage } from './documents.js';
import net from 'node:net';
import { modelDispatcher, publicModelDispatcher } from './model-network.js';
import { generateOrganizedNote, validateGenerationMode, validateAiGuidance, validateAiOutline, sourceExcerpt } from '../src/aiNoteOutline.js';
import { requestAssistantTurn } from '../src/assistantProtocol.js';
import { explainStickyBatch } from '../src/stickyExplanations.js';
import { readVisualContent } from '../src/visualReading.js';
import { requestNoteJson } from '../src/aiNoteRequest.js';
import { modelServiceError, withModelRetry } from '../src/modelRetry.js';

export function normalizeEndpoint(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) throw new Error('接口必须使用 HTTPS；本机接口可使用 HTTP');
  if (url.username || url.password) throw new Error('接口地址不能包含账号或密码');
  if (process.env.YINGXING_PUBLIC === '1' && (
    url.protocol !== 'https:' || net.isIP(url.hostname) ||
    url.hostname === 'localhost' || url.hostname.endsWith('.localhost') ||
    url.hostname.endsWith('.local') || url.hostname.endsWith('.internal')
  )) throw new Error('公开网页版只允许使用公网 HTTPS 模型接口');
  const pathname = url.pathname.replace(/\/+$/, '');
  if (pathname.endsWith('/chat/completions')) return url.toString();
  url.pathname = `${pathname}/chat/completions`;
  return url.toString();
}

export async function requestChat({ endpoint, key, model, messages, maxTokens = 2200, signal, temperature = 0.2, jsonMode = false, tools, toolChoice, assistant = false }) {
  const url = normalizeEndpoint(endpoint);
  if (!key || !model) throw new Error('请填写模型名称和 API 密钥');
  return withModelRetry(async () => {
    let response, body;
    try {
      response = await fetch(url, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify({ model, messages, temperature, ...(maxTokens == null ? {} : { max_tokens: maxTokens }), ...(tools ? { tools, tool_choice: toolChoice } : jsonMode ? { response_format: { type: 'json_object' } } : {}) }), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000), dispatcher: process.env.YINGXING_PUBLIC === '1' ? publicModelDispatcher() : modelDispatcher(url) });
      body = await response.text();
    } catch (error) {
      signal?.throwIfAborted();
      if (error.name === 'AbortError') throw error;
      const message = error.name === 'TimeoutError' ? '连接模型服务商超时，请稍后重试' : '无法连接模型服务商，请检查网络、代理和接口地址';
      throw Object.assign(new Error(message), { retryable: true });
    }
    if (!response.ok) throw modelServiceError(response.status, body, key, response.headers.get('retry-after'));
    let data;
    try { data = JSON.parse(body); } catch { throw new Error('模型返回内容不是有效 JSON'); }
    return data.choices?.[0];
  }, { signal });
}

export async function callAssistant(input) {
  return requestAssistantTurn(input, options => requestChat({ ...input, ...options, assistant: true, maxTokens: 6000 }));
}

export function explainStickies(input) {
  const read = input.visual ? readVisualContent : explainStickyBatch;
  return read(input, messages => requestChat({endpoint:input.endpoint,key:input.key,
    model:input.model,messages,maxTokens:null,signal:input.signal}));
}

export async function callModel({ endpoint, key, model, page, text, image, outline, mode = 'template', guidance = '', signal, test = false }) {
  const content = test ? '请返回最小笔记 JSON。' : [{ type: 'text', text: `第 ${page} 页提取文字：\n${text || '无可提取文字，请依据页面图片，并标注需核对。'}` }, ...(image ? [{ type: 'image_url', image_url: { url: image } }] : [])];
  const request = instruction => requestNoteJson({
    messages: [{ role: 'system', content: instruction }, { role: 'user', content }], signal, test,
    send: messages => requestChat({ endpoint, key, model, messages, temperature: test ? 0 : 0.2, maxTokens: null, signal }),
  });
  if (test) {
    const ai = await request('这是格式测试。只返回合法 JSON 对象：{"summary":"连接正常","concepts":[],"important":[],"cautions":[],"formula":[],"quiz":[]}。不要解释或代码块。');
    if (typeof ai.summary !== 'string') throw new Error('模型已连接，但未按要求返回笔记格式');
    return { ok: true };
  }
  return generateOrganizedNote({ page, outline, guidance, mode, signal, request });
}

export async function generatePage({ docId, page, endpoint, key, model, vision, outline, mode = 'template', guidance = '', signal, excerpt }) {
  validateGenerationMode(mode);
  if (mode === 'template' && outline !== undefined) validateAiOutline(outline);
  validateAiGuidance(guidance);
  const selected = sourceExcerpt(excerpt);
  const text = selected ? selected.text : await pageText(docId, page);
  const image = selected ? selected.image : vision ? await pageImage(docId, page) : null;
  if (!text && !image) throw new Error('此页没有可提取文字，请使用支持图片的模型');
  return callModel({ endpoint, key, model, page, text, image, outline, mode, guidance, signal });
}
