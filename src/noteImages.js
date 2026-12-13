import { api } from './api';

export async function uploadNoteImage(file) {
  if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) throw new Error('请选择 PNG、JPEG、GIF 或 WebP 图片');
  if (file.size > 5 * 1024 * 1024) throw new Error('图片不能超过 5 MB');
  const form = new FormData();
  form.append('image', file);
  return api('/images', { method: 'POST', body: form });
}

export function pastedImage(clipboard) {
  return pastedImages(clipboard)[0];
}

export function pastedImages(clipboard) {
  const files = Array.from(clipboard?.files || []).filter(file => file.type.startsWith('image/'));
  if (files.length) return files;
  return Array.from(clipboard?.items || [])
    .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
    .map(item => item.getAsFile()).filter(Boolean);
}
