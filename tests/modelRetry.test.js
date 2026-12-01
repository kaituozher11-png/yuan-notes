import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { modelServiceError, retryAfterMilliseconds, withModelRetry } from '../src/modelRetry.js';
import { callModel, callAssistant } from '../server/agent.js';

test('temporary provider responses retry with increasing delays, keeping permanent failures distinct', async () => {
  for (const status of [408, 429, 500, 502, 503, 504, 529, 0]) {
    let calls = 0; const delays = [];
    const value = await withModelRetry(async () => {
      if (++calls < 4) throw modelServiceError(status, {}, 'test-only');
      return 'complete';
    }, { wait: async ms => delays.push(ms) });
    assert.equal(value, 'complete'); assert.equal(calls, 4); assert.deepEqual(delays, [1500, 3000, 6000]);
  }
  for (const status of [400, 401, 402, 403, 404, 413, 422]) {
    let calls = 0;
    await assert.rejects(withModelRetry(async () => { calls++; throw modelServiceError(status, {}, 'test-only'); }, { wait: () => assert.fail('permanent error retried') }));
    assert.equal(calls, 1);
  }
  for (const status of [429, 503]) {
    let calls = 0;
    await assert.rejects(withModelRetry(async () => {
      calls++; throw modelServiceError(status, { error: { code: 'insufficient_quota', message: 'Quota exhausted' } }, 'test-only');
    }, { wait: () => assert.fail('quota error retried') }), /额度不足/);
    assert.equal(calls, 1);
  }
});

test('subscription quota refusals preserve provider details and do not retry or report an invalid key', async () => {
  for (const status of [401, 402, 403, 429, 503]) {
    for (const reason of ['订阅额度不足或未配置订阅: subscription quota insufficient, need=7', 'subscription quota insufficient, need=7']) {
      await assert.rejects(withModelRetry(() => {
        throw modelServiceError(status, {error:{message:reason+' (request id: quota-fixture)'}});
      }, {wait: () => assert.fail('retried a subscription refusal')}), error => {
        assert.match(error.message, /本次请求分配订阅额度/);
        assert.match(error.message, /need=7.*quota-fixture/);
        assert.doesNotMatch(error.message, /密钥无效/);
        return true;
      });
    }
  }
  assert.match(modelServiceError(403, {error:{message:'Invalid API key'}}).message, /密钥无效/);
});

