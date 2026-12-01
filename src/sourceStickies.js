import { generationWithPreferences } from './assistantLearning.js';

const clamp = (v, min, max) => Math.max(min,Math.min(max,v));
const intersects = (a,b) => a.x < b.x+b.width && b.x < a.x+a.width && a.y < b.y+b.height && b.y < a.y+a.height;

async function stickyId(docId,page,target,match,content) {
  const identity = JSON.stringify([docId,page,target,match.text,match.rects,content]);
  const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity));
  return 'source-'+Array.from(new Uint8Array(hash), n=>n.toString(16).padStart(2,'0')).join('');
}

function placeMarker(rect, obstacles, occupied, width, height) {
  const dx=15/width, dy=15/height, center=rect.y+rect.height/2;
  const candidates=[];
  for (const offset of [0,-2,2,-4,4,-6,6]) {
    for (const x of [rect.x+rect.width+dx,rect.x-dx]) {
      candidates.push({x:clamp(x,dx,1-dx),y:clamp(center+offset*dy,dy,1-dy)});
    }
  }
  for (const y of [rect.y-dy,rect.y+rect.height+dy]) {
    candidates.push({x:clamp(rect.x+rect.width/2,dx,1-dx),y:clamp(y,dy,1-dy)});
  }
  let best, bestScore=Infinity;
  for (const p of candidates) {
    const box={x:p.x-dx,y:p.y-dy,width:dx*2,height:dy*2};
    const collisions=obstacles.filter(r=>intersects(box,r)).length;
    const overlays=occupied.filter(s=>Math.abs(s.x-p.x)<dx*2 && Math.abs(s.y-p.y)<dy*2).length;
    const distance=Math.hypot(Math.max(rect.x-p.x,p.x-rect.x-rect.width,0)*width,(center-p.y)*height);
    const score=overlays*10000+collisions*1000+distance;
    if (score<bestScore) {best=p;bestScore=score;}
  }
  return best;
}

export function stickyAnnotationReply(r) {
  return '已检查 '+r.scanned+' / '+r.pages+' 页，定位 '+r.matched+' 处，新增 '+r.added+' 张便利贴，已有 '+r.existing+' 张。'+
    (r.unreadable.length?'第 '+r.unreadable.join('、')+' 页缺少可定位的文字。':'')+
    (r.failed.length?'第 '+r.failed[0].page+' 页未完成：'+r.failed[0].error+'。可继续任务，已保存的便利贴会保留。':'');
}

export function annotateSourceTask(doc,args,pages,env) {
  const target=args.target;
  if (!['formulas','text','selection'].includes(target)) throw new Error('请选择公式、指定文字或选区');
  if (target==='text' && (typeof args.quote!=='string' || !args.quote.trim() || args.quote.length>3000)) throw new Error('请提供要定位的原文');
  const fixed=args.text;
  if (fixed!==undefined && (typeof fixed!=='string' || !fixed.trim() || fixed.length>1700)) throw new Error('便利贴正文须为1到1700个字符');
  if (args.guidance!==undefined && (typeof args.guidance!=='string' || args.guidance.length>1000)) throw new Error('解释要求过长');
  if (args.collapsed!==undefined && typeof args.collapsed!=='boolean') throw new Error('便利贴显示方式无效');
  if (fixed===undefined && (!env.model?.key || !env.model?.model)) throw new Error('生成解释需要先选择并解锁模型');
  const selected=env.current?.rect ? [env.current.rect] : env.current?.rects || [];
  const restrict=target==='selection' || (args.scope ?? (env.current?.docId===doc.id ? env.current.scope : 'document'))==='selection';
  if (restrict && (pages.length!==1 || doc.id!==env.current?.docId || pages[0]!==env.current.page || !selected.length)) throw new Error('请重新选择目标原文');
  return { label:'在《'+doc.name+'》'+(pages.length===1?'第'+pages[0]+'页':pages.length+'页')+'的'+({formulas:'公式',text:'指定文字',selection:'选区'})[target]+'旁逐处贴便利贴',
    async run() {
      const r={pages:pages.length,scanned:0,matched:0,added:0,existing:0,savedPages:0,unreadable:[],noMatch:[],failed:[]};
      const reader=await env.openPdf(doc.id,env.signal);
      try {
        for (const page of pages) {
          try {
            env.signal?.throwIfAborted();
            const found=target==='selection'
              ? {readable:true,targets:[{text:env.current.selection||'框选区域',rects:selected}]}
              : await reader.locate(page,target,args.quote,true);
            const matches=found.targets.filter(m=>(!args.number || m.number===String(args.number)) &&
              (!restrict || m.rects.some(box=>selected.some(sel=>intersects(box,sel)))));
            r.scanned++; r.matched+=matches.length;
            if (!found.readable) r.unreadable.push(page);
            else if (!matches.length) r.noMatch.push(page);
            if (!matches.length) continue;
            const occupied=[...(doc.markup?.[page]?.stickies||[])];
            const ids=new Set(occupied.map(s=>s.id));
            const pending=[];
            for (const match of matches) {
              const id=await stickyId(doc.id,page,target,match,fixed===undefined ? ['explain',args.guidance ?? ''] : ['text',fixed]);
              if (ids.has(id)) {r.existing++;continue;}
              ids.add(id); pending.push({id,match});
            }
            const obstacles=matches.flatMap(m=>m.rects);
            let image;
            if (pending.length && !fixed && env.model.vision) {
              const crop=target==='selection' && env.current.rect ? env.current.rect : {x:0,y:0,width:1,height:1};
              image=await reader.crop(page,crop);
            }
            if (pending.length && !fixed && target==='selection' && !env.current.selection && !image) throw new Error('解释框选图像需要支持图片的模型，或请直接选中文字');
            for (let i=0;i<pending.length;i+=6) {
              env.signal?.throwIfAborted();
              const batch=pending.slice(i,i+6);
              env.progress?.('第 '+page+' 页正在准备便利贴（'+(i+1)+'–'+(i+batch.length)+' / '+pending.length+'）');
              const items=batch.map(({match})=>({text:match.text.slice(0,2000),context:match.context||'',number:match.number,page}));
              const values=fixed ? batch.map(()=>fixed) : await env.api('/assistant/explain',{method:'POST',
                body:JSON.stringify({...env.model,items,image,guidance:generationWithPreferences(args.guidance || '',env.preferences)}),signal:env.signal});
              if (!Array.isArray(values) || values.length!==batch.length || values.some(x=>typeof x!=='string'||!x.trim()||x.length>1700)) throw new Error('未取得完整的便利贴正文');
              env.signal?.throwIfAborted();
              const stickies=batch.map(({id,match},j)=>{
                const label=match.number?'公式（'+match.number+'）':match.text.slice(0,80);
                const sticky={id,...placeMarker(match.rects[0],obstacles,occupied,found.width||600,found.height||840),
                  text:fixed || label+'\n'+values[j],collapsed:args.collapsed??true};
                occupied.push(sticky); return sticky;
              });
              const saved=await env.api('/docs/'+doc.id+'/pages/'+page+'/markup',{method:'PATCH',body:JSON.stringify({stickies})});
              if (!Number.isInteger(saved?.added) || saved.added<0 || saved.added>batch.length) throw new Error('未收到便利贴保存回执');
              r.added+=saved.added; r.existing+=batch.length-saved.added;
            }
            r.savedPages++;
          } catch (error) {
            if (env.signal?.aborted) throw error;
            r.failed.push({page,error:error.message});
            break;
          }
        }
        return r;
      } finally {await reader.close();}
    }};
}
