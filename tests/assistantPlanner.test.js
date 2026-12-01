import assert from 'node:assert/strict';
import test from 'node:test';
import {runAssistantTask} from '../src/assistantRunner.js';
import {assistantTools,nativeAssistantTools,requestAssistantTurn} from '../src/assistantProtocol.js';
import {prepareAssistantTool} from '../src/assistantTools.js';
import {explainStickyBatch} from '../src/stickyExplanations.js';
import {appendMarkup} from '../server/markup.js';

const tool=(name,args)=>({reply:'',tool:{name,args}});
const done={reply:'已处理',tool:null};
function setup() {
  const doc={id:'d',name:'课件',pages:24,markup:{}};
  const library={docs:[doc],folders:[],notes:[],templates:[]};
  const events=[];
  let checkpoint;
  const env={current:{docId:'d',scope:'document',page:2},usePlanner:true,model:{model:'test',key:'fixture'},api:async(path,options)=>{
    if (path==='/state') return structuredClone(library);
    if (path.endsWith('/text')) return {text:'课程资料'};
    const data=JSON.parse(options.body);
    if (path.endsWith('/markup')) {
      const page=Number(path.split('/')[4]);const result=appendMarkup(doc.markup[page],data);
      doc.markup[page]=result.markup; return {added:result.added};
    }
    if(path==='/notes'){const note={...data,id:'n'+(library.notes.length+1)};library.notes.push(note);return note;}
    throw Error('unexpected route '+path);
  }};
  async function run(turns,extra={}) {
    return runAssistantTask({history:[{role:'user',content:'完成学习任务'}],env,context:async()=>({}),ask:async()=>{assert.ok(turns.length);return turns.shift();},emit:e=>events.push(e),refresh:async()=>{},confirm:async()=>true,onCheckpoint:s=>{checkpoint=s;},...extra});
  }
  return {env,library,doc,events,run,saved:()=>checkpoint};
}

test('公开给模型的操作和执行器一致，规划后可选择完整工具集，旧接口可回退',async()=>{
  assert.deepEqual(nativeAssistantTools.map(t=>t.function.name).sort(),[...Object.keys(assistantTools),'finish_task'].sort());
  const input={history:[{role:'user',content:'完成学习任务'}],context:{planning:true},namedTools:true};
  let calls=0;
  const result=await requestAssistantTurn(input,async o=>{
    if(++calls===1){assert.deepEqual(o.tools.map(t=>t.function.name).sort(),['plan_task','ask_user','finish_task'].sort());throw Error('400 unsupported tools');}
    return {message:{content:JSON.stringify(tool('search',{query:'课件'}))}};
  });
  assert.equal(result.tool.name,'search');assert.equal(calls,2);
  const normal=await requestAssistantTurn({...input,context:{}},async o=>{
    assert.ok(o.tools.some(t=>t.function.name==='annotate_source'));
    return {message:{tool_calls:[{function:{name:'finish_task',arguments:JSON.stringify({reply:'已完成'})}}]}};
  });
  assert.equal(normal.reply,'已完成');
});

test('问清页码后从原计划继续，拒绝提前结束、错误落点及丢弃未完成步骤',async()=>{
  const {run,saved,library}=setup();
  const steps=[{goal:'在第2页写复习笔记',tool:'create_note',args:{docId:'d',page:2}}];
  const paused=await run([tool('plan_task',{steps}),tool('ask_user',{question:'复习笔记叫什么？'})]);
  assert.equal(paused.needsAnswer,true);
  const result=await run([], {state:saved(),answer:'课堂小结',ask:(()=>{
    const turns=[done,tool('create_note',{docId:'d',page:1,title:'错误位置'}),tool('plan_task',{steps:[{goal:'找资料',tool:'search'}]}),tool('create_note',{docId:'d',page:2,title:'课堂小结'}),done];
    let first=true;
    return async ({history,context})=>{if(first){first=false;assert.equal(history.at(-1).content,'课堂小结');assert.deepEqual(context.remainingSteps,steps);}assert.ok(turns.length);return turns.shift();};
  })()});
  assert.equal(result.reply,done.reply);assert.deepEqual(library.notes.map(n=>[n.page,n.title]),[[2,'课堂小结']]);
  assert.equal(result.observations.filter(o=>!o.ok).length,2);
});

test('每项有新结果的长计划可以超过12步',async()=>{
  const {run}=setup();
  const reads=Array.from({length:22},(_,i)=>tool('read_page',{docId:'d',page:i+1}));
  const result=await run([...reads,done]);
  assert.equal(result.observations.filter(o=>o.ok).length,22);
});

test('批量解释容纳多行内容，编号不完整时逐项重试，不使用截断回应', async()=>{
  const items=[{text:'a=b',context:'定义'},{text:'x=y',context:'关系'}];
  const call=text=>({message:{content:text}});
  assert.deepEqual(await explainStickyBatch({items},async()=>call('【1】第一项\n补充条件\n【2】第二项')),['第一项\n补充条件','第二项']);
  let responses=[call('【2】顺序有误'),call('第一项'),call('第二项')];
  assert.deepEqual(await explainStickyBatch({items},async()=>responses.shift()),['第一项','第二项']);
  await assert.rejects(explainStickyBatch({items},async()=>({...call('半句话'),finish_reason:'length'})),/未返回/);
});

