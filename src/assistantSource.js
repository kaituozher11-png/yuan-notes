import { emptyMarkup, validateMarkup } from '../server/markup.js';

export function sourcePages(doc, args, current = {}) {
  if (args.pages !== undefined && args.page !== undefined) throw new Error('请只使用一种页码参数');
  const explicit = args.pages ?? (args.page !== undefined ? [args.page] : undefined);
  const scope = args.scope ?? (current.docId === doc.id ? current.scope : 'document') ?? 'document';
  if (!['document','page','selection'].includes(scope)) throw new Error('无效的资料范围');
  if (!explicit && scope !== 'document' && current.docId !== doc.id) throw new Error('请指定目标页码');
  const pages = explicit ?? (scope === 'document' ? Array.from({length:doc.pages},(_,i)=>i+1) : [current.page]);
  if (!Array.isArray(pages) || !pages.length || new Set(pages).size !== pages.length ||
      !pages.every(p=>Number.isInteger(p) && p>=1 && p<=doc.pages)) throw new Error('指定页码超出资料范围或重复');
  return pages;
}

export function formulaCommand(command,current) {
  if (!current?.docId) return null;
  const m = command.trim().match(/^(?:请|帮我|请帮我)?(?:用(?:黄色)?荧光笔(?:画出|标出|标记|高亮)|高亮|标黄)(本文|全文|整篇|本页|当前页|第\s*\d+\s*页)?(?:中|里)?(?:的)?(?:全部|所有|每一个)?(?:的)?公式[。！!]?$/);
  if (!m) return null;
  const args = {docId:current.docId,target:'formulas'};
  if (/^第/.test(m[1])) args.page = Number(m[1].match(/\d+/)[0]);
  if (m[1]) args.scope = /本页|当前页/.test(m[1]) ? 'page' : 'document';
  return {name:'mark_source',args};
}

// Only dispatch complete, unambiguous commands locally. A question, negation
// or a compound request still goes to the configured model in its entirety.
export function localSourceCommand(command,current) {
  if (!current?.docId) return null;
  const formula = formulaCommand(command,current);
  if (formula) return formula;
  const text = command.trim().replace(/^(?:请帮我|请|帮我)/,'').replace(/[。！!]$/,'');
  const args = {docId:current.docId};
  const quote = text.match(/^(高亮|标黄|给)(?:原文中|原文里的)?[“「]([^”」]{1,3000})[”」](画下划线|加下划线)?$/);
  if (quote && (quote[1]==='给')===!!quote[3]) return {name:'mark_source',args:{...args,target:'text',quote:quote[2],tool:quote[3]?'pen':'highlighter'}};
  const selection = text.match(/^(高亮|标黄|擦除|给)(?:当前)?(?:选区|选中的文字)(画下划线|加下划线)?$/);
  if (selection && (selection[1]==='给')===!!selection[2]) return {name:'mark_source',args:{...args,target:'selection',tool:selection[2]?'pen':selection[1]==='擦除'?'eraser':'highlighter'}};
  const sticky = text.match(/^(?:在)?(本页|当前页|第\s*\d+\s*页)(?:上)?(?:添加|加|放|贴|写)(?:一张|一个|个)?便利贴[，,：:\s]*(?:内容是|写上|写着|提醒我)?[“「]([^”」]{1,2000})[”」]$/);
  if (sticky) return {name:'edit_markup',args:{...args,action:'add_sticky',page:/^第/.test(sticky[1])?Number(sticky[1].match(/\d+/)[0]):current.page,sticky:{text:sticky[2]}}};
  const edit = text.match(/^(隐藏|展开|清除|撤销)(本页|当前页|全文|整篇|第\s*\d+\s*页)(?:的)?(?:全部|所有)?(便利贴|笔迹|上一笔)$/);
  const actions = {'隐藏便利贴':'hide_stickies','展开便利贴':'show_stickies','清除笔迹':'clear_strokes','撤销上一笔':'undo_stroke'};
  if (!edit || !actions[edit[1]+edit[3]]) return null;
  const range = /全文|整篇/.test(edit[2]) ? {scope:'document'} : {page:/^第/.test(edit[2])?Number(edit[2].match(/\d+/)[0]):current.page};
  return {name:'edit_markup',args:{...args,...range,action:actions[edit[1]+edit[3]]}};
}

export function localSourceReply(tool,result) {
  if (tool.name==='mark_source') return sourceMarkReply(result);
  if (result.failed.length) return '已修改 '+result.changed.length+' 页。'+result.failed.map(f=>'第 '+f.page+' 页失败：'+f.error).join('。');
  return result.changed.length ? '已保存第 '+result.changed.join('、')+' 页的修改。' : '所选页面已经是要求的状态。';
}

