import { validRouting } from './mapConnectors.js';
import { assistantTools } from './assistantProtocol.js';
import { aiNotePresets, validateGenerationMode, validateAiGuidance, validateAiOutline } from './aiNoteOutline.js';
import { blockToRich, formatRichQuote, freeNoteBlocks, partsToRich } from './richDocument.js';
import { folderName, folderTarget } from './libraryFolders.js';
import { SHAPES, autoLayout, MAP_FONT_SIZE, MAX_MAP_SIZE, normalizeMap, nodeSize, newMapTextBox, newNode, prepareGeneratedMindMap, styleMindMap, validateMapTextBoxes } from './mindMapModel.js';
import { lineMarkupLabels, markupStrokeTools, validateMarkup } from '../server/markup.js';
import { sourcePages, sourceTargetTask, editMarkupTask } from './assistantSource.js';
import { annotateSourceTask } from './sourceStickies.js';
import { generationWithPreferences } from './assistantLearning.js';
import { assistantFormula } from './noteFormula.js';

const uid = () => crypto.randomUUID();
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const check = (condition, message = '操作参数无效') => { if (!condition) throw new Error(message); };
const str = (value, max, label = '文字', allowEmpty = false) => {
  check(typeof value === 'string' && value.length <= max && (allowEmpty || value.trim()), `${label}须为${allowEmpty ? '0' : '1'}到${max}个字符`);
  return value;
};
const fields = (value, allowed) => { check(object(value)); check(Object.keys(value).every(key => allowed.includes(key)), '包含不支持的修改字段'); return value; };
const color = value => { check(/^#[a-f\d]{6}$/i.test(value), '颜色须为十六进制色值'); return value; };
const number = (value, min, max) => { check(Number.isFinite(value) && value >= min && value <= max, '坐标或尺寸超出范围'); return value; };
const pageOf = (doc, page) => { check(Number.isInteger(page) && page >= 1 && page <= doc.pages, `页码须为1到${doc.pages}的整数`); return page; };
const styleOf = style => {
  fields(style, ['accent', 'paper']);
  if (style.accent !== undefined) color(style.accent);
  if (style.paper !== undefined) check(['plain', 'grid', 'lined'].includes(style.paper), '纸张样式无效');
  return style;
};

function imageSource(value, env) {
  str(value, 7_000_000, '图片地址');
  const source = env.images?.get(value) || value;
  check(/^\/api\/images\/[a-z\d.-]+$/i.test(source) || /^data:image\/(png|jpeg|gif|webp);base64,[a-z\d+/=]+$/i.test(source), '请先上传图片，或使用现有笔记的图片引用');
  return source;
}

function drawingOf(value) {
  check(Array.isArray(value) && value.length <= 1000, '手写笔迹数量过多');
  return value.map(stroke => {
    check(['pen', 'highlighter', 'eraser'].includes(stroke.tool)); color(stroke.color); number(stroke.size, 1, 40);
    check(Array.isArray(stroke.points) && stroke.points.length > 0 && stroke.points.length <= 2500);
    stroke.points.forEach(point => { check(Array.isArray(point) && point.length === 2); number(point[0], 0, 900); number(point[1], 0, 3300); });
    return { tool: stroke.tool, color: stroke.color, size: stroke.size, points: stroke.points };
  });
}

function mapOf(part, limit = 100, generated = false) {
  check(Array.isArray(part.nodes) && part.nodes.length > 0 && part.nodes.length <= limit, `思维导图须为1到${limit}个节点`);
  const ids = new Set();
  const nodes = part.nodes.map(node => {
    str(node.id, 80, '节点编号'); check(!ids.has(node.id), '节点编号重复'); ids.add(node.id);
    str(node.text, 1000, '节点文字', true); check(SHAPES.includes(node.shape || 'rectangle'));
    const x = generated ? 0 : number(node.x, 0, MAX_MAP_SIZE), y = generated ? 0 : number(node.y, 0, MAX_MAP_SIZE);
    const appearance = {};
    for (const name of ['color', 'fill', 'textColor']) if (node[name] !== undefined) appearance[name] = color(node[name]);
    for (const [name, min, max] of [['width', 86, 640], ['height', 54, 1200], ['fontSize', 12, 28]]) if (node[name] !== undefined) appearance[name] = number(node[name], min, max);
    for (const name of ['bold', 'collapsed']) if (node[name] !== undefined) { check(typeof node[name] === 'boolean'); appearance[name] = node[name]; }
    const size = nodeSize(node);
    check(x + size.width <= MAX_MAP_SIZE - 12 && y + size.height <= MAX_MAP_SIZE - 12, '节点超出画布边界');
    return { ...node, id: node.id, text: node.text, x, y, shape: node.shape || 'rectangle', ...appearance };
  });
  check(part.edges === undefined || Array.isArray(part.edges));
  const edgeIds = new Set();
  const edges = (part.edges || []).map(edge => {
    check(ids.has(edge.from) && ids.has(edge.to) && edge.from !== edge.to, '连线节点不存在或连向自身');
    const id = edge.id || uid(); str(id, 80, '连线编号'); check(!edgeIds.has(id), '连线编号重复'); edgeIds.add(id);
    check(['curve', 'straight', 'elbow'].includes(edge.style || 'curve'));
    for (const name of ['arrow', 'dashed']) if (edge[name] !== undefined) check(typeof edge[name] === 'boolean');
    check(validRouting(edge), '连接线的端点或转弯位置无效');
    const routing = {};
    for (const field of ['fromSide', 'toSide', 'bend']) if (edge[field] !== undefined) routing[field] = edge[field];
    if (edge.fontSize !== undefined) routing.fontSize = number(edge.fontSize, ...MAP_FONT_SIZE);
    return { ...routing, id, from: edge.from, to: edge.to, text: str(edge.text || '', 300, '连线文字', true), style: edge.style || 'curve', color: color(edge.color || '#618e90'), width: number(edge.width || 2, 1, 8), ...(edge.arrow !== undefined ? { arrow: edge.arrow } : {}), ...(edge.dashed !== undefined ? { dashed: edge.dashed } : {}) };
  });
  if (part.width !== undefined) number(part.width, 1200, MAX_MAP_SIZE);
  if (part.height !== undefined) number(part.height, 700, MAX_MAP_SIZE);
  if (part.textBoxes !== undefined) validateMapTextBoxes(part.textBoxes, ids, false);
  return normalizeMap({ nodes, edges, textBoxes: part.textBoxes, width: part.width, height: part.height });
}

function partOf(part, env, generated = false) {
  check(object(part));
  const id = part.id || uid();
  if (part.type === 'text') return { id, type: part.type, text: str(part.text, 20000, '内容', true) };
  if (part.type === 'formula') return { id, type: part.type, text: assistantFormula(str(part.text, 20000, '公式')) };
  if (part.type === 'image') return { id, type: 'image', data: imageSource(part.data, env), text: str(part.text || '', 500, '图片说明', true), width: number(part.width ?? 100, 20, 100), align: ['left', 'center', 'right'].includes(part.align) ? part.align : 'left' };
  if (part.type === 'drawing') return { id, type: 'drawing', strokes: drawingOf(part.strokes || []), height: number(part.height || 420, 420, 3300) };
  if (part.type === 'mindmap') return { id, type: 'mindmap', ...mapOf(part, 100, generated) };
  throw new Error('不支持的笔记内容类型');
}

function richOf(doc, env) {
  check(doc?.type === 'doc' && Array.isArray(doc.content), '富文本格式无效');
  let count = 0;
  function nodeOf(node, depth = 0) {
    check(object(node) && ++count <= 3000 && depth <= 16, '笔记内容过多');
    const type = node.type;
    if (type === 'text') {
      const result = { type, text: str(node.text, 20000, '正文') };
      if (node.marks) result.marks = node.marks.map(mark => { check(['bold', 'italic', 'code', ...Object.keys(lineMarkupLabels)].includes(mark.type), '不支持的文字样式'); return { type: mark.type }; });
      return result;
    }
    if (type === 'formulaInline') return { type, attrs: { id: node.attrs?.id || uid(), latex: assistantFormula(str(node.attrs?.latex, 12000, '公式')) } };
    if (type === 'noteImage') { const part = partOf({ type: 'image', data: node.attrs?.src, text: node.attrs?.alt, width: node.attrs?.width, align: node.attrs?.align }, env); return { type, attrs: { src: part.data, alt: part.text, width: part.width, align: part.align } }; }
    if (type === 'noteDrawing') return { type, attrs: { strokes: drawingOf(node.attrs?.strokes || []), height: number(node.attrs?.height || 420, 420, 3300) } };
    check(['doc', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'hardBreak', 'horizontalRule', 'codeBlock'].includes(type), '不支持的富文本节点');
    return { type, ...(type === 'heading' ? { attrs: { level: number(node.attrs?.level || 2, 1, 6) } } : {}), ...(node.content ? { content: node.content.map(child => nodeOf(child, depth + 1)) } : {}) };
  }
  return nodeOf(doc);
}

function blockOf(block, env, id) {
  if (block.type === 'mixed') return { id, type: 'mixed', rich: richOf(block.rich || partsToRich((block.parts || []).map(part => partOf(part, env))), env) };
  return { ...partOf(block, env), id };
}

function appendParts(blocks, parts, env) {
  check(Array.isArray(parts) && parts.length > 0 && parts.length <= 100, '请提供1到100项内容');
  return freeNoteBlocks([...blocks, ...parts.map(part => { const block = partOf(part, env, true); return block.type === 'mindmap' ? { ...block, ...prepareGeneratedMindMap(block) } : block; })]);
}

const docInfo = doc => ({ id: doc.id, name: doc.name, course: doc.course, pages: doc.pages, folderId: doc.folderId || null, deleted: !!doc.deleted });
const noteInfo = note => ({ id: note.id, docId: note.docId, page: note.page, title: note.title, kind: note.kind, deleted: !!note.deleted, ...(note.generationVersion ? { generationVersion: note.generationVersion } : {}) });

export function assistantContext(state, current, attachments = []) {
  const doc = state.docs.find(item => item.id === current.docId && !item.deleted);
  const notes = doc ? state.notes.filter(item => item.docId === doc.id && !item.deleted) : [];
  const note = notes.find(item => item.id === current.noteId);
  return { current: doc ? { document: docInfo(doc), scope:current.scope || 'document', readingPage:current.page,
    noteId: note?.id || null, note: note ? noteInfo(note) : null,
    pageNotes: notes.filter(item => item.page === current.page).slice(0, 8).map(noteInfo),
    selection: String(current.selection || '').slice(0, 3000), rect: current.rect || null } : null,
    documents: state.docs.filter(item => !item.deleted).slice(0, 30).map(docInfo), folders: (state.folders || []).slice(0, 80),
    templates: state.templates.slice(0, 30), attachments, documentCount: state.docs.filter(item => !item.deleted).length };
}

// The executor only accepts named capabilities, then rechecks real objects before any write.
export async function prepareAssistantTool(tool, env) {
  check(Object.hasOwn(assistantTools, tool?.name), '不支持的助手操作');
  const args = tool.args; check(object(args));
  const state = await env.api('/state');
  const docBy = (id, deleted = false) => { const doc = state.docs.find(item => item.id === id && (deleted || !item.deleted)); check(doc, '资料不存在，或已移入回收站'); return doc; };
  const noteBy = (id, deleted = false) => { const note = state.notes.find(item => item.id === id && (deleted || !item.deleted)); check(note, '笔记不存在，或已移入回收站'); docBy(note.docId); return note; };
  const folderBy = id => { const folder = (state.folders || []).find(item => item.id === id); check(folder, '文件夹不存在'); return folder; };
  const request = (path, method, body) => { env.signal?.throwIfAborted(); return env.api(path, { method, body: JSON.stringify(body) }); };
  const task = (label, run, confirm = false) => ({ label, run, confirm });
  const saveNote = (note, changes) => async () => {
    env.signal?.throwIfAborted();
    const latest = (await env.api('/state')).notes.find(item => item.id === note.id);
    check(JSON.stringify(latest) === JSON.stringify(note), '笔记已发生变化，请重新读取后再修改');
    const saved = await request(`/notes/${note.id}`, 'PUT', changes);
    env.recordNoteHistory?.(note, saved);
    return noteInfo(saved);
  };
  const latestDocPage = async (doc, page) => {
    const fresh = (await env.api('/state')).docs.find(item => item.id === doc.id && !item.deleted);
    check(fresh, '资料已移入回收站'); pageOf(fresh, page);
  };
  async function generationExcerpt(doc,pages) {
    const current = env.current;
    if ((args.scope ?? (current?.docId===doc.id ? current.scope : 'document'))!=='selection') return undefined;
    check(current?.docId===doc.id && pages.length===1 && pages[0]===current.page,'选区不在目标资料页');
    if (current.selection) return {text:current.selection};
    check(current.rect,'请先选择文字或框选原文');
    check(env.model?.vision,'框选区域需要支持图片的模型，也可直接选择原文文字');
    const reader = await env.openPdf(doc.id,env.signal);
    try { return {image:await reader.crop(current.page,current.rect)}; }
    finally { await reader.close(); }
  }
  switch (tool.name) {
    case 'plan_task': {
      check(Array.isArray(args.steps) && args.steps.length && args.steps.length<=64,'请列出有效的任务步骤');
      const steps=args.steps.map((item,index)=>{
        check(Object.hasOwn(assistantTools,item?.tool) && !['plan_task','ask_user'].includes(item.tool),
          '计划包含未知操作：第 '+(index+1)+' 步「'+String(item?.tool ?? '未填写工具名').slice(0,100)+'」。请使用工具清单中的名称；最终汇报在步骤执行完后直接回复。');
        check(item.args===undefined || object(item.args) && JSON.stringify(item.args).length<=1600,'步骤目标参数无效');
        const readPages=item.readPages;
        check(readPages===undefined || readPages==='document' || Array.isArray(readPages) && readPages.length>0 && readPages.every(p=>Number.isSafeInteger(p) && p>=1),'取材页码无效');
        return {goal:str(item.goal,240,'步骤目标'),tool:item.tool,...(item.args?{args:item.args}:{}),...(readPages?{readPages}:{})};
      });
      return task('任务计划 · '+steps.map(s=>s.goal).join(' → '),async()=>({steps}));
    }
    case 'ask_user': {
      const question=str(args.question,1000,'问题');
      return task('需要补充信息',async()=>({question}));
    }
    case 'inspect_controls': {
      const query = str(args.query ?? '',160,'控件名称',true), offset = args.offset ?? 0;
      check(Number.isSafeInteger(offset) && offset>=0,'起点无效');
      return task('查看当前编辑器的可用操作',async()=>env.controls.inspect({query,offset}));
    }
    case 'read_visual': {
      const question=str(args.question,1600,'图像阅读问题');
      check(env.model?.vision,'请使用支持图片的模型连接');
      const doc=args.source===undefined ? docBy(args.docId ?? env.current?.docId) : null;
      const page=doc ? pageOf(doc,args.page) : null;
      const rect=args.rect ?? {x:0,y:0,width:1,height:1};
      const source=doc?null:imageSource(args.source,env);
      if (!doc) check(args.docId===undefined && args.page===undefined && args.rect===undefined,'请选择图片引用或原文页');
      check([rect.x,rect.y,rect.width,rect.height].every(Number.isFinite) && rect.x>=0 && rect.y>=0 && rect.width>0 && rect.height>0 && rect.x+rect.width<=1.000001 && rect.y+rect.height<=1.000001,'图片范围无效');
      return task(doc?'阅读《'+doc.name+'》第'+page+'页图像':'阅读笔记图片',async()=>{
        let image;
        if (doc) {
          const reader=await env.openPdf(doc.id,env.signal);
          try { image=await reader.crop(page,rect); } finally { await reader.close(); }
        } else image=source.startsWith('data:')?source:await env.imageData(source);
        const result=await env.api('/assistant/visual',{method:'POST',signal:env.signal,body:JSON.stringify({...env.model,image,question})});
        return {...result,...(doc?{document:docInfo(doc),page,rect}:{})};
      });
    }
    case 'use_control': {
      const name = env.controls.label(args.id);
      if (args.value!==undefined) str(args.value,4000,'输入值',true);
      return task('操作编辑器中的“'+name+'”',()=>env.controls.activate(args));
    }
    case 'browse_library': {
      fields(args,['folderId','filter','query']);
      if ('folderId' in args) folderTarget(state,args.folderId);
      if ('filter' in args) check(['all','ungenerated','mine'].includes(args.filter),'筛选条件无效');
      if ('query' in args) str(args.query,300,'搜索词',true);
      return task('浏览和筛选资料库',()=>env.feature({...args,feature:'browse_library'}));
    }
    case 'model_connection': {
      fields(args,['action','id','model']);
      const actions={list:'查看模型连接',select:'切换模型连接',test:'测试模型连接',delete:'删除模型连接',edit_id:'修改模型ID',add:'添加模型连接',unlock:'解锁模型连接'};
      check(Object.hasOwn(actions,args.action),'模型操作无效');
      const connection = ['list','add'].includes(args.action) ? null : env.connections().find(m=>m.id===args.id);
      if (!['list','add'].includes(args.action)) check(connection,'模型连接不存在，请先查看已保存的连接');
      if (args.action==='edit_id') str(args.model,200,'模型ID');
      return task(actions[args.action]+(connection?' · '+connection.name:''),async()=>args.action==='list'?env.connections():env.feature({...args,feature:'model_connection'}));
    }
    case 'annotate_source': {
      const doc=docBy(args.docId ?? env.current?.docId);
      const range=args.target==='selection' && args.pages===undefined && args.page===undefined ? {...args,scope:'selection'} : args;
      return annotateSourceTask(doc,args,sourcePages(doc,range,env.current),env);
    }
    case 'locate_source': case 'mark_source':
      return sourceTargetTask(tool.name,args,docBy(args.docId ?? env.current?.docId),env);
    case 'edit_markup':
      return editMarkupTask(args,docBy(args.docId ?? env.current?.docId),env);
    case 'search': {
      const query = str(args.query ?? '', 300, '关键词', true).toLocaleLowerCase();
      check(args.deleted === undefined || typeof args.deleted === 'boolean');
      const deleted = !!args.deleted;
      const docs = state.docs.filter(item => !!item.deleted === deleted && `${item.name} ${item.filename} ${item.course}`.toLocaleLowerCase().includes(query));
      const notes = state.notes.filter(item => !!item.deleted === deleted && state.docs.some(doc => doc.id === item.docId && !doc.deleted) && JSON.stringify([item.title, item.ai, item.blocks]).toLocaleLowerCase().includes(query));
      const offset=args.offset ?? 0;
      check(Number.isSafeInteger(offset) && offset>=0,'搜索起点无效');
      const folders=(state.folders || []).filter(item => item.name.toLocaleLowerCase().includes(query));
      return task(`查找${query || '资料库'}`, async () => ({ documents: docs.slice(offset,offset+60).map(docInfo), notes: notes.slice(offset,offset+60).map(noteInfo), folders:folders.slice(offset,offset+60), templates: state.templates.slice(offset,offset+60), documentMatches: docs.length, noteMatches: notes.length, truncated: Math.max(docs.length,notes.length,folders.length,state.templates.length)>offset+60 }));
    }
    case 'read_page': {
      const doc = docBy(args.docId); const page = pageOf(doc, args.page);
      return task(`读取《${doc.name}》第${page}页`, async () => {
        const result = await env.api(`/docs/${doc.id}/pages/${page}/text`, { signal: env.signal });
        return { document: docInfo(doc), page, ...result, ...(!result.text?.trim() ? { notice: '此页没有可提取文字，可尝试读取整页图像。' } : {}) };
      });
    }
    case 'read_pages': {
      const doc = docBy(args.docId);
      check(Array.isArray(args.pages) && args.pages.length > 0 && args.pages.length <= 5 && new Set(args.pages).size === args.pages.length, '每次读取1到5个不同页码');
      args.pages.forEach(page => pageOf(doc, page));
      return task(`读取《${doc.name}》第${args.pages.join('、')}页`, async () => {
        const pages = []; const maximum = Math.floor(20000 / args.pages.length);
        for (const page of args.pages) {
          env.signal?.throwIfAborted();
          try {
            const result = await env.api(`/docs/${doc.id}/pages/${page}/text`, { signal: env.signal });
            const text = String(result.text || '');
            pages.push({ page, text: text.slice(0, maximum), truncated: text.length > maximum, ...(text ? {} : { notice: '此页没有可提取文字，不代表没有图像内容' }) });
          } catch (error) { if (env.signal?.aborted) throw error; pages.push({ page, error: error.message }); }
        }
        return { document: docInfo(doc), pages, pagesRead: pages.filter(page => !page.error).map(page => page.page), complete: pages.every(page => !page.error && !page.truncated && page.text?.trim()) };
      });
    }
    case 'read_note': {
      const note = noteBy(args.noteId, true);
      return task(`读取笔记“${note.title}”`, async () => env.publicData ? env.publicData(note) : note);
    }
    case 'open_document': {
      const doc = docBy(args.docId); const page = pageOf(doc, args.page);
      check(['doc', 'split', 'note'].includes(args.layout || 'split'));
      if (args.noteId) { const note = noteBy(args.noteId); check(note.docId === doc.id && note.page === page, '笔记与原文页不对应'); }
      if (args.zoom !== undefined) number(args.zoom, 0.5, 3);
      return task(`打开《${doc.name}》第${page}页`, async () => { env.navigate({ ...args, doc, page }); return { opened: true, ...docInfo(doc), page }; });
    }
    case 'create_folder': {
      const name = folderName(args.name);
      check(!state.folders.some(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase()), '文件夹名称已存在');
      return task(`新建文件夹“${name}”`, () => request('/folders', 'POST', { name }));
    }
    case 'update_folder': {
      const folder = folderBy(args.folderId); const name = folderName(args.name);
      return task(`将文件夹“${folder.name}”改为“${name}”`, () => request(`/folders/${folder.id}`, 'PATCH', { name }));
    }
    case 'delete_folder': {
      const folder = folderBy(args.folderId);
      check(!state.docs.some(item => !item.deleted && item.folderId === folder.id), '文件夹中仍有资料，请先移出');
      return task(`删除空文件夹“${folder.name}”`, () => request(`/folders/${folder.id}`, 'DELETE'), true);
    }
    case 'update_document': {
      const doc = docBy(args.docId, true); const changes = fields(args.changes, ['name', 'course', 'folderId', 'deleted']); check(Object.keys(changes).length > 0);
      if (changes.name !== undefined) str(changes.name, 150, '资料名称');
      if (changes.course !== undefined) str(changes.course, 100, '课程', true);
      if ('folderId' in changes) folderTarget(state, changes.folderId);
      if ('deleted' in changes) check(typeof changes.deleted === 'boolean');
      const details = [changes.name !== undefined ? `改名为“${changes.name}”` : '', changes.course !== undefined ? `课程设为“${changes.course}”` : '', 'folderId' in changes ? changes.folderId ? `移入“${folderBy(changes.folderId).name}”文件夹` : '移到根目录' : ''].filter(Boolean).join('；');
      const label = changes.deleted === true ? `将《${doc.name}》移入回收站` : changes.deleted === false ? `恢复《${doc.name}》` : `《${doc.name}》：${details}`;
      return task(label, async () => docInfo(await request(`/docs/${doc.id}`, 'PATCH', changes)), changes.deleted === true);
    }
    case 'create_note': {
      const doc = docBy(args.docId); const page = pageOf(doc, args.page); const title = str(args.title, 100, '笔记标题');
      const template = args.templateId ? state.templates.find(t=>t.id===args.templateId) : null;
      if (args.templateId) check(template,'笔记模板不存在');
      const initial = template ? [{id:uid(),type:'mixed',rich:{type:'doc',content:template.sections.flatMap(text=>[{type:'heading',attrs:{level:2},content:[{type:'text',text}]},{type:'paragraph'}])}}] : [];
      const blocks = args.parts ? appendParts(initial, args.parts, env) : initial;
      return task(`在《${doc.name}》第${page}页新建笔记“${title}”`, async () => {
        const made = await request('/notes', 'POST', { docId: doc.id, page, title, blocks,...(template ? {style:template.style} : {}) });
        return noteInfo(made);
      });
    }
    case 'append_content': {
      const note = noteBy(args.noteId); const blocks = appendParts(note.blocks || [], args.parts, env);
      return task(`向“${note.title}”追加${args.parts.length}项内容`, saveNote(note, { blocks }));
    }
    case 'update_note': {
      const note = noteBy(args.noteId, true); const changes = fields(args.changes, ['title', 'ai', 'style', 'deleted']); check(Object.keys(changes).length > 0);
      if (changes.title !== undefined) str(changes.title, 100, '笔记标题');
      if (changes.ai !== undefined) {
        check(note.kind === 'ai' && Array.isArray(changes.ai?.sections), '请选择智能笔记');
        validateAiOutline(changes.ai.sections.map(item => item.title));
        changes.ai.sections.forEach(item => str(item.content, 20000, '笔记正文', true));
      }
      if (changes.style) styleOf(changes.style);
      if ('deleted' in changes) check(typeof changes.deleted === 'boolean');
      return task(`${changes.deleted === true ? '移入回收站' : changes.deleted === false ? '恢复' : '修改'}笔记“${note.title}”`, saveNote(note, changes), changes.deleted === true || 'ai' in changes);
    }
    case 'update_block': {
      const note = noteBy(args.noteId); check(note.blocks?.some(item => item.id === args.blockId), '区块不存在，请先读取笔记');
      const block = args.block === null ? null : blockOf(args.block, env, args.blockId);
      const blocks = block ? note.blocks.map(item => item.id === args.blockId ? block : item) : note.blocks.filter(item => item.id !== args.blockId);
      return task(`${block ? '修改' : '删除'}“${note.title}”中的区块`, saveNote(note, { blocks }), true);
    }
    case 'format_note_text': {
      fields(args, ['noteId', 'blockId', 'quote', 'mark', 'remove']);
      const note = noteBy(args.noteId);
      const quote = str(args.quote, 3000, '要标记的笔记文字');
      check(Object.hasOwn(lineMarkupLabels, args.mark), '请选择下划线、波浪线或删除线');
      check(args.remove === undefined || typeof args.remove === 'boolean', '移除标记须为布尔值');
      const original = note.blocks || [];
      let matches = 0;
      const blocks = original.map(block => {
        if (!['mixed', 'text'].includes(block.type) || (args.blockId !== undefined && block.id !== args.blockId)) return block;
        const formatted = formatRichQuote(blockToRich(block), quote, args.mark, args.remove);
        matches += formatted.matches;
        return formatted.matches ? { id: block.id, type: 'mixed', rich: formatted.rich } : block;
      });
      check(matches > 0, '笔记中没有找到完全匹配的文字，请先读取笔记并核对原句');
      const save = saveNote(note, { blocks });
      return task(`${args.remove ? '移除' : '添加'}${lineMarkupLabels[args.mark]} · “${note.title}”的 ${matches} 处文字`, async () => ({ ...await save(), matches }), true);
    }
    case 'duplicate_note': {
      const note = noteBy(args.noteId); const title = str(args.title || `${note.title} 副本`, 100, '笔记标题');
      return task(`复制笔记“${note.title}”`, async () => noteInfo(await request('/notes', 'POST', { docId: note.docId, page: note.page, title, blocks: note.blocks, links: note.links, ai: note.ai, kind: note.kind, style: note.style })));
    }
    case 'reorder_blocks': {
      const note = noteBy(args.noteId); const ids = (note.blocks || []).map(block => block.id);
      check(Array.isArray(args.ids) && args.ids.length === ids.length && new Set(args.ids).size === ids.length && args.ids.every(id => ids.includes(id)), '请提供笔记全部区块编号');
      return task(`调整“${note.title}”的内容顺序`, saveNote(note, { blocks: args.ids.map(id => note.blocks.find(block => block.id === id)) }), true);
    }
    case 'configure_mindmap': {
      fields(args, ['noteId', 'blockId', 'layout', 'width', 'height', 'expand', 'expandAll', 'beautify']);
      for (const key of ['expand', 'expandAll', 'beautify']) if (args[key] !== undefined) check(typeof args[key] === 'boolean', '展开参数须为布尔值');
      const note = noteBy(args.noteId), block = note.blocks?.find(item => item.id === args.blockId && item.type === 'mindmap');
      check(block, '思维导图区块不存在，请先读取笔记');
      let map = args.beautify ? styleMindMap(block, true) : normalizeMap(block);
      if (args.beautify && args.layout === undefined) map = autoLayout(map, 'balanced');
      if (args.layout !== undefined) map = autoLayout(map, args.layout);
      if (args.width !== undefined) map.width = number(args.width, 1200, MAX_MAP_SIZE);
      if (args.height !== undefined) map.height = number(args.height, 700, MAX_MAP_SIZE);
      if (args.expand) { map.width = Math.min(MAX_MAP_SIZE, map.width + 800); map.height = Math.min(MAX_MAP_SIZE, map.height + 600); }
      if (args.expandAll) map.nodes = map.nodes.map(node => ({ ...node, collapsed: false }));
      map = normalizeMap(map);
      return task(`调整“${note.title}”中的导图画布和布局`, saveNote(note, { blocks: note.blocks.map(item => item.id === block.id ? { ...block, ...map } : item) }), !!args.layout || !!args.beautify);
    }
    case 'edit_mindmap': {
      fields(args, ['noteId', 'blockId', 'nodes', 'edges', 'textBoxes', 'removeNodes', 'removeEdges', 'removeTextBoxes']);
      const note = noteBy(args.noteId), block = note.blocks?.find(item => item.id === args.blockId && item.type === 'mindmap');
      check(block, '思维导图区块不存在，请先读取笔记');
      const map = normalizeMap(block);
      const patches = (value, allowed) => {
        check(value === undefined || Array.isArray(value) && value.length <= 100, '每次最多修改100项');
        const ids = new Set();
        return (value || []).map(item => { fields(item, allowed); str(item.id, 80, '编号'); check(!ids.has(item.id), '修改编号重复'); ids.add(item.id); return item; });
      };
      const nodes = patches(args.nodes, ['id', 'text', 'x', 'y', 'shape', 'width', 'height', 'fontSize', 'fill', 'textColor', 'color', 'bold', 'collapsed']);
      const edges = patches(args.edges, ['id', 'from', 'to', 'text', 'style', 'color', 'width', 'fontSize', 'arrow', 'dashed', 'fromSide', 'toSide', 'bend']);
      const boxes = patches(args.textBoxes, ['id', 'text', 'x', 'y', 'width', 'height', 'fontSize', 'angle', 'fill', 'textColor', 'bold', 'border']);
      const removals = (value, items) => {
        check(value === undefined || Array.isArray(value) && value.length <= 100, '每次最多删除100项');
        const ids = new Set(value || []); check(ids.size === (value || []).length, '删除编号重复');
        for (const id of ids) check(items.some(item => item.id === id), '删除对象不存在');
        return ids;
      };
      const removeNodes = removals(args.removeNodes, map.nodes), removeEdges = removals(args.removeEdges, map.edges);
      const removeTextBoxes = removals(args.removeTextBoxes, map.textBoxes);
      check(nodes.length + edges.length + boxes.length + removeNodes.size + removeEdges.size + removeTextBoxes.size > 0, '请提供要修改的节点、连线或文本框');
      check(nodes.every(node => !removeNodes.has(node.id)) && edges.every(edge => !removeEdges.has(edge.id)) &&
        boxes.every(box => !removeTextBoxes.has(box.id)), '不能同时修改和删除同一对象');
      const merge = (items, patches, removed) => {
        const lookup = new Map(items.filter(item => !removed.has(item.id)).map(item => [item.id, item]));
        for (const patch of patches) lookup.set(patch.id, { ...lookup.get(patch.id), ...patch });
        return [...lookup.values()];
      };
      const placed = [...map.nodes];
      const additions = nodes.map(patch => {
        if (map.nodes.some(node => node.id === patch.id)) return patch;
        const fallback = newNode(placed, patch.id, patch.shape || 'rectangle', map);
        const next = { shape: 'rectangle', ...patch,
          x: Number.isFinite(patch.x) && patch.x >= 0 ? patch.x : fallback.x,
          y: Number.isFinite(patch.y) && patch.y >= 0 ? patch.y : fallback.y };
        placed.push(next); return next;
      });
      const nextNodes = merge(map.nodes, additions, removeNodes);
      const nextEdges = merge(map.edges.filter(edge => !removeNodes.has(edge.from) && !removeNodes.has(edge.to)), edges, removeEdges);
      const placedBoxes = [...map.textBoxes];
      const newBoxes = boxes.map(box => {
        if (map.textBoxes.some(item => item.id === box.id)) return box;
        const next = { ...newMapTextBox({ nodes: nextNodes, textBoxes: placedBoxes }, box.id), ...box };
        placedBoxes.push(next); return next;
      });
      const next = mapOf({ ...map, nodes: nextNodes, edges: nextEdges, textBoxes: merge(map.textBoxes, newBoxes, removeTextBoxes) }, 500);
      const removed = removeNodes.size + removeEdges.size + removeTextBoxes.size;
      return task(`修改“${note.title}”中的${nodes.length}个节点、${edges.length}条连线、${boxes.length}个文本框${removed ? '并删除所选对象' : ''}`, saveNote(note, { blocks: note.blocks.map(item => item.id === block.id ? { ...block, ...next } : item) }), true);
    }
    case 'export_mindmap': {
      const note = noteBy(args.noteId), block = note.blocks?.find(item => item.id === args.blockId && item.type === 'mindmap'); check(block, '思维导图区块不存在');
      check(['svg', 'png', 'json'].includes(args.format), '导图导出格式须为svg、png或json');
      return task(`准备导出“${note.title}”的思维导图`, async () => { env.download('mindmap', docBy(note.docId), { noteId: note.id, blockId: block.id, format: args.format }); return { ready: true, message: '请点击对话中的下载按钮' }; });
    }
    case 'reorder_notes': {
      const doc = docBy(args.docId); const page = pageOf(doc, args.page);
      const ids = state.notes.filter(item => item.docId === doc.id && item.page === page && !item.deleted).map(item => item.id);
      check(Array.isArray(args.ids) && args.ids.length === ids.length && new Set(args.ids).size === ids.length && args.ids.every(id => ids.includes(id)), '请提供该页全部笔记的编号');
      return task(`调整《${doc.name}》第${page}页笔记顺序`, async () => (await request('/notes/reorder', 'POST', { ids: args.ids })).map(noteInfo));
    }
    case 'link_source': {
      const note = noteBy(args.noteId); const doc = docBy(note.docId); const links = structuredClone(note.links || []);
      const index = args.linkId ? links.findIndex(item => item.id === args.linkId) : -1;
      if (args.linkId) check(index >= 0, '原文关联不存在');
      if (args.remove) { check(index >= 0); links.splice(index, 1); }
      else {
        const page = pageOf(doc, args.page);
        if (args.rect) { const rect = fields(args.rect, ['x', 'y', 'width', 'height']); number(rect.x, 0, 1); number(rect.y, 0, 1); number(rect.width, 0.015, 1 - rect.x); number(rect.height, 0.015, 1 - rect.y); }
        check(args.annotations === undefined || Array.isArray(args.annotations)); check((args.annotations || []).length <= 30);
        const annotations = (args.annotations || []).map(item => { const part = partOf(item, env); check(['text', 'formula', 'image'].includes(part.type)); return part; });
        const previous = index >= 0 ? links[index] : {};
        const quote = args.quote === undefined ? previous.quote || '' : str(args.quote, 3000, '原文选区', true);
        const rect = args.rect || (args.quote === undefined ? previous.rect || null : null);
        const selection = env.current;
        const matchedSelection = selection?.docId===doc.id && selection.page===page && quote && selection.selection===quote;
        const rects = args.rect ? [args.rect] : args.rects || (matchedSelection && selection.rects) || (args.quote !== undefined ? [] : previous.rects || []);
        check(Array.isArray(rects) && rects.every(r=>r && [r.x,r.y,r.width,r.height].every(v=>Number.isFinite(v) && v>=0 && v<=1) && r.x+r.width<=1.000001 && r.y+r.height<=1.000001),'原文关联位置无效');
        const link = { ...previous, id: args.linkId || uid(), docId: doc.id, page, quote, rect, rects, ...(args.annotations ? { annotations } : {}), type: rect ? 'region' : quote ? 'text' : 'page' };
        if (index >= 0) links[index] = link; else links.push(link);
      }
      return task(`${args.remove ? '删除' : '更新'}“${note.title}”的原文关联及批注`, saveNote(note, { links }), !!args.linkId);
    }
    case 'read_markup': {
      const doc = docBy(args.docId); const page = pageOf(doc, args.page);
      return task(`读取《${doc.name}》第${page}页标记`, async () => ({ docId: doc.id, page, ...(doc.markup?.[page] || { strokes: [], stickies: [] }) }));
    }
    case 'update_markup': {
      const doc = docBy(args.docId); const page = pageOf(doc, args.page); const previous = doc.markup?.[page] || { strokes: [], stickies: [] };
      const markup = validateMarkup({ strokes: args.strokes ?? previous.strokes, stickies: args.stickies ?? previous.stickies });
      return task(`修改《${doc.name}》第${page}页的笔迹/便利贴`, async () => {
        const latest = (await env.api('/state')).docs.find(item => item.id === doc.id && !item.deleted);
        check(latest && JSON.stringify(latest.markup?.[page] || { strokes: [], stickies: [] }) === JSON.stringify(previous), '原文标记已变化，请重新读取');
        return request(`/docs/${doc.id}/pages/${page}/markup`, 'PUT', { ...markup,base:previous });
      }, true);
    }
    case 'generate_notes': {
      const doc = docBy(args.docId);
      const pages = sourcePages(doc,args,env.current);
      const preset = args.preset || 'course'; check(Object.hasOwn(aiNotePresets, preset), '模板须为论文或课件');
      const mode = validateGenerationMode(args.mode ?? (args.outline || args.preset ? 'template' : 'adaptive'));
      const outline = mode === 'template' ? validateAiOutline(args.outline || aiNotePresets[preset].titles) : undefined; const guidance = generationWithPreferences(validateAiGuidance(args.guidance || ''),env.preferences);
      return task(`生成《${doc.name}》${pages.length===doc.pages?'整篇资料':'第'+pages.join('、')+'页'}的智能笔记`, async () => {
        const results = [];
        const excerpt = await generationExcerpt(doc,pages);
        for (const page of pages) {
          const saved = env.savedPageResult?.(page);
          if (saved) { results.push(saved); continue; }
          env.signal?.throwIfAborted(); await latestDocPage(doc, page);
          try {
            const note = await env.api('/generate', { method: 'POST', body: JSON.stringify({ ...env.model, docId: doc.id, page, outline, mode, guidance, excerpt }), signal: env.signal });
            const result = { page, note: noteInfo(note) };
            results.push(result);
            env.recordPage?.(page,result);
          } catch (error) { if (env.signal?.aborted) throw error; results.push({ page, error: error.message }); }
          env.progress?.(`已处理第${page}页`);
        }
        return results;
      });
    }
    case 'preview_generation': {
      const doc = docBy(args.docId); const page = pageOf(doc, args.page);
      const preset = args.preset || 'course'; check(Object.hasOwn(aiNotePresets, preset), '模板须为论文或课件');
      const mode = validateGenerationMode(args.mode ?? (args.outline || args.preset ? 'template' : 'adaptive'));
      const outline = mode === 'template' ? validateAiOutline(args.outline || aiNotePresets[preset].titles) : undefined; const guidance = generationWithPreferences(validateAiGuidance(args.guidance || ''),env.preferences);
      check(env.previews, '草稿会话尚未就绪');
      const previous = state.notes.filter(note => note.docId === doc.id && note.page === page && note.kind === 'ai' && !note.deleted).at(-1)?.ai || null;
      return task(`准备《${doc.name}》第${page}页的智能笔记对比草稿`, async () => {
        const excerpt = await generationExcerpt(doc,[page]);
        const candidate = await env.api('/generate', { method: 'POST', body: JSON.stringify({ ...env.model, docId: doc.id, page, outline, mode, guidance, excerpt, preview: true }), signal: env.signal });
        env.previews.set(candidate.token, { ...candidate, docId: doc.id, page, previous });
        return candidate;
      });
    }
    case 'commit_generation': {
      const candidate = env.previews?.get(args.token); check(candidate, '本次对话没有该草稿，请先生成对比草稿');
      const doc = docBy(candidate.docId);
      return { ...task(`保存《${doc.name}》第${candidate.page}页的新版本，旧笔记保留`, async () => {
        const note = await request('/generate/commit', 'POST', { token: args.token }); env.previews.delete(args.token); return noteInfo(note);
      }, true), confirmData: { 原有内容保留: candidate.previous, 新版本草稿: candidate.ai } };
    }
    case 'create_template': case 'update_template': {
      const name = str(args.name, 80, '模板名称'); check(Array.isArray(args.sections) && args.sections.length <= 30); args.sections.forEach(item => str(item, 80, '模板标题')); if (args.style) styleOf(args.style);
      const update = tool.name === 'update_template';
      if (update) check(state.templates.some(item => item.id === args.templateId), '模板不存在');
      return task(`${update ? '修改' : '新建'}模板“${name}”`, () => request(update ? `/templates/${args.templateId}` : '/templates', update ? 'PUT' : 'POST', { name, sections: args.sections, ...(args.style ? { style: args.style } : {}) }));
    }
    case 'delete_template': {
      const template = state.templates.find(item => item.id === args.templateId); check(template, '模板不存在');
      return task(`删除模板“${template.name}”`, () => request(`/templates/${template.id}`, 'DELETE'), true);
    }
    case 'export_notes': { const doc = docBy(args.docId); return task(`准备导出《${doc.name}》的笔记`, async () => { env.download('notes', doc); return { ready: true, message: '请点击对话中的下载按钮' }; }); }
    case 'backup': return task('准备资料库备份', async () => { env.download('backup'); return { ready: true, message: '请点击对话中的下载按钮' }; });
    case 'copy_text': {
      const text = str(args.text || env.current?.selection || '', 20000, '复制的文字');
      return task('准备复制文字', async () => { env.copy(text); return { ready: true, message: '请点击对话中的复制按钮' }; });
    }
    case 'configure_view': {
      check(env.current?.docId, '请先打开一份资料');
      const value = fields(args, ['layout', 'zoom', 'noteWidth', 'treeOpen', 'showStickies', 'stickyPlacement','markupTool','markupColor','markupSize']);
      if (value.markupTool !== undefined) check([...markupStrokeTools,'sticky','off'].includes(value.markupTool),'标记工具无效');
      if (value.markupColor !== undefined) color(value.markupColor);
      if (value.markupSize !== undefined) number(value.markupSize,1,10);
      if (value.layout !== undefined) check(['doc', 'split', 'note'].includes(value.layout));
      if (value.zoom !== undefined) number(value.zoom, .5, 3);
      if (value.noteWidth !== undefined) number(value.noteWidth, 220, 1200);
      for (const key of ['treeOpen', 'showStickies']) if (value[key] !== undefined) check(typeof value[key] === 'boolean');
      if (value.stickyPlacement !== undefined) check(['single', 'multiple'].includes(value.stickyPlacement));
      return task('调整阅读界面', async () => { env.view(value); return { updated: true, ...value }; });
    }
    case 'open_feature': {
      if ('folderId' in args) { check(args.feature==='import' || args.feature==='library'); folderTarget(state,args.folderId); }
      check(['import', 'restore', 'models', 'templates', 'trash', 'library', 'drawing', 'mindmap', 'formula', 'image', 'region', ...markupStrokeTools, 'sticky', 'undo', 'redo'].includes(args.feature), '功能入口不存在');
      let doc;
      if (!['import', 'restore', 'models', 'templates', 'trash', 'library'].includes(args.feature)) { doc = docBy(args.docId); pageOf(doc, args.page); if (args.noteId) { const note = noteBy(args.noteId); check(note.docId === doc.id && note.page === args.page); } }
      const titles = { import: '资料导入', restore: '备份恢复', models: '模型连接', templates: '模板管理', trash: '回收站', library: '资料库', drawing: '手写笔记', mindmap: '思维导图', formula: '公式编辑', image: '图片编辑', region: '原文框选', pen: '画笔', highlighter: '荧光笔', eraser: '橡皮擦', ...lineMarkupLabels, sticky: '便利贴', undo: '撤销', redo: '重做' };
      return task(`打开${titles[args.feature]}功能`, async () => await env.feature({ ...args, doc }) || { opened: true, requiresUserInteraction: true, message: '已打开操作入口，需用户在界面完成交互，不代表操作已完成。' });
    }
    default: throw new Error('未实现的助手操作');
  }
}
