import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantContext, prepareAssistantTool } from '../src/assistantTools.js';
import { localSourceCommand, sourcePages } from '../src/assistantSource.js';
import { locateSourceTargets } from '../src/sourceTargets.js';
import { runAssistantTask } from '../src/assistantRunner.js';
import { emptyMarkup, appendMarkup, mergeMarkup } from '../server/markup.js';

const rect = { x:.15, y:.25, width:.2, height:.023 };
const stroke = {tool:'pen',color:'#223344',size:3,points:[[.12,.2],[.33,.2]]};
function library() {
  const doc={id:'paper',name:'测试论文',pages:26,markup:{}};
  const state={docs:[doc],notes:[],folders:[],templates:[]};
  const env={current:{docId:doc.id,page:5,scope:'document',rects:[rect],selection:'条件'},async api(path,options={}) {
    if (path==='/state') return structuredClone(state);
    const page=Number(path.split('/')[4]),data=JSON.parse(options.body);
    if (options.method==='PATCH') {
      const saved=appendMarkup(doc.markup[page],data);
      doc.markup[page]=saved.markup; return {added:saved.added};
    }
    doc.markup[page]=mergeMarkup(doc.markup[page],data.base,data);return doc.markup[page];
  },async openPdf(){return {async locate(page){if(page===14) throw Error('损坏页'); return {readable:page!==16,targets:[15,16].includes(page)?[]:[{text:'x=y',rects:[rect]}]};},async close(){}};}};
  const tool=async(name,args)=> (await prepareAssistantTool({name,args:{docId:doc.id,...args}},env)).run();
  const run=(command,extras={})=>runAssistantTask({history:[{role:'user',content:command}],env,ask:()=>assert.fail('本地指令不应调用模型'),context:async()=>({}),emit(){},refresh:async()=>{},confirm:async()=>true,...extras});
  return {env,doc,state,tool,run};
}

test('从第5页发起全文标记，跨26页，重复提交、无法定位和局部失败都有准确回执',async()=>{
  const {doc,state,env,run}=library();
  assert.equal(assistantContext(state,env.current).current.scope,'document');
  const result=await run('用荧光笔画出本文所有公式');
  assert.match(result.reply,/25 \/ 26/);
  assert.equal(result.observations[0].result.added,23);
  assert.deepEqual(result.observations[0].result.unreadable,[16]);
  assert.equal(doc.markup[1].strokes.length,1);
  assert.equal(doc.markup[26].strokes.length,1);
  assert.equal((await run('用荧光笔画出本文所有公式')).observations[0].result.added,0);
});

test('本页、指定页、显式全文与选区独立，越界或缺少选区不会写入',async()=>{
  const {doc,env,run,tool}=library(); env.current.scope='page';
  await run('高亮本页公式'); await run('高亮第2页公式');
  assert.deepEqual(Object.keys(doc.markup),['2','5']);
  assert.equal((await run('高亮全文公式')).observations[0].result.pages,26);
  const invalid=await run('高亮第27页公式'); assert.equal(invalid.observations[0].ok,false);
  assert.deepEqual(sourcePages(doc,{},env.current),[5]);
  await run('给选中的文字画下划线');assert.equal(doc.markup[5].strokes.at(-1).tool,'underline');
  await run('擦除当前选区');assert.deepEqual(doc.markup[5].strokes.at(-1).rect,rect);
  env.current.rects=[];
  await assert.rejects(tool('mark_source',{target:'selection'}),/选区/);
  assert.equal(localSourceCommand('不要高亮本文公式',env.current),null);
  assert.equal(localSourceCommand('高亮本文公式，然后删除笔记',env.current),null);
});

test('three line styles coexist at the same position, deduplicate, and clear by style', async () => {
  const { doc, run, tool } = library();
  for (const [name, style] of [['下划线', 'underline'], ['波浪线', 'wavy'], ['删除线', 'strike']]) {
    const result = await run(`给当前选区加${name}`);
    assert.equal(result.observations[0].result.added, 1);
    assert.equal(doc.markup[5].strokes.at(-1).tool, style);
    assert.equal((await run(`给当前选区加${name}`)).observations[0].result.added, 0);
  }
  assert.deepEqual(doc.markup[5].strokes[0].points, doc.markup[5].strokes[1].points);
  assert.ok(doc.markup[5].strokes[2].points[0][1] < doc.markup[5].strokes[0].points[0][1]);
  await tool('edit_markup', { action: 'clear_strokes', page: 5, strokeTool: 'wavy' });
  assert.deepEqual(doc.markup[5].strokes.map(item => item.tool), ['underline', 'strike']);
});