test('assistant surfaces the provider precharge refusal once with both amounts and the request ID', async t => {
  let calls = 0;
  const message = '预扣费额度失败, 用户剩余额度: ¥0.000728, 需要预扣费额度: ¥0.003020 (request id: precharge-fixture)';
  const server = http.createServer((req, res) => {
    calls++;
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message, code: 'insufficient_user_quota' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const input = { endpoint: `http://127.0.0.1:${server.address().port}/v1`, model: 'fixture', key: 'test-only',
    namedTools: true, history: [{role:'user',content:'把第5页翻译并写入笔记'}], context: {} };
  await assert.rejects(callAssistant(input), error => {
    assert.match(error.message, /服务商拒绝了本次请求的额度预扣/);
    assert.ok(error.message.includes(message));
    assert.doesNotMatch(error.message, /密钥无效/);
    return true;
  });
  assert.equal(calls, 1);
  assert.equal(modelServiceError(429, {error:{message}}).retryable, false);
  assert.match(modelServiceError(403, {error:{code:'insufficient_quota'}}).message, /额度不足/);
  assert.match(modelServiceError(401, {error:{message:'Invalid API key'}}).message, /密钥无效/);
});

test('persistent 503 stops after three retries and preserves request ID without leaking credentials', async () => {
  let calls = 0;
  await assert.rejects(withModelRetry(async () => {
    calls++; throw modelServiceError(503, { error: { message: '当前模型服务暂时不可用 request id: safe-123; Bearer test-only sk-secret-token' } }, 'test-only');
  }, { wait: async () => {} }), error => {
    assert.equal(error.status, 503); assert.equal(error.retryCount, 3);
    assert.match(error.message, /已自动重试 3 次/); assert.match(error.message, /safe-123/);
    assert.doesNotMatch(error.message, /test-only|sk-secret-token/); return true;
  });
  assert.equal(calls, 4);
});

test('Retry-After respects seconds and dates; long cooldowns do not retry early', async () => {
  assert.equal(retryAfterMilliseconds('2.5'), 2500);
  assert.equal(retryAfterMilliseconds('0'), 0);
  assert.equal(retryAfterMilliseconds('Sat, 28 Nov 2026 00:00:04 GMT', Date.parse('2026-11-28T00:00:00Z')), 4000);
  assert.equal(retryAfterMilliseconds('Sat, 28 Nov 2026 00:00:00 GMT', Date.parse('2026-11-28T00:00:04Z')), 0);
  for (const value of [undefined, '', 'invalid']) assert.equal(retryAfterMilliseconds(value), undefined);
  let calls = 0; const delays = [];
  assert.equal(await withModelRetry(async () => {
    if (++calls === 1) throw modelServiceError(503, {}, '', '8'); return 'ok';
  }, { wait: async ms => delays.push(ms) }), 'ok');
  assert.deepEqual(delays, [8000]);
  calls = 0;
  await assert.rejects(withModelRetry(async () => { calls++; throw modelServiceError(503, {}, '', '120'); }, { wait: () => assert.fail('long cooldown shortened') }), /服务商要求/);
  assert.equal(calls, 1);
});

test('user abort during retry backoff stops immediately and never sends another request', async () => {
  const controller = new AbortController(); let calls = 0;
  const pending = withModelRetry(async () => { calls++; throw modelServiceError(503, {}, ''); }, { signal: controller.signal, onRetry: () => setTimeout(() => controller.abort(), 5) });
  await assert.rejects(pending, error => error.name === 'AbortError'); assert.equal(calls, 1);
  await assert.rejects(withModelRetry(() => assert.fail('already aborted'), { signal: controller.signal }), error => error.name === 'AbortError');
  const failure = new SyntaxError('Invalid JSON');
  await assert.rejects(withModelRetry(async () => { throw failure; }), error => error === failure);
});

test('real HTTP planning, writing, continuation, assistant and connection tests recover from 503 with identical requests', async t => {
  const requests = new Map(); const attempted = [];
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const payload = JSON.parse(raw), count = (requests.get(raw) || 0) + 1;
    requests.set(raw, count); attempted.push(payload);
    res.setHeader('Content-Type', 'application/json');
    if (count === 1) {
      res.writeHead(503, { 'Retry-After': '0' });
      return res.end(JSON.stringify({ error: { message: '当前模型服务暂时不可用 request id: simulated-503' } }));
    }
    const instruction = payload.messages[0].content;
    let choice;
    if (instruction.includes('格式测试')) choice = { message: { content: '{"summary":"连接正常"}' }, finish_reason: 'stop' };
    else if (instruction.includes('结构规划师')) choice = { message: { content: '{"titles":["核心公式"]}' }, finish_reason: 'stop' };
    else if (payload.messages.at(-1).content === '读取资料') choice = { message: { content: '{"reply":"已完成","tool":null}' }, finish_reason: 'stop' };
    else choice = payload.messages.length === 2
      ? { message: { content: '{"sections":[{"content":"完整公式 $\\\\frac{a}' }, finish_reason: 'length' }
      : { message: { content: '{b}$ 与解释"}]}' }, finish_reason: 'stop' };
    res.end(JSON.stringify({ choices: [choice] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => { server.closeAllConnections(); server.close(); });
  const input = { endpoint: `http://127.0.0.1:${server.address().port}/v1`, key: 'test-only', model: 'gpt-6-sol', page: 4, text: '原文', image: 'data:image/png;base64,YQ==' };
  const ai = await callModel({ ...input, mode: 'adaptive' });
  assert.equal(ai.sections[0].content, '完整公式 $\\frac{a}{b}$ 与解释');
  assert.deepEqual(await callModel({ ...input, test: true }), { ok: true });
  assert.deepEqual(await callAssistant({ ...input, history: [{ role: 'user', content: '读取资料' }], context: {} }), { reply: '已完成', tool: null });
  assert.equal(attempted.length, 10);
  for (let i = 0; i < attempted.length; i += 2) assert.deepEqual(attempted[i], attempted[i + 1], 'retry must not change the source, image, model or prompt');
  assert.ok(attempted.every(p => p.model === 'gpt-6-sol'));
  for (const payload of attempted.slice(0, 8)) assert.equal(Object.hasOwn(payload, 'max_tokens'), false, 'retain no AI-note output cap');
});
