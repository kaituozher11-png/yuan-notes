import { useState } from 'react';
import { routeReminders, savePreference } from './assistantLearning';

const names = {
  search:'查找资料', read_page:'阅读原文页', read_pages:'批量阅读', read_visual:'查看原图',
  inspect_controls:'查看编辑工具',use_control:'操作编辑器',browse_library:'筛选资料库',open_document:'打开资料',
  annotate_source:'写便利贴',mark_source:'标记原文',locate_source:'定位原文',edit_markup:'调整标记',read_markup:'查看标记',update_markup:'保存标记',
  create_folder:'建文件夹',update_folder:'修改文件夹',delete_folder:'删除文件夹',update_document:'整理资料',
  read_note:'读取笔记',create_note:'创建笔记',append_content:'追加内容',update_note:'修改笔记',update_block:'修改内容块',
  reorder_blocks:'调整内容顺序',duplicate_note:'复制笔记',reorder_notes:'调整笔记顺序',configure_mindmap:'设置导图',
  edit_mindmap:'编辑导图',export_mindmap:'导出导图',link_source:'关联原文',generate_notes:'逐页生成笔记',
  preview_generation:'预览笔记',commit_generation:'保存笔记版本',create_template:'创建模板',update_template:'修改模板',
  delete_template:'删除模板',export_notes:'导出笔记',backup:'备份',copy_text:'复制文字',configure_view:'调整阅读界面',
};
const stepLabel = step => names[step] || step;

export default function AssistantLearningPanel({profile,change,back}) {
  const [draft,setDraft]=useState(''), [editing,setEditing]=useState(null), [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  async function update(edit) {
    setError(''); setBusy(true);
    try { await change(edit); return true; }
    catch (err) { setError(err.message); return false; }
    finally { setBusy(false); }
  }
  async function save(event) {
    event.preventDefault();
    if (await update(p=>savePreference(p,draft,editing))) {setDraft('');setEditing(null);}
  }
  return <section className="assistant-learning" aria-label="助手学习记录">
    <button type="button" className="text-button" onClick={back}>返回对话</button>
    <h2>学习记录</h2>
    <label><input type="checkbox" checked={profile.enabled} disabled={busy} onChange={e=>{const enabled=e.target.checked;update(p=>({...p,enabled}));}}/> 自动学习并参考经验</label>
    <p>记录保存在此设备的当前账号。开启后，助手会将偏好和相关做法提供给你选择的模型。</p>
    <h3>长期偏好</h3>
    <form onSubmit={save}>
      <textarea aria-label="长期偏好" placeholder="例如：论文中的公式按原编号分行，保留上下标。" maxLength={240} value={draft} onChange={e=>setDraft(e.target.value)}/>
      <button className="secondary-button" disabled={busy || !draft.trim()}>{editing?'保存修改':'保存偏好'}</button>
      {editing && <button type="button" className="text-button" onClick={()=>{setEditing(null);setDraft('');}}>取消编辑</button>}
    </form>
    {error && <p role="alert">{error}</p>}
    <ul>{profile.preferences.map(item=><li key={item.id}><span>{item.text}</span><div>
      <button type="button" disabled={busy} onClick={()=>{setEditing(item.id);setDraft(item.text);}}>编辑</button>
      <button type="button" disabled={busy} onClick={async()=>{if(await update(p=>({...p,preferences:p.preferences.filter(x=>x.id!==item.id)})) && editing===item.id){setEditing(null);setDraft('');}}}>删除偏好</button>
    </div></li>)}</ul>
    <h3>任务经验</h3>
    {!profile.routes.length && <p>完成一次笔记任务后，可以在这里查看助手学到的做法。</p>}
    <ul>{profile.routes.map(item=><li key={item.id}>
      <strong>{item.steps.map(stepLabel).join(' → ')}</strong>
      <p>{[...item.tags,'成功 '+item.wins+' 次',...(item.failures?['未完成 '+item.failures+' 次']:[])].join(' · ')}</p>
      {routeReminders(item).map(line=><p key={line}>{line}</p>)}
      {item.recoveries?.map((r,i)=><p key={i}>重试前先{r.via.map(stepLabel).join('、')}，随后成功{stepLabel(r.retry)}。</p>)}
      <div><select aria-label="经验使用方式" disabled={busy} value={item.rating} onChange={e=>{const rating=e.target.value;update(p=>({...p,routes:p.routes.map(r=>r.id===item.id?{...r,rating}:r)}));}}>
        <option value="normal">按相关性参考</option><option value="prefer">优先参考</option><option value="ignore">不再参考</option>
      </select><button type="button" disabled={busy} onClick={()=>update(p=>({...p,routes:p.routes.filter(r=>r.id!==item.id)}))}>删除经验</button></div>
    </li>)}</ul>
  </section>;
}
