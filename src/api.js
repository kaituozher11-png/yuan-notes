import { offlineApi } from './offlineStore';

export async function api(path, options = {}) {
  if (window.YuanOfflineApp) return offlineApi(path, options);
  const headers = { ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...options.headers };
  if (options.method && !['GET', 'HEAD'].includes(options.method.toUpperCase())) headers['X-Yingxing-Request'] = '1';
  const response = await fetch(`/api${path}`, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) window.dispatchEvent(new Event('yingxing:unauthorized'));
  if (!response.ok) {
    const error = new Error(data.error || `请求失败 (${response.status})`);
    if ([404, 405].includes(response.status) && options.method === 'PATCH' && path.endsWith('/markup')) {
      const methods = await fetch(`/api${path}`, {method:'OPTIONS', signal:options.signal}).catch(() => null);
      const allow = methods?.headers.get('Allow')?.toUpperCase().split(/\s*,\s*/);
      if (allow?.includes('PUT') && !allow.includes('PATCH')) {
        throw Object.assign(new Error('当前运行的源笔记服务版本较旧，无法保存助手标记。网页版请重启源笔记网页服务并刷新，桌面版请安装新版后重新打开。'), { code:'MARKUP_SERVICE_OUTDATED' });
      }
    }
    if (['ASSISTANT_FORMAT', 'ASSISTANT_TRUNCATED'].includes(data.code)) error.code = data.code;
    throw error;
  }
  return data;
}
export const json = (method, body) => ({ method, body: JSON.stringify(body) });