test('真实中文便利贴指令与局部编辑、隐藏、移动、撤销、清理互不覆盖',async()=>{
  const {doc,tool,run}=library();
  await run('在第5页放一张便利贴“核对实验条件”');
  const first=doc.markup[5].stickies[0];
  assert.equal(first.text,'核对实验条件');
  await tool('edit_markup',{action:'draw',page:5,stroke});
  await run('隐藏本页的所有便利贴');
  await tool('edit_markup',{action:'edit_sticky',page:5,id:first.id,sticky:{x:0,y:1,text:'考前再看'}});
  assert.deepEqual(doc.markup[5].stickies[0],{...first,x:0,y:1,text:'考前再看',collapsed:true});
  await run('展开本页便利贴'); assert.equal(doc.markup[5].stickies[0].collapsed,false);
  await run('清除本页笔迹',{confirm:async()=>false}); assert.equal(doc.markup[5].strokes.length,1);
  await run('撤销本页上一笔'); assert.equal(doc.markup[5].strokes.length,0);
  await run('清除全文的笔迹'); assert.equal(doc.markup[5].stickies.length,1);
  await tool('edit_markup',{action:'remove_sticky',page:5,id:first.id});
  assert.equal(doc.markup[5].stickies.length,0);
});

test('停止后从已保存页恢复，第二次绘制不叠加',async()=>{
  const {doc,env,run}=library(); const controller=new AbortController();let saved;
  const api=env.api;env.signal=controller.signal;
  env.api=async(path,options)=>{const result=await api(path,options);if(path.endsWith('/2/markup'))controller.abort();return result;};
  await assert.rejects(run('用荧光笔画出本文所有公式',{onCheckpoint:s=>{saved=s;}}));
  assert.deepEqual(Object.keys(doc.markup),['1','2']);
  env.signal=new AbortController().signal;env.api=api;
  const result=await run('用荧光笔画出本文所有公式',{state:saved});
  assert.equal(result.observations.at(-1).result.added,23);assert.equal(doc.markup[1].strokes.length,1);
});

test('同时手写、助手标记和编辑便利贴按字段合并，相互冲突的修改可见',()=>{
  const old={id:'id',text:'复习',x:.1,y:.2,collapsed:false};
  const base={strokes:[],stickies:[old]};
  const current={strokes:[stroke],stickies:[{...old,text:'已复习'}]};
  const next=mergeMarkup(current,base,{strokes:[],stickies:[{...old,x:.7,collapsed:true}]});
  assert.equal(next.strokes.length,1); assert.equal(next.stickies[0].text,'已复习');assert.equal(next.stickies[0].x,.7);
  assert.throws(()=>mergeMarkup(current,base,emptyMarkup()),/同时/);
  assert.throws(()=>appendMarkup(current,{stickies:[{...old,text:'冲突'}]}),/便利贴/);
});

const item=(str,x,y,width)=>({str,width,height:10,transform:[10,0,0,10,x,y]});
const viewport={width:200,height:300,convertToViewportPoint:(x,y)=>[x-10,320-y]};
test('真实坐标处理裁切和旋转，文字命中只覆盖匹配部分',()=>{
  const items=[item('Before x=y after',30,200,120)];
  const view=[10,20,210,320];
  const normal=locateSourceTargets(items,view,viewport,'text','x=y').targets[0].rects[0];
  assert.ok(normal.width<.2 && normal.x>.2);
  const rotated=locateSourceTargets(items,view,{width:300,height:200,convertToViewportPoint:(x,y)=>[y-20,x-10]},'text','x=y').targets[0].rects[0];
  assert.ok(Math.abs(rotated.height-normal.width)<1e-8);
  assert.equal(locateSourceTargets(items,view,viewport,'formulas').targets.length,1);
  assert.equal(locateSourceTargets([],view,viewport,'formulas').readable,false);
});

