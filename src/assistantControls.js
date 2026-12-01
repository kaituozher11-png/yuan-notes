// Only application-owned editor controls can be referenced. Document content,
// assistant approvals, account settings and credential fields never enter this list.
const surface = '.mindmap, .rich-note-toolbar, .rich-image-toolbar, .rich-formula-toolbar, .note-title-row, .panel-toolbar, .source-markup-toolbar, .work-toolbar, .drawing, .formula-tools';
const selector = 'button, select, textarea, input, .mindmap-node[role="button"], .mindmap-edge[role="button"]';
const nameOf = el => (el.getAttribute('aria-label') || el.title || el.labels?.[0]?.firstChild?.textContent || el.placeholder || el.textContent || '').trim().slice(0,160);

function available(el) {
  return el.isConnected && el.closest(surface) && !el.closest('.assistant-panel, [contenteditable="true"], [hidden], [inert]') &&
    !['password','hidden','file'].includes(el.type) && el.getClientRects().length && getComputedStyle(el).visibility === 'visible' &&
    (!document.querySelector('.modal[aria-modal="true"]')) &&
    (!document.querySelector('.mindmap-fullscreen') || el.closest('.mindmap-fullscreen'));
}

export function editorControls() {
  const identities = new WeakMap(), references = new Map();
  let sequence = 0;
  const describe = el => {
    let id = identities.get(el);
    if (!id) { id = 'control-' + ++sequence; identities.set(el,id); }
    const name = nameOf(el);
    const group = el.closest(surface);
    references.set(id,{el,name,group});
    const item = {id,name,group:group.getAttribute('aria-label') || group.classList[0],disabled:!!el.disabled};
    if (el.matches('select')) item.options = Array.from(el.options, o=>({value:o.value,name:o.text}));
    if (el.matches('input,textarea,select')) {
      item.type = el.type;
      item.value = el.type === 'checkbox' ? el.checked : el.value.slice(0,300);
    } else item.type = 'button';
    if (el.hasAttribute('aria-pressed')) item.pressed = el.getAttribute('aria-pressed') === 'true';
    return item;
  };
  function inspect({query = '',offset = 0}) {
    for (const [id,{el}] of references) if (!el.isConnected) references.delete(id);
    const seen = new Set();
    for (const group of document.querySelectorAll(surface)) {
      for (const el of group.querySelectorAll(selector)) if (available(el) && nameOf(el).includes(query)) seen.add(el);
    }
    return {total:seen.size,controls:[...seen].slice(offset,offset+50).map(describe),
      outputs:Array.from(document.querySelectorAll('.mindmap output, .map-summary, .map-feedback, .rich-image-toolbar output')).filter(available).map(el=>el.textContent.slice(0,200))};
  }
  function lookup(id) {
    const ref = references.get(id);
    if (!ref || !available(ref.el) || ref.el.disabled || ref.name !== nameOf(ref.el) || ref.group !== ref.el.closest(surface)) throw new Error('控件已变化或不可用，请重新检查当前编辑界面');
    return ref;
  }
  async function activate({id,value}) {
    const {el,name} = lookup(id);
    if (el.hasAttribute('data-assistant-file')) return {requiresUserInteraction:true,message:'请在编辑器中点击“'+name+'”并选择本机文件，然后回到助手继续。'};
    if (el.matches('input:not([type=checkbox]),textarea,select')) {
      if (typeof value !== 'string' || value.length > (el.maxLength >= 0 ? el.maxLength : 4000)) throw new Error('请输入控件允许长度的文字');
      if (el.options && !Array.from(el.options).some(o=>o.value===value && !o.disabled)) throw new Error('该选项不存在');
      if (['range','number'].includes(el.type) && (!value.trim() || !Number.isFinite(Number(value)) || el.min && Number(value)<Number(el.min) || el.max && Number(value)>Number(el.max))) throw new Error('数值超出控件范围');
      if (el.type==='color' && !/^#[0-9a-f]{6}$/i.test(value)) throw new Error('颜色格式无效');
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
      el.dispatchEvent(new Event(el.matches('select') ? 'change' : 'input',{bubbles:true}));
    } else if (el.matches('.mindmap-node,.mindmap-edge')) {
      el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    } else if (el.type==='checkbox' && value!==undefined) {
      if (!['true','false'].includes(value)) throw new Error('复选框的值为true或false');
      if (el.checked !== (value==='true')) el.click();
    } else {
      if (value!==undefined) throw new Error('按钮无需填写数值');
      el.click();
    }
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    return {activated:name,control:available(el)?describe(el):null,outputs:inspect({query:name}).outputs,message:'请用界面状态或内容读取工具核对操作结果。'};
  }
  return {inspect,activate,label:id=>lookup(id).name};
}
