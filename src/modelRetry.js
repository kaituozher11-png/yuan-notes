const temporaryStatuses = new Set([408, 429, 500, 502, 503, 504, 529]);
const maxRetries = 3;
const maxRetryWait = 60_000;

export function retryAfterMilliseconds(value, now = Date.now()) {
  if (value == null || String(value).trim() === '') return undefined;
  const text = String(value).trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text) * 1000;
  const date = Date.parse(text);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

export function modelServiceError(status, body, key, retryAfter) {
  let data;
  try { data = typeof body === 'string' ? JSON.parse(body) : body; } catch { /* HTML gateway errors use a safe status message. */ }
  const message = typeof data?.error === 'string' ? data.error : data?.error?.message || data?.message || '';
  const code = String(data?.error?.code || data?.error?.type || data?.code || '');
  const reason = `${code} ${message}`;
  const subscriptionQuota = /subscription[ _-]quota[ _-](?:insufficient|exceeded|exhausted)|insufficient[ _-]subscription[ _-]quota|no active subscription|订阅(?:额度|配额)(?:不足|用完|已耗尽)|未配置订阅/i.test(reason);
  const prechargeFailed = /预扣(?:费)?(?:额度|配额|款)?失败|failed to pre[-_ ]?(?:consume|deduct|charge)(?: quota)?|pre[-_ ]?(?:consume|deduct|charge)(?:[ _-]quota)?[ _-]failed/i.test(reason);
  const insufficientFunds = /insufficient[ _-](?:quota|funds|balance|credits?)|quota[ _-](?:exceeded|exhausted|insufficient)|(?:余额|额度|配额)(?:已)?(?:不足|用完|耗尽)|欠费/i.test(reason);
  const permanent = subscriptionQuota || prechargeFailed || insufficientFunds || /billing|credit|balance|余额|额度.*(?:不足|用完)/i.test(reason);
  const temporary = temporaryStatuses.has(status) && !permanent;
  const fallback = subscriptionQuota ? '服务商未能为本次请求分配订阅额度，请核对订阅适用的模型和令牌分组'
    : prechargeFailed ? '服务商拒绝了本次请求的额度预扣，请在服务商用量记录中核对扣费来源和可用额度'
    : insufficientFunds ? '模型账户余额或额度不足'
    : status === 401 || status === 403 ? '密钥无效或无权使用此模型'
    : status === 402 || permanent ? '模型账户余额或额度不足'
    : status === 429 ? '模型服务请求过于频繁，请稍后重试'
    : temporary ? `模型服务暂时繁忙或连接中断（${status}），不表示模型不可用`
    : status === 400 ? '模型服务返回错误 400：请核对接口地址、模型 ID 和请求参数'
    : status ? `模型服务返回错误 ${status}` : '无法连接模型服务商，请检查网络和接口地址';
  let detail = String(message);
  if (key) detail = detail.replaceAll(String(key), '[已隐藏]');
  detail = detail.replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [已隐藏]').replace(/sk-[\w-]+/gi, '[已隐藏]')
    .replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 300);
  return Object.assign(new Error(detail ? `${fallback}：${detail}` : fallback), {
    status, retryable: temporary || status === 0, retryAfterMs: retryAfterMilliseconds(retryAfter),
  });
}

function waitForRetry(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener('abort', abort);
    const abort = () => { clearTimeout(timer); cleanup(); reject(signal.reason); };
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

// Retry only the model transport, never the operation that saves notes or runs tools.
export async function withModelRetry(operation, { signal, wait = waitForRetry, onRetry } = {}) {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      const result = await operation();
      signal?.throwIfAborted();
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      if (!error.retryable) throw error;
      const delay = Math.max(1500 * 2 ** attempt, error.retryAfterMs || 0);
      if (attempt >= maxRetries || delay > maxRetryWait) {
        error.retryCount = attempt;
        if (attempt) error.message = `模型请求已自动重试 ${attempt} 次仍未恢复，请稍后重试；${error.message}`;
        else if (delay > maxRetryWait) error.message = `服务商要求稍后再试，请等待后重试；${error.message}`;
        throw error;
      }
      onRetry?.({ attempt: attempt + 1, delay, status: error.status });
      await wait(delay, signal);
    }
  }
}