test('同一行的双栏公式各自定位，正文中的编号引用不会单独高亮',()=>{
  const items=[item('x=y',20,220,50),item('(1)',90,220,9),item('a=b',114,220,45),item('(2)',182,220,12),item('According to (1), we know',20,195,68)];
  const result=locateSourceTargets(items,[10,20,210,320],viewport,'formulas');
  assert.deepEqual(result.targets.map(t=>t.number),['1','2']);
  assert.ok(result.targets.every(t=>t.rects[0].width<.5));
});

test('跨行结论在双栏审稿稿件中只标记原句，保留正文数字和比较条件',()=>{
  const items=[];
  for (let i=0;i<4;i++) {
    const y=280-i*15;
    items.push(item(String(i+8),13,y,4),item(String(i+38),201,y,5),
      item(['Results show', 'an improvement', 'of 9 dB', 'at 30 dBm.'][i],26,y,79),
      item(['The other', 'column contains', 'a different', 'result.'][i],112,y,80));
  }
  const locate=quote=>locateSourceTargets(items,[10,20,210,320],viewport,'text',quote).targets;
  const left=locate('an improvement of 9 dB at 30 dBm.');
  assert.equal(left.length,1);
  assert.equal(left[0].rects.length,3);
  assert.ok(left[0].rects.every(r=>r.x>.07 && r.x+r.width<.5));
  assert.equal(locate('The other column contains a different result.')[0].rects.length,4);
  assert.deepEqual(locate('an improvement of 19 dB at 30 dBm.'),[]);
  assert.deepEqual(locate('Results show The other'),[]);
});

test('连字恢复只允许省略换行处的连接号，保留行内术语和数值符号',()=>{
  const items=[item('no-',25,250,18),item('confidence at -9 dB',25,230,82)];
  const locate=quote=>locateSourceTargets(items,[10,20,210,320],viewport,'text',quote).targets;
  for (const quote of ['noconfidence at -9 dB','no-confidence at -9 dB'])
    assert.equal(locate(quote)[0].rects.length,2);
  assert.deepEqual(locate('noconfidence at 9 dB'),[]);
  assert.deepEqual(locateSourceTargets([item('no-confidence',25,250,80)],
    [10,20,210,320],viewport,'text','noconfidence').targets,[]);
});

test('从第5页生成整篇26份笔记，选区生成只传入选中的文字，并拒绝过期选区',async()=>{
  const {env,tool}=library(),api=env.api,calls=[];
  env.api=async(path,options)=>{
    if (path!=='/generate') return api(path,options);
    const body=JSON.parse(options.body);calls.push(body);
    return {id:'note'+body.page,docId:'paper',kind:'ai',page:body.page,title:'测试'};
  };
  await tool('generate_notes',{});
  assert.deepEqual(calls.map(c=>c.page),Array.from({length:26},(_,i)=>i+1));
  env.current.scope='selection';
  await tool('generate_notes',{});
  assert.deepEqual(calls.at(-1).excerpt,{text:'条件'});
  await assert.rejects(tool('generate_notes',{pages:[1]}),/选区不在/);
});

test('使用已保存模板创建笔记，保留模板标题、纸张和追加的公式',async()=>{
  const {env,state,tool}=library(),api=env.api;
  state.templates.push({id:'review',name:'复习',sections:['证明思路'],style:{paper:'lined',accent:'#123456'}});
  env.api=async(path,options)=>{
    if(path!=='/notes')return api(path,options);
    const note={id:'note',...JSON.parse(options.body)};state.notes.push(note);return note;
  };
  await tool('create_note',{page:1,title:'读书笔记',templateId:'review',parts:[{type:'formula',text:'E=mc^2'}]});
  assert.equal(state.notes[0].style.paper,'lined');
  assert.match(JSON.stringify(state.notes[0].blocks),/证明思路/);
  assert.match(JSON.stringify(state.notes[0].blocks),/formulaInline/);
});

