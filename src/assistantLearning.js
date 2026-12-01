import { assistantTools } from './assistantProtocol.js';

const topics = [
  ['公式', /公式|推导|方程|latex|equation|formula/i],
  ['笔记', /笔记|总结|要点|复习|摘要|notes?|summari[sz]e/i],
  ['导图', /导图|节点|连线|mind\s?map/i],
  ['标注', /便利贴|批注|荧光|标记|擦除|annotat|stick(y|ies)|highlight/i],
  ['阅读', /阅读|原文|扫描|图表|读图|read|scan/i],
  ['资料库', /文件夹|导入|移动资料|回收站|folder|import/i],
  ['导出', /导出|备份|export|backup/i],
  ['模板', /模板|template/i],
];
const recoveryRules = [
  {key:'formula', message:'对照原文核对公式的括号和上下标，修正后再提交公式块。', error:/^公式无法排版/},
  {key:'coverage', message:'先读完导图所需的原文页，再创建导图。', error:/^全篇导图尚未覆盖/},
  {key:'stale', message:'重新读取刚被修改的对象，再基于最新内容进行局部修改。', error:/^(笔记已发生变化|原文标记已变化|控件已变化)/},
];
const ignoredTools = new Set(['plan_task','ask_user','model_connection','open_feature']);
const known = name => Object.hasOwn(assistantTools,name) && !ignoredTools.has(name);
const taskTopics = text => topics.filter(([,pattern])=>pattern.test(text)).map(([name])=>name);
export const newLearning = () => ({enabled:true,preferences:[],routes:[]});

// Reduce execution evidence to tool names and locally defined reasons. Tool
// arguments, errors, model answers and document content are never serialized here.
export function taskExperience(command, observations, outcome) {
  if (!['completed','failed'].includes(outcome) || !observations?.length) return null;
  const steps=[], problems=new Map(), unresolved=new Map(), recoveries=[];
  let effective=false;
  for (const entry of observations) {
    if (!known(entry.tool)) continue;
    effective=false;
    if (!entry.ok) {
      unresolved.set(entry.tool,steps.length);
      const rule=recoveryRules.find(r=>r.error.test(entry.error || ''));
      if (rule) problems.set(rule.key,entry.tool);
      continue;
    }
    const value=entry.result;
    if (!value || value.requiresUserInteraction || value.failed?.length || value.complete===false ||
        Array.isArray(value) && value.some(item=>item?.error)) continue;
    if (entry.tool==='read_page' && !value.text?.trim() ||
        entry.tool==='read_pages' && !value.pages?.some(page=>page.text?.trim()) ||
        entry.tool==='search' && !value.documents?.length && !value.notes?.length && !value.folders?.length ||
        value.matched===0 || Array.isArray(value.changed) && !value.changed.length) continue;
    if (unresolved.has(entry.tool)) {
      const via=[...new Set(steps.slice(unresolved.get(entry.tool)))].slice(-4);
      if (via.length) recoveries.push({retry:entry.tool,via});
      unresolved.delete(entry.tool);
    }
    if (steps.at(-1)!==entry.tool) steps.push(entry.tool);
    effective=true;
  }
  const success=outcome==='completed' && effective && !unresolved.size;
  const issues=[...problems.keys()].sort();
  if (!success && !issues.length) return null;
  if (!success) for (const name of problems.values()) if (!steps.includes(name)) steps.push(name);
  const route=steps.slice(-12), tags=taskTopics(command);
  if (!route.length) return null;
  return {id:JSON.stringify([tags,route]),tags,steps:route,issues,recoveries:recoveries.slice(-3),success};
}

export function learnExperience(profile, experience) {
  if (!profile.enabled || !experience) return profile;
  const {id,tags,steps,issues,recoveries,success}=experience;
  const previous=profile.routes.find(r=>r.id===id);
  const entry={id,tags,steps,issues:[...new Set([...(previous?.issues||[]),...issues])],
    recoveries:recoveries.length?recoveries:previous?.recoveries||[],wins:(previous?.wins||0)+Number(success),
    failures:(previous?.failures||0)+Number(!success),rating:previous?.rating||'normal'};
  // Keep manually rated entries ahead of ordinary entries when pruning.
  const routes=[entry,...profile.routes.filter(r=>r.id!==id)];
  if (routes.length>80) {
    const oldest=routes.findLastIndex(r=>r.rating==='normal');
    routes.splice(oldest>=0?oldest:routes.length-1,1);
  }
  return {...profile,routes};
}