test('同页百余项含已有手动贴、失败后续做、每项有正文、重复提交不覆盖用户修改',async()=>{
  const {doc,env,run,saved}=setup();const existing={id:'personal',text:'我的贴',x:.1,y:.1,collapsed:false};
  doc.markup[1]={stickies:[existing],strokes:[]};
  const targets=Array.from({length:103},(_,i)=>({text:'f'+i,context:'上下文'+i,rects:[{x:.2+(i%2)*.45,y:.02+Math.floor(i/2)*.018,width:.2,height:.014}]}));
  env.openPdf=async()=>({locate:async()=>({readable:true,targets,width:612,height:792}),close:async()=>{}});
  const api=env.api;let generated=0,failed=false;
  env.api=async(path,o)=>{
    if(path!=='/assistant/explain')return api(path,o);
    if(generated===6&&!failed){failed=true;throw Error('暂时断线');}
    const items=JSON.parse(o.body).items;generated+=items.length;return items.map(i=>i.context);
  };
  const annotate=tool('annotate_source',{docId:'d',page:1,target:'formulas'});
  const partial=await run([annotate]);assert.equal(partial.paused,true);assert.equal(doc.markup[1].stickies.length,7);
  const result=await run([done],{state:saved()});assert.equal(result.reply,done.reply);
  const stickies=doc.markup[1].stickies;assert.equal(stickies.length,104);assert.equal(generated,103);assert.deepEqual(stickies[0],existing);
  for(const [i,s] of stickies.slice(1).entries()){assert.ok(s.collapsed&&s.text.includes('上下文'+i));assert.ok(s.x>=0&&s.x<=1&&s.y>=0&&s.y<=1);}
  stickies[1].text='自己修改的正文';
  const repeated=await run([annotate,done]);assert.equal(repeated.observations[0].result.existing,103);assert.equal(generated,103);assert.equal(stickies[1].text,'自己修改的正文');
});

test('资料库筛选、指定文件夹导入、翻页搜索及模型管理复用真实对象编号',async()=>{
  const {env,library}=setup();library.folders.push({id:'f',name:'资料'});
  env.feature=async args=>args; env.connections=()=>[{id:'m',model:'课件模型',name:'课程'}];
  const invoke=async(name,args)=>(await prepareAssistantTool({name,args},env)).run();
  assert.equal((await invoke('open_feature',{feature:'import',folderId:'f'})).folderId,'f');
  await assert.rejects(invoke('open_feature',{feature:'import',folderId:'missing'}),/不存在/);
  assert.equal((await invoke('browse_library',{folderId:'f',query:'微积分',filter:'mine'})).feature,'browse_library');
  assert.equal((await invoke('model_connection',{action:'list'}))[0].id,'m');
  await assert.rejects(invoke('model_connection',{action:'delete',id:'x'}),/不存在/);
  await assert.rejects(invoke('model_connection',{action:'list',key:'private'}),/不支持/);
  library.docs.push(...Array.from({length:65},(_,i)=>({id:'c'+i,name:'论文',pages:1})));
  assert.equal((await invoke('search',{query:'论文',offset:60})).documents.length,5);
});

test('扫描页与图片附件使用视觉模型解读，拒绝错误范围，关闭阅读资源',async()=>{
  const {env}=setup(); const {readVisualContent}=await import('../src/visualReading.js');
  const image='data:image/jpeg;base64,YWJj';let closed=0;
  env.openPdf=async()=>({crop:async(page,r)=>{assert.equal(page,3);assert.equal(r.width,.5);return image;},close:async()=>{closed++;}});
  env.images=new Map([['image:test',image]]);
  const api=env.api;env.api=(path,options)=>path!=='/assistant/visual'?api(path,options):readVisualContent(JSON.parse(options.body),async messages=>{
    assert.equal(messages[1].content[1].image_url.url,image);
    assert.equal(messages[1].content[0].text,'读表');
    return {message:{content:'表中有两列'}};
  });
  const invoke=async args=>(await prepareAssistantTool({name:'read_visual',args:{question:'读表',...args}},env)).run();
  const area={docId:'d',page:3,rect:{x:.1,y:.1,width:.5,height:.5}};
  await assert.rejects(invoke(area),/支持图片/);
  env.model.vision=true;
  assert.equal((await invoke(area)).page,3);assert.equal(closed,1);
  assert.equal((await invoke({source:'image:test'})).text,'表中有两列');
  await assert.rejects(invoke({...area,rect:{...area.rect,x:.9}}),/范围/);
  await assert.rejects(invoke({source:'https://example.org/img'}),/上传图片/);
  await assert.rejects(readVisualContent({image,question:'读表'},async()=>({finish_reason:'length',message:{content:'半行'}})),/完整/);
});

test('无结果的搜索即使更换关键词也会暂停供用户继续',async()=>{
  const {run,saved}=setup();const turns=Array.from({length:10},(_,i)=>tool('search',{query:'缺少资料'+i}));
  await assert.rejects(run(turns),/无新结果/);
  assert.equal(saved().observations.length,8);
});

test('整篇贴注与单页导图分别核对阅读范围，导图仅需读完其取材页',async()=>{
  const {run,library}=setup();
  const parts=[{type:'mindmap',nodes:[{id:'root',text:'课堂复习'}],edges:[]}];
  const plan=tool('plan_task',{steps:[{goal:'为第5页做导图',tool:'create_note',readPages:[5],args:{docId:'d',page:5}}]});
  const make=tool('create_note',{docId:'d',page:5,title:'复习',parts});
  const result=await run([plan,make,tool('read_page',{docId:'d',page:5}),make,done],{history:[{role:'user',content:'检查整篇的贴注，再为第5页做导图'}]});
  assert.equal(library.notes.length,1);assert.equal(library.notes[0].page,5);assert.match(result.observations[1].error,/5/);
});
