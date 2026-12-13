import { useEffect, useRef, useState } from 'react';
import { Bot, Send, Square, X, Paperclip, Plus, Check, LoaderCircle, Download } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import remarkGfm from 'remark-gfm';
import rehypeKatex from 'rehype-katex';
import { api, json } from './api';
import { assistantContext } from './assistantTools';
import { runAssistantTask } from './assistantRunner';
import { editorControls } from './assistantControls';
import AssistantLearningPanel from './AssistantLearningPanel';
import { accessLearning, learnExperience, learningContext, newLearning, savePreference, taskExperience } from './assistantLearning';
import { localSourceCommand } from './assistantSource';
import { openAssistantPdf } from './assistantPdf';
import { modelOnline } from './offlineModel';
import { offlineBackup } from './offlineStore';
import { pastedImages, uploadNoteImage } from './noteImages';
import './assistant.css';

const examples = ['用荧光笔画出本文所有公式', '总结整篇资料，并添加一份复习笔记', '根据这篇论文制作思维导图', '在当前页放一张提醒复习的便利贴'];
const message = (type, text, extra = {}) => ({ id: crypto.randomUUID(), type, text, ...extra });

export default function AssistantPanel({ open, onClose, accountId, models, modelId, setModelId, model, apiKey, unlock, context, flush, reload, navigate, feature, view, externallyBusy, onRunningChange }) {
  const [events, setEvents] = useState([]);
  const [input, setInput] = useState('');
  const [scopeChoice,setScopeChoice] = useState(null);
  const hasSelection = !!(context.rect || context.rects?.length);
  const chosenScope = scopeChoice?.docId===context.docId ? scopeChoice.scope : 'document';
  const scope = chosenScope==='selection' && !hasSelection ? 'document' : chosenScope;
  const [running, setRunning] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pending, setPending] = useState(null);
  const permissionKey = 'yingxing.assistant.permission.' + (accountId || 'local');
  const [permission, setPermission] = useState(() => {
    try { return localStorage.getItem(permissionKey) === 'full' ? 'full' : 'manual'; }
    catch { return 'manual'; }
  });
  const currentPermission = useRef(permission);
  const [attachments, setAttachments] = useState([]);
  const [phrase, setPhrase] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState('');
  const [canResume, setCanResume] = useState(false);
  const [learning,setLearning]=useState(newLearning);
  const [learningOpen,setLearningOpen]=useState(false);
  const controls = useRef(null);
  if (!controls.current) controls.current = editorControls();
  const suspended = useRef(null);
  const controller = useRef(null);
  const confirmation = useRef(null);
  const memory = useRef([]);
  const images = useRef(new Map());
  const noteHistory = useRef(new Map());
  const previews = useRef(new Map());
  const latest = useRef(null);
  latest.current = { context, model, models, apiKey, reload, navigate, feature, view };
  const end = useRef(null);
  const attachmentInput = useRef(null);
  const active = useRef(false);
  const attachmentBusy = useRef(false);
  const hasImage = attachments.some(item => item.type === 'image');
  const answeringQuestion = canResume && !!suspended.current?.state?.waiting?.question;

  async function updateLearning(change) {
    const profile=await accessLearning(accountId,change);
    setLearning(profile);
    return profile;
  }
  async function openLearning() {
    try { await updateLearning(); setLearningOpen(true); }
    catch { setError('无法读取本机学习记录，请检查设备存储。'); }
  }

  function emit(event) {
    setEvents(old => event.id && old.some(item => item.id === event.id)
      ? old.map(item => item.id === event.id ? event : item)
      : [...old, event.id ? event : message(event.type, event.text, event)]);
  }
  function stop() { controller.current?.abort(); confirmation.current?.(false); confirmation.current = null; setPending(null); }
  useEffect(() => () => { controller.current?.abort(); confirmation.current?.(false); }, []);
  useEffect(() => { if (open) end.current?.scrollIntoView({ block: 'nearest' }); }, [events, pending, open]);

  function publicData(data) {
    function visit(value) {
      if (typeof value === 'string' && value.startsWith('data:image/')) {
        for (const [id, source] of images.current) if (source === value) return id;
        const id = `image:${crypto.randomUUID()}`; images.current.set(id, value); return id;
      }
      if (Array.isArray(value)) return value.map(visit);
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
      return value;
    }
    return visit(data);
  }
  function decide(value) {
    const resolve = confirmation.current; confirmation.current = null; setPending(null); resolve?.(value);
  }
  function changePermission(value) {
    const next = value === 'full' ? 'full' : 'manual';
    currentPermission.current = next;
    setPermission(next);
    try { localStorage.setItem(permissionKey, next); }
    catch { setError('权限已切换，本设备未能保存这项设置。'); }
    if (next === 'full' && confirmation.current) decide(true);
  }
  async function send(event, resuming = false) {
    event.preventDefault();
    if (active.current || attachmentBusy.current || externallyBusy) return;
    const answering = answeringQuestion;
    const answer = answering ? input.trim() : '';
    if (answering && !answer) return setError('请填写对助手问题的回答');
    resuming = resuming || answering;
    const command = resuming ? suspended.current?.command : input.trim() || (hasImage ? '请读取我发送的图片，并说明图中的主要内容。' : '');
    if (!command || command.length > 4000) return setError('请输入1到4000字的指令');
    const remember=!resuming && !attachments.length && command.match(/^记住[：:]\s*([\s\S]+)$/);
    if (remember) {
      active.current=true;
      try {
        const profile=await updateLearning(p=>savePreference(p,remember[1]));
        setInput('');setError('');emit(message('user',command));
        emit(message('learning',profile.enabled?'已保存长期偏好。':'偏好已保存，开启学习后生效。'));
      } catch (err) {setError(err.message);}
      finally {active.current=false;}
      return;
    }
    const taskContext = resuming ? {...suspended.current.context} : { ...context, scope };
    function followNavigation(args) {
      const next = args.doc;
      if (!next) return;
      const previousPage = taskContext.page;
      const changed = next.id !== taskContext.docId || args.page !== previousPage;
      Object.assign(taskContext,{docId:next.id,docName:next.name,pages:next.pages,page:args.page,noteId:args.noteId || null});
      if (changed) Object.assign(taskContext,{selection:'',rect:null,rects:[],scope:'document'});
    }
    const currentAttachments = resuming ? suspended.current.attachments : [...attachments];
    const usePlanner = !!(model && apiKey && modelOnline());
    const local = !currentAttachments.length && localSourceCommand(command,taskContext);
    if (!local && !modelOnline()) return setError('智能助手需要联网，请联网后重试');
    if (!local && (!model || !apiKey)) return setError('请先选择并解锁一个模型连接');
    if (currentAttachments.some(item => item.type === 'image') && !model?.vision) return setError('请切换到支持图片的模型，并在模型设置中启用图片处理。');
    active.current = true; setRunning(true); onRunningChange?.(true); setError(''); setInput('');
    const abort = new AbortController(); controller.current = abort;
    const progressId = crypto.randomUUID();
    const selected = model && { endpoint: model.endpoint, model: model.model, key: apiKey, vision: model.vision };
    const resumeState = resuming ? suspended.current.state : null;
    setAttachments([]); setCanResume(false);
    if (!resuming) suspended.current = { command, attachments: currentAttachments, context:taskContext, state: null };
    if (answering) emit(message('user',answer));
    else if (resuming) emit(message('status', '从上次进度继续。'));
    else emit(message('user', command, { attachments: currentAttachments }));
    let profile;
    async function record(observations,outcome) {
      if (!profile?.enabled || abort.signal.aborted) return;
      const experience=taskExperience(command,observations,outcome);
      if (!experience) return;
      try {
        const saved=await updateLearning(p=>learnExperience(p,experience));
        if(saved.enabled) emit(message('learning',experience.success?'已记录这次做法。':'已记录下次可用的纠错提示。'));
      } catch { emit(message('status','本机学习记录保存失败。')); }
    }
    try {
      try { profile=await accessLearning(accountId); } catch { emit(message('status','本机学习记录暂不可用，本次任务继续执行。')); }
      await flush(); abort.signal.throwIfAborted();
      const result = await runAssistantTask({
        getPermission: () => currentPermission.current,
        state: resumeState, answer,
        onCheckpoint: state => { suspended.current = { command, attachments: currentAttachments, context:taskContext, state }; },
        history: [...memory.current.slice(-8), { role: 'user', content: command }],
        context: async () => ({
          ...publicData(assistantContext(await api('/state'), taskContext, currentAttachments)),
          modelSupportsImages:!!selected?.vision,
          operationApproval: currentPermission.current === 'full' ? '完全可访问，直接调用工具执行用户指令' : '人工审批，由软件在写入前显示确认框',
        }),
        ask: ({ history, context }) => {
          const learned=learningContext(profile,command,context.remainingSteps);
          // Preserve room for the actual document and task context on large libraries.
          if (learned && JSON.stringify({...context,personalLearning:learned}).length<=30000) context={...context,personalLearning:learned};
          return api('/assistant/turn', { ...json('POST', { ...selected, history, context, namedTools:true }), signal: abort.signal });
        },
        env: {
          api, signal: abort.signal, model: selected, images: images.current, previews: previews.current, publicData, beforeStep: flush,
          controls:controls.current,
          preferences:profile?.enabled ? profile.preferences.map(p=>p.text) : [],
          imageData:async source=>{
            const response=await fetch(source,{signal:abort.signal});
            if (!response.ok) throw new Error('未能载入笔记图片');
            const blob=await response.blob();
            return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob);});
          },
          connections:()=>latest.current.models.map(({id,name,model,vision})=>({id,name,model,vision,selected:id===latest.current.model?.id})),
          current:taskContext, openPdf:openAssistantPdf, usePlanner, hasAttachments:!!currentAttachments.length, view: args => latest.current.view(args),
          copy: text => emit(message('copy', text)),
          recordNoteHistory: (before, after) => {
            const history = noteHistory.current.get(before.id) || { past: [], future: [] };
            history.past.push({ before, after }); history.future = []; noteHistory.current.set(before.id, history);
          },
          navigate: args => { latest.current.navigate(args); followNavigation(args); }, feature: async args => {
            const history = noteHistory.current.get(args.noteId || latest.current.context.noteId);
            if (['undo', 'redo'].includes(args.feature) && history) {
              const source = args.feature === 'undo' ? history.past : history.future;
              const target = args.feature === 'undo' ? history.future : history.past;
              const entry = source.at(-1);
              if (entry) {
                const expected = args.feature === 'undo' ? entry.after : entry.before;
                const replacement = args.feature === 'undo' ? entry.before : entry.after;
                const current = (await api('/state')).notes.find(note => note.id === expected.id);
                const relevant = note => JSON.stringify([note?.title, note?.ai, note?.blocks, note?.links, note?.style, note?.deleted]);
                if (relevant(current) !== relevant(expected)) throw new Error('笔记之后又发生了修改，无法自动撤销，请先读取当前内容');
                const changes = Object.fromEntries(['title', 'ai', 'blocks', 'links', 'style', 'deleted'].filter(field => field in replacement).map(field => [field, replacement[field]]));
                await api(`/notes/${expected.id}`, json('PUT', changes));
                source.pop(); target.push(entry);
                return { ok: true, message: args.feature === 'undo' ? '已撤销助手对笔记的上一次修改' : '已重做助手对笔记的上一次修改' };
              }
            }
            const result = await latest.current.feature(args);
            if (args.doc) followNavigation(args);
            return result;
          },
          download: (kind, doc, options) => emit(message('download', kind === 'notes' ? `下载《${doc.name}》的笔记` : kind === 'mindmap' ? `下载思维导图（${options.format.toUpperCase()}）` : '下载资料库备份', { kind, doc, options })),
          progress: text => emit({id:progressId,type:'status',text}),
        },
        confirm: value => new Promise(resolve => { confirmation.current = resolve; setPending(value); }),
        emit,
        refresh: () => latest.current.reload(),
      });
      memory.current.push({ role: 'user', content: command }, { role: 'assistant', content: JSON.stringify({ reply: result.reply, executed: result.observations.map(item => ({ tool: item.tool, ok: item.ok, ...(item.ok ? {} : { error: item.error }) })) }) });
      if (result.paused) setCanResume(true);
      else {
        suspended.current = null;
        if (!result.cancelled) await record(result.observations,'completed');
      }
    } catch (failure) {
      const text = abort.signal.aborted ? '已停止。已完成的操作保留；尚未执行的步骤已取消。' : failure.message;
      emit(message('error', text));
      if (!abort.signal.aborted) await record(suspended.current?.state?.observations?.slice(resumeState?.observations?.length || 0),'failed');
      setCanResume(!!suspended.current?.state);
      memory.current.push({ role: 'user', content: command }, { role: 'assistant', content: text + '。如需继续，请先查找并检查当前资料状态，不要重复写入。' });
      await latest.current.reload().catch(() => {});
    } finally {
      active.current = false; setRunning(false); onRunningChange?.(false); setPending(null); controller.current = null; confirmation.current = null;
    }
  }
  async function addAttachments(files, pasted = false) {
    if (!files.length || active.current || attachmentBusy.current || externallyBusy) return;
    attachmentBusy.current = true;
    setUploading(true); setError('');
    try {
      await flush();
      const added = [];
      for (const [index, file] of files.entries()) {
        const name = pasted ? `剪贴板图片${files.length > 1 ? ` ${index + 1}` : ''}` : file.name;
        try {
          if (file.type.startsWith('image/')) {
            const { url } = await uploadNoteImage(file);
            const ref = url.startsWith('data:') ? `image:${crypto.randomUUID()}` : url;
            images.current.set(ref, url); added.push({ name, type: 'image', source: ref });
          } else {
            const form = new FormData(); form.append('file', file);
            const doc = await api('/docs', { method: 'POST', body: form });
            added.push({ name: file.name, type: 'document', docId: doc.id, pages: doc.pages });
          }
        } catch (failure) { emit(message('error', `${name}：${failure.message}`)); }
      }
      setAttachments(old => [...old, ...added].slice(-20));
      if (added.some(item => item.type === 'document')) await reload();
    } catch (failure) { setError(failure.message); }
    finally { attachmentBusy.current = false; setUploading(false); }
  }
  function uploadFiles(event) {
    const files = Array.from(event.target.files);
    event.target.value = '';
    void addAttachments(files);
  }
  function pasteAttachments(event) {
    const files = pastedImages(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    void addAttachments(files, true);
  }
  async function download(item) {
    try {
      await flush();
      if (item.kind === 'notes') {
        const { exportDocument } = await import('./export');
        const state = await api('/state');
        const doc = state.docs.find(doc => doc.id === item.doc.id && !doc.deleted);
        if (!doc) throw new Error('资料不存在或已移入回收站');
        await exportDocument(doc, state.notes.filter(note => !note.deleted));
      } else if (item.kind === 'mindmap') {
        const state = await api('/state');
        const note = state.notes.find(note => note.id === item.options.noteId && !note.deleted);
        if (!note || !state.docs.some(doc => doc.id === note.docId && !doc.deleted)) throw new Error('笔记不存在或已移入回收站');
        const block = note.blocks.find(block => block.id === item.options.blockId && block.type === 'mindmap');
        if (!block) throw new Error('导图区块已不存在');
        const { exportMindMap } = await import('./mindMapExport'); await exportMindMap(block, item.options.format);
      } else if (window.YuanOfflineApp) await offlineBackup();
      else { const link = document.createElement('a'); link.href = '/api/backup'; link.download = ''; link.click(); }
    } catch (failure) { setError(failure.message); }
  }
  return <aside hidden={!open} className="assistant-panel" role="dialog" aria-label="智能助手">
    <header className="assistant-header"><div><Bot size={22}/><strong>智能助手</strong></div><div>
      <button type="button" aria-pressed={learningOpen} disabled={running || uploading} onClick={()=>learningOpen?setLearningOpen(false):openLearning()}>学习记录</button>
      <button type="button" title="新建对话" aria-label="新建对话" disabled={running || uploading} onClick={() => { setLearningOpen(false); setEvents([]); memory.current = []; images.current.clear(); setAttachments([]); setError(''); suspended.current = null; setCanResume(false); }}><Plus size={19}/></button>
      <button type="button" title="关闭智能助手" aria-label="关闭智能助手" onClick={() => { stop(); onClose(); }}><X size={19}/></button>
    </div></header>
    {learningOpen ? <AssistantLearningPanel profile={learning} change={updateLearning} back={()=>setLearningOpen(false)}/> : <>
    <div className="assistant-model">
      <label htmlFor="assistant-model">使用模型</label>
      <select id="assistant-model" value={modelId || model?.id || ''} disabled={running || uploading} onChange={event => setModelId(event.target.value)}>
        {!models.length && <option value="">尚未配置模型</option>}
        {models.map(item => <option key={item.id} value={item.id}>{item.name} · {item.model}</option>)}
      </select>
      {model && !apiKey && <form className="assistant-unlock" onSubmit={async event => { event.preventDefault(); setUnlocking(true); setError(''); try { await unlock(phrase); setPhrase(''); } catch (failure) { setError(failure.message); } finally { setUnlocking(false); } }}>
        <input type="password" aria-label="助手模型保护口令" placeholder="输入保护口令解锁" value={phrase} onChange={event => setPhrase(event.target.value)} autoComplete="off" disabled={running || unlocking}/>
        <button className="secondary-button" disabled={!phrase || running || unlocking}>解锁</button>
      </form>}
      {!model && <button type="button" className="text-button" onClick={() => feature({ feature: 'models' })}>添加模型连接</button>}
      <p><label htmlFor="assistant-permission">助手权限</label><select id="assistant-permission" value={permission} onChange={event => changePermission(event.target.value)}>
        <option value="manual">人工审批</option><option value="full">完全可访问</option>
      </select></p>
      {context.docName ? <>
        <p><label htmlFor="assistant-scope">资料范围</label><select id="assistant-scope" disabled={running} value={scope} onChange={e=>setScopeChoice({docId:context.docId,scope:e.target.value})}>
          <option value="document">整篇资料（共 {context.pages} 页）</option><option value="page">当前页（第 {context.page} 页）</option>
          <option value="selection" disabled={!hasSelection}>当前选区</option>
        </select></p><p>{context.docName}</p>
      </> : <p>可操作整个资料库，也可先打开一份资料。</p>}
    </div>
    <div className="assistant-conversation" aria-live="polite" aria-busy={running}>
      {!events.length && <div className="assistant-welcome"><Bot size={36}/><h2>说出你想完成的事</h2><p>我会查找资料、阅读原文并调用笔记功能，逐步告诉你执行结果。</p><div className="assistant-examples">{examples.map(text => <button type="button" key={text} onClick={() => setInput(text)}>{text}</button>)}</div><p className="assistant-privacy">指令、资料目录和任务中读取的正文会发送给所选模型。API 密钥仅用于连接该服务商，不加入对话。</p></div>}
      {events.map(item => item.type === 'action' ? <div className={`assistant-action ${item.status}`} key={item.id}>
        <span>{item.status === 'running' ? <LoaderCircle size={15}/> : item.status === 'done' ? <Check size={15}/> : <X size={15}/>} {item.text} · {item.status === 'running' ? '执行中' : item.status === 'done' ? '已执行' : item.status === 'partial' ? '部分完成' : item.status === 'stopped' ? '已停止' : '未完成'}</span>
        {item.detail && <details><summary>查看结果</summary><pre>{typeof item.detail === 'string' ? item.detail : JSON.stringify(item.detail, null, 2)}</pre></details>}
      </div> : item.type==='learning' ? <button className="text-button" type="button" key={item.id} disabled={running} onClick={openLearning}>{item.text} 查看学习记录</button> : item.type === 'download' ? <button className="secondary-button assistant-download" type="button" key={item.id} onClick={() => download(item)} disabled={running}><Download size={16}/>{item.text}</button>
        : item.type === 'copy' ? <button className="secondary-button assistant-download" type="button" key={item.id} onClick={async () => { try { await navigator.clipboard.writeText(item.text); emit(message('status', '已复制文字')); } catch { setError('复制失败，请检查剪贴板权限'); } }}>复制文字</button>
        : <div key={item.id} className={`assistant-message ${item.type}`}><small>{item.type === 'user' ? '你' : item.type === 'assistant' ? '智能助手' : item.type === 'error' ? '提示' : '进度'}</small>
          <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]}>{item.text}</ReactMarkdown>
          {item.attachments?.map(attachment => <span className="assistant-attachment" key={attachment.source || attachment.docId}>{attachment.name}</span>)}
        </div>)}
      {pending && <div className="assistant-confirm" role="alertdialog" aria-label="确认助手操作"><strong>请确认这项操作</strong><p>{pending.label}</p><details open={!!pending.comparison}><summary>查看将修改的内容</summary><pre>{JSON.stringify(pending.comparison || pending.tool.args, null, 2)}</pre></details><p>切换到“完全可访问”会执行此操作，并自动继续后续步骤。</p><div><button type="button" className="secondary-button" onClick={() => decide(false)}>取消本次任务</button><button type="button" className="primary-button" onClick={() => decide(true)}>确认执行</button></div></div>}
      {running && !pending && <p className="assistant-thinking" role="status">正在处理，可随时停止…</p>}
      <div ref={end}/>
    </div>
    <form className="assistant-composer" onSubmit={send}>
      {!!attachments.length && <div className="assistant-attachments">{attachments.map((item, index) => <span className="assistant-attachment" key={item.source || item.docId}>{item.type === 'image' && <img className="assistant-attachment-preview" src={images.current.get(item.source)} alt=""/>}{item.name}<button type="button" aria-label={`移除附件${item.name}`} onClick={() => setAttachments(old => old.filter((_, position) => position !== index))}><X size={12}/></button></span>)}</div>}
      {error && <p className="assistant-error" role="alert">{error}</p>}
      {canResume && !running && (suspended.current?.state?.waiting?.question ? <p>在下方回答，助手会接着执行。</p> : <button className="secondary-button" type="button" disabled={uploading || externallyBusy} onClick={event => send(event, true)}>继续任务</button>)}
      <label className="sr-only" htmlFor="assistant-command">给智能助手的指令</label>
      <textarea id="assistant-command" value={input} maxLength={4000} disabled={running} placeholder="输入指令，或直接粘贴图片" onPaste={pasteAttachments} onChange={event => setInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form.requestSubmit(); } }}/>
      <div className="assistant-composer-actions"><button className="secondary-button" type="button" disabled={running || uploading || externallyBusy} onClick={() => attachmentInput.current?.click()}><Paperclip size={16}/>{uploading ? '正在导入…' : '添加图片 / 导入资料'}</button>
        <input ref={attachmentInput} type="file" multiple hidden accept={window.YuanOfflineApp ? '.pdf,image/png,image/jpeg,image/gif,image/webp' : '.pdf,.doc,.docx,.ppt,.pptx,image/png,image/jpeg,image/gif,image/webp'} onChange={uploadFiles}/>
        {running ? <button className="secondary-button" type="button" onClick={stop}><Square size={15}/>停止</button> : <button className="primary-button" disabled={(!input.trim() && (!hasImage || answeringQuestion)) || uploading || externallyBusy} type="submit"><Send size={15}/>发送</button>}
      </div>
    </form></>}
  </aside>;
}