function selectedRects(current,doc,page) {
  if (current?.docId!==doc.id || current.page!==page) throw new Error('选区不在目标资料页');
  const rects = current.rect ? [current.rect] : current.rects || [];
  if (!rects.length) throw new Error('当前没有可定位的选区，请先选择原文或框选区域');
  return rects;
}

const overlap = (a,b) => a.x<b.x+b.width && b.x<a.x+a.width && a.y<b.y+b.height && b.y<a.y+a.height;
const asStroke = (rect,tool,color,size) => {
  const y = rect.y + rect.height * (tool === 'pen' ? .95 : .5);
  return {tool,color,size,points:[[rect.x,y],[Math.min(1,rect.x+rect.width),y]],...(tool==='pen' ? {} : {rect})};
};

export function sourceTargetTask(name,args,doc,env) {
  const current = env.current ?? {};
  const target = args.target;
  if (!['formulas','text','selection'].includes(target)) throw new Error('请指定公式、文字或当前选区');
  if (target==='text' && (typeof args.quote!=='string' || !args.quote.trim() || args.quote.length>3000)) throw new Error('请提供要匹配的原文');
  const scope = args.scope ?? (current.docId===doc.id ? current.scope : 'document');
  const pages = sourcePages(doc, target==='selection' && !args.pages && args.page===undefined ? {...args,scope:'selection'} : args, current);
  const restrict = target==='selection' || scope==='selection';
  if (restrict) pages.forEach(p=>selectedRects(current,doc,p));
  const tool = args.tool ?? 'highlighter', color = args.color ?? (tool==='pen' ? '#d64545' : '#e4c13d');
  if (!['highlighter','pen','eraser'].includes(tool) || !/^#[a-f\d]{6}$/i.test(color)) throw new Error('标记工具或颜色无效');
  const size = args.size ?? (tool==='eraser' ? 22 : tool==='pen' ? 2 : 14);
  if (!Number.isFinite(size) || size<1 || size>40) throw new Error('粗细须在1到40之间');
  const locate = name==='locate_source';
  const range = pages.length===doc.pages ? '整份资料' : '第'+pages.join('、')+'页';
  return {label:(locate?'定位':'标记')+'《'+doc.name+'》'+range+'的'+({formulas:'公式',text:'指定文字',selection:'选区'})[target],confirm:tool==='eraser' && !locate,async run() {
    const reader = target==='selection' ? null : await env.openPdf(doc.id,env.signal);
    const result = {pages:pages.length,processed:0,scanned:0,savedPages:0,matched:0,added:0,noMatch:[],unreadable:[],failed:[],...(locate?{matches:[]}: {})};
    try {
      for (const page of pages) {
        env.signal?.throwIfAborted();
        let stage = 'read';
        try {
          const saved = !locate && env.savedPageResult?.(page);
          if (saved) {
            result.added += saved.added;
            result.matched += saved.matched;
            result.processed++;
            result.scanned++;
            result.savedPages++;
            continue;
          }
          const selected = restrict ? selectedRects(current,doc,page) : [];
          const found = reader ? await reader.locate(page,target,args.quote) : {readable:true,targets:[{text:current.selection||'框选区域',rects:selected}]};
          env.signal?.throwIfAborted();
          let targets = found.targets.filter(t=>!args.number || t.number===String(args.number));
          if (restrict && target!=='selection') {
            targets = targets.map(t=>({...t,rects:t.rects.flatMap(r=>selected.filter(s=>overlap(r,s)).map(s=>{
              const x=Math.max(r.x,s.x), y=Math.max(r.y,s.y);
              return {x,y,width:Math.min(r.x+r.width,s.x+s.width)-x,height:Math.min(r.y+r.height,s.y+s.height)-y};
            }))})).filter(t=>t.rects.length);
          }
          result.scanned++;
          result.matched += targets.length;
          if (!found.readable) result.unreadable.push(page);
          else if (!targets.length) result.noMatch.push(page);
          else if (locate) result.matches.push(...targets.map(t=>({page,...t})));
          else {
            stage = 'save';
            const rects = targets.flatMap(t=>t.rects);
            const strokes = rects.map(r=>asStroke(r,tool,color,size));
            const response = await env.api('/docs/'+doc.id+'/pages/'+page+'/markup',{method:'PATCH',body:JSON.stringify({strokes})});
            if (!Number.isInteger(response?.added) || response.added<0 || response.added>strokes.length) throw new Error('未收到有效的标记保存回执，请刷新检查');
            result.added += response.added;
            result.savedPages++;
            env.recordPage?.(page,{added:response.added,matched:targets.length});
          }
          result.processed++;
        } catch (error) {
          if (env.signal?.aborted) throw error;
          result.failed.push({page,stage,error:error.message});
          if (error.code==='MARKUP_SERVICE_OUTDATED') break;
        }
        if (pages.length>1 && ((result.processed+result.failed.length)%5===0 || page===pages.at(-1))) env.progress?.('已检查 '+(result.processed+result.failed.length)+' / '+pages.length+' 页');
      }
      return result;
    } finally { await reader?.close(); }
  }};
}

export function sourceMarkReply(r) {
  return '已检查 '+r.scanned+' / '+r.pages+' 页，定位到 '+r.matched+' 处匹配，新增 '+r.added+' 处标记。'+
    (r.noMatch.length?'第 '+r.noMatch.join('、')+' 页未识别到匹配内容。':'')+
    (r.unreadable.length?'第 '+r.unreadable.join('、')+' 页没有可定位的文字，可在原文框选后标记。':'')+
    (r.failed.length?r.failed.map(f=>'第 '+f.page+' 页'+(f.stage==='save'?'保存失败':'读取失败')+'（'+f.error+'）').join('、')+'。':'');
}

export function editMarkupTask(args,doc,env) {
  const pages = sourcePages(doc,args,env.current);
  const action = args.action, bulk = ['clear_strokes','hide_stickies','show_stickies'].includes(action);
  if (args.strokeTool!==undefined && (action!=='clear_strokes' || !['pen','highlighter','eraser'].includes(args.strokeTool))) throw new Error('请指定要清除的笔迹类型');
  if (!bulk && pages.length!==1) throw new Error('该操作需要一个具体落点，请指定一页');
  const allowed = ['draw','undo_stroke','clear_strokes','add_sticky','edit_sticky','remove_sticky','hide_stickies','show_stickies'];
  if (!allowed.includes(action)) throw new Error('未知原文操作');
  const labels = ['绘制笔迹','撤销上一笔','清除笔迹','添加便利贴','编辑或移动便利贴','删除便利贴','隐藏便利贴','展开便利贴'];
  const items = pages.map(page=>{
    const base = doc.markup?.[page] ?? emptyMarkup();
    const path = '/docs/'+doc.id+'/pages/'+page+'/markup';
    if (action==='draw' || action==='add_sticky') {
      const data = validateMarkup(action==='draw' ? {strokes:[args.stroke],stickies:[]} : {strokes:[],stickies:[{x:.75,y:.12,text:'',collapsed:false,...args.sticky,id:crypto.randomUUID()}]});
      return {path,method:'PATCH',data};
    }
    const next = structuredClone(base);
    if (action==='undo_stroke') {
      if (!next.strokes.length) throw new Error('该页没有可以撤销的笔迹');
      next.strokes.pop();
    } else if (action==='clear_strokes') next.strokes=args.strokeTool?next.strokes.filter(s=>s.tool!==args.strokeTool):[];
    else if (action==='edit_sticky' || action==='remove_sticky') {
      const index = next.stickies.findIndex(s=>s.id===args.id);
      if (index<0) throw new Error('找不到这张便利贴，请读取本页标记');
      if (action==='remove_sticky') next.stickies.splice(index,1);
      else {
        if (!args.sticky || !Object.keys(args.sticky).length || !Object.keys(args.sticky).every(k=>['text','x','y','collapsed'].includes(k))) throw new Error('请提供便利贴修改内容');
        Object.assign(next.stickies[index],args.sticky);
      }
    } else next.stickies.forEach(s=>{ s.collapsed=action==='hide_stickies'; });
    return {path,method:'PUT',data:{...validateMarkup(next),base},changed:JSON.stringify(base)!==JSON.stringify(next)};
  });
  return {label:labels[allowed.indexOf(action)]+' · 《'+doc.name+'》'+(pages.length===1?'第'+pages[0]+'页':pages.length+'页'),
    confirm:['remove_sticky','undo_stroke','clear_strokes'].includes(action) || args.stroke?.tool==='eraser',async run(){
      const changed=[],failed=[];
      for (const [i,item] of items.entries()) {
        env.signal?.throwIfAborted();
        if (env.savedPageResult?.(pages[i])) { changed.push(pages[i]); continue; }
        if (item.changed===false) continue;
        try { await env.api(item.path,{method:item.method,body:JSON.stringify(item.data)}); changed.push(pages[i]); env.recordPage?.(pages[i],{done:true}); }
        catch(error) { if(env.signal?.aborted) throw error; failed.push({page:pages[i],error:error.message}); if(error.code==='MARKUP_SERVICE_OUTDATED') break; }
      }
      return {changed,failed,...(action==='add_sticky' && changed.length ? {id:items[0].data.stickies[0].id}: {})};
    }};
}