test('找到公式后保存失败仍计入命中，旧服务停止一次且不会显示已执行',async()=>{
  const {env,doc,run}=library(), api=env.api, events=[];
  let saves=0;
  env.api=async(path,options)=>{
    if (options?.method!=='PATCH') return api(path,options);
    saves++;
    throw Object.assign(new Error('当前服务需要更新'),{code:'MARKUP_SERVICE_OUTDATED'});
  };
  const task=await run('用荧光笔标出全文公式',{emit:e=>events.push(e)});
  const action=task.observations[0];
  assert.equal(saves,1);
  assert.equal(action.ok,false);
  assert.equal(action.result.scanned,1);
  assert.equal(action.result.matched,1);
  assert.equal(action.result.added,0);
  assert.equal(action.result.failed[0].stage,'save');
  assert.match(task.reply,/定位到 1 处匹配，新增 0 处标记/);
  assert.match(task.reply,/第 1 页保存失败/);
  assert.equal(events.filter(e=>e.type==='action').at(-1).status,'error');
  assert.deepEqual(doc.markup,{});
});

test('部分页保存失败时分别报告扫描和写入结果，失败页可重试',async()=>{
  const {env,run}=library(),api=env.api,events=[];
  env.api=(path,options)=>{
    if(path.endsWith('/2/markup')) throw new Error('写入失败');
    return api(path,options);
  };
  const first=await run('用荧光笔标出全文公式',{emit:e=>events.push(e)});
  assert.equal(first.observations[0].result.scanned,25);
  assert.equal(first.observations[0].result.matched,23);
  assert.equal(first.observations[0].result.added,22);
  assert.equal(events.filter(e=>e.type==='action').at(-1).status,'partial');
  env.api=api;
  const second=await run('用荧光笔标出全文公式');
  assert.equal(second.observations[0].result.added,1);
});

test('跨页清除荧光笔，人工审批逐次生效，完全可访问自动执行且保留画笔', async () => {
  for (const choice of ['manual', 'full', 'switchToManual', 'invalid']) {
    const {doc,env,run} = library();
    const highlighter = {...stroke,tool:'highlighter'};
    for (const page of [4,5]) doc.markup[page] = {strokes:[stroke,highlighter],stickies:[]};
    let turn=0;
    let permission=choice==='switchToManual'?'full':choice;
    const approvals=[];
    const tools=[4,5].flatMap(page=>[
      {name:'read_markup',args:{docId:doc.id,page}},
      {name:'update_markup',args:{docId:doc.id,page,strokes:[stroke],stickies:[]}},
    ]);
    await run('清除第4和第5页的荧光笔，保留画笔',{
      getPermission:()=>permission,
      ask:async()=>{
        if(choice==='switchToManual' && turn===2) permission='manual';
        const tool=tools[turn++];
        return tool ? {reply:'操作',tool} : {reply:'已结束',tool:null};
      },
      confirm:async({tool})=>{
        approvals.push(tool.args.page);
        assert.equal(tool.name,'update_markup');
        assert.equal(doc.markup[tool.args.page].strokes.length,2);
        return choice==='manual' ? tool.args.page===4 : true;
      },
    });
    assert.deepEqual(approvals,choice==='full'?[]:choice==='switchToManual'?[5]:[4,5]);
    assert.deepEqual(doc.markup[4].strokes,[stroke]);
    assert.deepEqual(doc.markup[5].strokes,choice==='manual'?[stroke,highlighter]:[stroke]);
  }
});

test('人工审批在新增便利贴前等待，当前模式不能由模型参数覆盖',async()=>{
  const {doc,run}=library();
  const tool={name:'edit_markup',args:{docId:doc.id,page:3,action:'add_sticky',sticky:{text:'练习'},permission:'full'}};
  let requests=0;
  await assert.rejects(run('添加练习贴纸',{
    ask:async()=>({reply:'添加便利贴',tool}),
    confirm:async()=>{requests++;return false;},
  }),/不支持参数：permission/);
  assert.equal(requests,0);
  delete tool.args.permission;
  await run('添加练习贴纸',{
    ask:async()=>({reply:'添加便利贴',tool}),
    confirm:async()=>{requests++;return false;},
  });
  assert.equal(requests,1);
  assert.deepEqual(doc.markup,{});
});

test('切换前停止待审批操作不会写入，完全可访问也可停止',async()=>{
  for (const permission of ['manual','full']) {
    const {doc,env,run}=library();
    const abort=new AbortController();
    env.signal=abort.signal;
    const stop=()=>abort.abort();
    await assert.rejects(run('在本页放一张便利贴“复习”',{
      getPermission:()=>permission,
      confirm:async()=>{stop();return true;},
      emit:e=>{if(permission==='full' && e.status==='running') stop();},
    }));
    assert.deepEqual(doc.markup,{});
  }
});
