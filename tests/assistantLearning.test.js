import test from 'node:test';
import assert from 'node:assert/strict';
import { newLearning, taskExperience, learnExperience, learningContext, savePreference, generationWithPreferences } from '../src/assistantLearning.js';

const ok=(tool,result={id:'private-note-id'})=>({tool,ok:true,result});
const bad=(tool,error)=>({tool,ok:false,error});
const route=taskExperience('读论文写复习笔记',[
  ok('read_page',{text:'原文内容'}),ok('create_note')
],'completed');

test('任务经验按真实回执累积次数，保留动态恢复步骤，排除用户数据和错误原文',()=>{
  const observations=[bad('create_note','公式无法排版，私密片段'),ok('read_visual',{text:'私密片段'}),ok('create_note')];
  const learned=taskExperience('把私密片段整理成公式笔记',observations,'completed');
  assert.deepEqual(learned.recoveries,[{retry:'create_note',via:['read_visual']}]);
  let p=learnExperience(newLearning(),learned);p=learnExperience(p,learned);
  assert.equal(p.routes.length,1);assert.equal(p.routes[0].wins,2);
  assert.doesNotMatch(JSON.stringify(p),/私密片段|private-note-id/);
  const {experience}=learningContext(p,'核对公式');
  assert.deepEqual(experience[0].successfulTools,['read_visual','create_note']);
  assert.match(experience[0].reminders[0],/括号/);
  const smooth=taskExperience('写公式笔记',[ok('read_visual'),ok('create_note')],'completed');
  const repeated=learnExperience(p,smooth);
  assert.equal(repeated.routes.length,1);assert.equal(repeated.routes[0].wins,3);
  assert.deepEqual(repeated.routes[0].recoveries,learned.recoveries);
});

test('未命中、取消、手动交接和空白页不会被计为完成，已知失败只提示如何纠错',()=>{
  for(const last of [ok('annotate_source',{matched:0}),ok('read_page',{text:''}),ok('read_pages',{pages:[{text:''}]}),ok('use_control',{requiresUserInteraction:true})]){
    assert.equal(taskExperience('给公式贴注',[ok('read_note'),last],'completed'),null);
  }
  assert.equal(taskExperience('笔记',[ok('create_note')],'cancelled'),null);
  assert.equal(taskExperience('笔记',[ok('create_note'),bad('append_content','网络中断')],'failed'),null);
  assert.equal(taskExperience('笔记',[ok('model_connection',{key:'private'})],'completed'),null);
  const failed=taskExperience('检查公式',[bad('create_note','公式无法排版，假想密钥')],'failed');
  const p=learnExperience(newLearning(),failed);
  const reminder=learningContext(p,'公式').experience[0];
  assert.equal(p.routes[0].wins,0);assert.equal(p.routes[0].failures,1);
  assert.equal(reminder.successfulTools,undefined);assert.match(reminder.reminders[0],/公式/);
});

test('主题和计划工具匹配，低关联经验排除，优先和忽略生效，暂停阻止读取和学习',()=>{
  const map=taskExperience('制作导图',[ok('read_note'),ok('edit_mindmap')],'completed');
  let p=learnExperience(learnExperience(newLearning(),route),map);
  assert.equal(learningContext(p,'搜索文件夹'),null);
  assert.deepEqual(learningContext(p,'按照刚才说的整理', [{tool:'edit_mindmap'}]).experience[0].successfulTools,map.steps);
  p.routes.find(r=>r.id===route.id).rating='prefer';
  assert.deepEqual(learningContext(p,'笔记和导图').experience[0].successfulTools,route.steps);
  p.routes.find(r=>r.id===route.id).rating='ignore';
  assert.equal(learningContext(learnExperience(p,route),'复习笔记'),null);
  p={...p,enabled:false};
  assert.equal(learningContext(p,'导图'),null);assert.equal(learnExperience(p,map),p);
});

test('明确偏好去重、可改，拒绝密钥，逐页生成时完整保留用户本次要求',()=>{
  let p=savePreference(newLearning(),'按原编号分行');const id=p.preferences[0].id;
  assert.equal(savePreference(p,'按原编号分行').preferences.length,1);
  p=savePreference(p,'每式后解释符号',id);
  assert.deepEqual(p.preferences,[{id,text:'每式后解释符号'}]);
  assert.throws(()=>savePreference(p,'API key: fake-secret'),/密钥/);
  assert.throws(()=>savePreference(p,'新的偏好','missing'),/删除/);
  assert.deepEqual(learningContext(p,'any').preferences,['每式后解释符号']);
  const base='本次用英文写';const combined=generationWithPreferences(base,['优先使用中文']);
  assert.match(combined,/优先使用中文/);assert.ok(combined.endsWith(base));
  assert.equal(generationWithPreferences('长'.repeat(1000),['另一个要求']),'长'.repeat(1000));
});