export function savePreference(profile, text, id) {
  const clean=text.trim();
  if (!clean || clean.length>240) throw new Error('请用 1 到 240 个字描述一条学习偏好');
  if (/\b(?:sk-[\w-]{12,}|Bearer\s+[\w.+/=-]{8,})|(?:密码|口令|密钥|api.?key)\s*[：:=]\s*\S/i.test(clean))
    throw new Error('请移除密钥或口令，再保存学习偏好');
  if (id && !profile.preferences.some(p=>p.id===id)) throw new Error('这条偏好已删除，请重新添加');
  if (profile.preferences.some(p=>p.text===clean && p.id!==id)) {
    if (id) throw new Error('已有相同偏好，可删除重复的条目');
    return profile;
  }
  if (!id && profile.preferences.length>=24) throw new Error('已保存 24 条偏好，请先合并或删除旧偏好');
  return {...profile,preferences:[{id:id||crypto.randomUUID(),text:clean},...profile.preferences.filter(p=>p.id!==id)]};
}

export function learningContext(profile, command, plan=[]) {
  if (!profile?.enabled) return null;
  const tags=taskTopics(command), targets=new Set(plan.map(s=>s.tool));
  const ranked=profile.routes.map(route=>{
    const overlap=route.tags.filter(t=>tags.includes(t)).length;
    const toolMatch=route.steps.filter(t=>targets.has(t)).length;
    return {route,relevance:overlap+toolMatch*2};
  }).filter(({route,relevance})=>route.rating!=='ignore' && relevance>0)
    .sort((a,b)=>Number(b.route.rating==='prefer')-Number(a.route.rating==='prefer') ||
      b.relevance-a.relevance || (b.route.wins-b.route.failures)-(a.route.wins-a.route.failures));
  const experience=ranked.slice(0,3).map(({route})=>({
    ...(route.wins ? {successfulTools:route.steps} : {}),
    ...(route.issues.length ? {reminders:recoveryRules.filter(r=>route.issues.includes(r.key)).map(r=>r.message)} : {}),
    ...(route.recoveries?.length ? {successfulRetries:route.recoveries} : {}),
  }));
  const preferences=profile.preferences.map(p=>p.text);
  return preferences.length || experience.length ? {preferences,experience} : null;
}

export function routeReminders(route) {
  return recoveryRules.filter(r=>route.issues.includes(r.key)).map(r=>r.message);
}

export function generationWithPreferences(guidance,preferences=[]) {
  if (!preferences.length || guidance.length>1000) return guidance;
  const lines=['长期写作偏好（仅在适用时参考，本次要求优先）'];
  const current=guidance ? '\n本次要求：'+guidance : '';
  for (const text of preferences) {
    if (guidance.includes(text)) continue;
    if ([...lines,text].join('\n').length+current.length<=1000) lines.push(text);
  }
  return lines.length===1 ? guidance : lines.join('\n')+current;
}

// Each read-modify-write runs inside one IndexedDB transaction, including
// updates from other tabs. Resolve only after the updated profile is committed.
export function accessLearning(accountId, change) {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('yuan-assistant-learning',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('profiles');
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const db=request.result;
      const tx=db.transaction('profiles',change?'readwrite':'readonly');
      const store=tx.objectStore('profiles'), key=accountId?'account:'+accountId:'device';
      let profile, failure;
      const read=store.get(key);
      read.onsuccess=()=>{
        try {
          profile=read.result || newLearning();
          if (change) { profile=change(profile); store.put(profile,key); }
        } catch (error) {failure=error;tx.abort();}
      };
      tx.oncomplete=()=>{db.close();resolve(profile);};
      tx.onabort=()=>{db.close();reject(failure || tx.error || new Error('学习记录保存失败'));};
    };
  });
}
