const inPage = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
export const lineMarkupLabels = { underline: '下划线', wavy: '波浪线', strike: '删除线' };
export const isLineMarkup = tool => Object.hasOwn(lineMarkupLabels, tool);
export const markupStrokeTools = ['pen', 'highlighter', 'eraser', ...Object.keys(lineMarkupLabels)];

export function sourceMarkStroke(rect, tool, color, size) {
  const y = Math.min(1, rect.y + rect.height * (tool === 'pen' || tool === 'underline' || tool === 'wavy' ? .95 : .5));
  return { tool, color, size, points: [[rect.x, y], [Math.min(1, rect.x + rect.width), y]], ...(tool === 'pen' ? {} : { rect }) };
}

export function validateMarkup(input) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.strokes) || !Array.isArray(input.stickies)) throw new Error('原文标记格式无效');
  if (input.strokes.length > 1000) throw new Error('本页笔迹数量过多');
  const strokes = input.strokes.map((stroke) => {
    if (!markupStrokeTools.includes(stroke?.tool)
      || !/^#[0-9a-fA-F]{6}$/.test(stroke.color)
      || !Number.isFinite(stroke.size) || stroke.size < 1 || stroke.size > 40
      || !Array.isArray(stroke.points) || !stroke.points.length || stroke.points.length > 2500
      || !stroke.points.every((point) => Array.isArray(point) && point.length === 2 && point.every(inPage))) throw new Error('笔迹数据无效');
    const result = { tool: stroke.tool, color: stroke.color, size: stroke.size, points: stroke.points };
    if (stroke.rect !== undefined) {
      const r = stroke.rect;
      if ((!['highlighter','eraser'].includes(stroke.tool) && !isLineMarkup(stroke.tool)) || !r || ![r.x,r.y,r.width,r.height].every(inPage) ||
          !r.width || !r.height || r.x+r.width > 1.000001 || r.y+r.height > 1.000001) throw new Error('荧光标记区域无效');
      result.rect = { x:r.x, y:r.y, width:r.width, height:r.height };
    }
    return result;
  });
  const ids = new Set();
  const stickies = input.stickies.map((sticky) => {
    if (typeof sticky.id !== 'string' || sticky.id.length < 1 || sticky.id.length > 80 || ids.has(sticky.id)
      || !inPage(sticky.x) || !inPage(sticky.y)
      || typeof sticky.text !== 'string' || sticky.text.length > 2000
      || typeof sticky.collapsed !== 'boolean') throw new Error('便利贴数据无效');
    ids.add(sticky.id);
    return { id: sticky.id, x: sticky.x, y: sticky.y, text: sticky.text, collapsed: sticky.collapsed };
  });
  return { strokes, stickies };
}

const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
export const emptyMarkup = () => ({ strokes: [], stickies: [] });

// Three-way merge an editor's pending changes inside the same storage mutation.
// Append independent strokes and merge sticky fields. Conflicting removals fail visibly.
export function mergeMarkup(current = emptyMarkup(), base, desired) {
  const before = validateMarkup(base), after = validateMarkup(desired);
  if (same(current,before)) return after;
  const conflict = () => { throw new Error('原文标记同时发生了修改，请刷新后重试'); };
  let strokes = current.strokes;
  if (!same(before.strokes,after.strokes)) {
    if (same(current.strokes,before.strokes)) strokes = after.strokes;
    else if (before.strokes.every((s,i)=>same(s,after.strokes[i]))) strokes = [...strokes,...after.strokes.slice(before.strokes.length)];
    else conflict();
  }
  const stickies = new Map(current.stickies.map(s=>[s.id,s]));
  for (const old of before.stickies) {
    const next = after.stickies.find(s=>s.id===old.id), live = stickies.get(old.id);
    if (same(old,next)) continue;
    if (!next) { if (live && !same(live,old)) conflict(); stickies.delete(old.id); continue; }
    if (!live) conflict();
    const merged = { ...live };
    for (const key of Object.keys(next)) if (old[key] !== next[key]) {
      if (live[key] !== old[key] && live[key] !== next[key]) conflict();
      merged[key] = next[key];
    }
    stickies.set(old.id,merged);
  }
  for (const added of after.stickies.filter(s=>!before.stickies.some(o=>o.id===s.id))) {
    if (stickies.has(added.id) && !same(stickies.get(added.id),added)) conflict();
    stickies.set(added.id,added);
  }
  return validateMarkup({ strokes, stickies:[...stickies.values()] });
}

export function appendMarkup(current = emptyMarkup(), input) {
  const add = validateMarkup({ strokes:input.strokes ?? [], stickies:input.stickies ?? [] });
  // A highlight underneath a later erasure can legitimately be painted again.
  const lastErase = current.strokes.findLastIndex(s=>s.tool==='eraser');
  const signature = stroke => JSON.stringify([stroke.tool, stroke.color, stroke.rect]);
  const rects = new Set(current.strokes.slice(lastErase+1).filter(s=>s.rect).map(signature));
  const strokes = add.strokes.filter(s=>{
    if (!s.rect || s.tool==='eraser') return true;
    const key = signature(s);
    if (rects.has(key)) return false;
    rects.add(key);
    return true;
  });
  const existing = new Map(current.stickies.map(item=>[item.id,item]));
  const stickies = add.stickies.filter(s=>!existing.has(s.id) ||
    !/^source-[a-f0-9]{64}$/.test(s.id) && !same(existing.get(s.id),s));
  return { markup:validateMarkup({ strokes:[...current.strokes,...strokes], stickies:[...current.stickies,...stickies] }), added:strokes.length+stickies.length };
}
