// Work in the unrotated crop box to preserve column order. Convert to the
// reader's displayed viewport only after locating each target.
const clamp = n => Math.max(0, Math.min(1, n));
const operator = /[=≈≠≡∝≤≥±×÷∑∏∫√∈∉⊆→∞^_∂∇\uF03D\uF0B3\uF0A3\uF0CE\uF0E5\uF0F2]/u;
const equationNumber = /^[（(]\s*(\d+(?:[.-]\d+)*[a-z]?)\s*[)）][.,]?$/i;
const prose = text => !operator.test(text) && /[\u3400-\u9fff]|[a-z]{4,}/i.test(text.replace(/\b(?:sqrt|lim|sin|cos|tan|exp|log|det|max|min|arg|diag|rank|frac|mathrm)\b/gi, ''));
const stopWord = /^(?:the|is|of|in|to|as|and|for|if|at|by|we|are|was|on|or|an|be|it|can|let|due|ray)$/i;
const compact = text => text.normalize('NFKC').toLowerCase().replace(/\s/g, '');

function bounds(runs) {
  return { left: Math.min(...runs.map(r => r.left)), right: Math.max(...runs.map(r => r.right)),
    top: Math.min(...runs.map(r => r.top)), bottom: Math.max(...runs.map(r => r.bottom)) };
}

function makeRows(runs) {
  const rows = [];
  for (const run of runs.sort((a,b) => a.y - b.y || a.left - b.left)) {
    let row = rows.at(-1);
    if (!row || run.y - row.y > Math.max(2, run.height * .27)) {
      row = { y: run.y, runs: [] }; rows.push(row);
    }
    row.runs.push(run);
  }
  for (const row of rows) row.runs.sort((a,b) => a.left - b.left);
  return rows;
}

function pieces(run) {
  // Some PDFs keep a whole sentence and its inline equation in one text item.
  return [...run.text.matchAll(/[\u3400-\u9fff]+|[^\s\u3400-\u9fff]+/gu)].map(m => ({
    ...run, text: m[0], left: run.left + (run.right-run.left)*m.index/run.text.length,
    right: run.left + (run.right-run.left)*(m.index+m[0].length)/run.text.length,
  }));
}

function formulaTargets(rows, left, right) {
  const targets = [];
  let display = [];
  const flush = () => {
    if (display.length) {
      const runs = display.flat();
      const text = runs.map(r => r.text).join(' ');
      if (operator.test(text) || /[a-zα-ω]\s*[+\-*/]\s*[a-z\dα-ω]/i.test(text) ||
          runs.some(r => equationNumber.test(r.text) && r.left > left + (right-left)*.7) && runs.length > 2) {
        targets.push({ text, box: bounds(runs), number: runs.map(r => r.text.match(equationNumber)?.[1]).filter(Boolean).at(-1) });
      }
    }
    display = [];
  };
  for (const row of rows) {
    const all = row.runs;
    const tokens = all.flatMap(pieces);
    if (!tokens.some(r => prose(r.text))) {
      // A numbered equation starts a new display when the prior display
      // already had its own number, including tightly spaced aligned systems.
      const last = display.at(-1);
      const label = all.some(r => equationNumber.test(r.text) && r.left > left+(right-left)*.7);
      if (last && (row.y-last[0].y > Math.max(12, last[0].height*1.6) ||
          label && display.flat().some(r => equationNumber.test(r.text) && r.left > left+(right-left)*.7))) flush();
      display.push(all);
      continue;
    }
    flush();
    let math = [];
    function finishInline() {
      const text = math.map(r => r.text).join(' ');
      if (operator.test(text) && /[\p{L}\d\uE000-\uF8FF]/u.test(text)) targets.push({ text, box: bounds(math) });
      math = [];
    }
    for (const r of tokens) {
      if (prose(r.text) || stopWord.test(r.text)) { finishInline(); continue; }
      if (math.length && r.left-math.at(-1).right > Math.max(10,r.height*1.8)) finishInline();
      math.push(r);
    }
    finishInline();
  }
  flush();
  return targets;
}

function quoteTargets(rows, quote) {
  const needle = compact(quote);
  if (!needle) return [];
  const positions = [];
  let text = '';
  for (const [line,row] of rows.entries()) for (const run of row.runs) {
    for (let i=0; i<run.text.length; i++) for (const char of compact(run.text[i])) {
      text += char;
      positions.push({ run, i, line });
    }
  }
  // Poppler may join a wrapped word while PDF.js retains the printed hyphen.
  // Only elide a hyphen between letters at an actual line break.
  let offsets;
  if (!text.includes(needle)) {
    offsets = [];
    for (let i=0; i<text.length; i++) {
      if (text[i] === '-' && positions[i+1]?.line > positions[i].line &&
          /\p{L}/u.test(text[i-1] || '') && /\p{L}/u.test(text[i+1] || '')) continue;
      offsets.push(i);
    }
    text = offsets.map(i => text[i]).join('');
  }
  const found = [];
  for (let start=text.indexOf(needle); start>=0; start=text.indexOf(needle,start+needle.length)) {
    const parts = [];
    const first = offsets ? offsets[start] : start;
    const last = offsets ? offsets[start+needle.length-1] : start+needle.length-1;
    for (const { run,i,line } of positions.slice(first,last+1)) {
      const w = (run.right-run.left)/run.text.length;
      const r = { ...run, left: run.left+w*i, right: run.left+w*(i+1) };
      if (parts.at(-1)?.line !== line) parts.push({ line, runs: [] });
      parts.at(-1).runs.push(r);
    }
    found.push({ text:quote, boxes:parts.map(p=>bounds(p.runs)) });
  }
  return found;
}

// Proofs often number both margins. Require a sequence on distinct lines
// so isolated numbers (including measurements in the text) stay searchable.
function proofLineNumbers(column, width) {
  const groups = new Map();
  for (const run of column) {
    if (!/^\d+$/.test(run.text) || !(run.right < width*.07 || run.left > width*.93)) continue;
    for (const edge of ['left', 'right']) {
      const key = edge + Math.round(run[edge]/3);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(run);
    }
  }
  const numbers = new Set();
  for (const group of groups.values()) {
    let sequence = [];
    for (const run of group.sort((a,b) => a.y-b.y)) {
      const last = sequence.at(-1);
      if (last && (run.y <= last.y || Number(run.text) !== Number(last.text)+1)) {
        if (sequence.length >= 4) sequence.forEach(r => numbers.add(r));
        sequence = [];
      }
      sequence.push(run);
    }
    if (sequence.length >= 4) sequence.forEach(r => numbers.add(r));
  }
  return numbers;
}

export function locateSourceTargets(items, view, viewport, target, quote, withContext = false) {
  const [x0,y0,x1,y1] = view, width = x1-x0;
  const runs = items.filter(i=>i.str?.trim() && i.width>0 && i.height>0 && Math.abs(i.transform[1]) < Math.abs(i.transform[0])*.15).map(i=>{
    const x=i.transform[4]-x0, y=y1-i.transform[5], h=i.height;
    return { text:i.str.trimEnd(), left:x, right:x+i.width, y, height:h, top:y-h*.83, bottom:y+h*.19 };
  });
  const middle = width/2;
  const nearMidStart = runs.filter(r=>r.left>=middle && r.left<middle+width*.055);
  const nearMidEnd = runs.filter(r=>r.right<=middle && r.right>=middle-width*.075);
  const two = nearMidStart.length && nearMidEnd.length && runs.filter(r=>r.left<middle-3 && r.right>middle+3).length < Math.max(2, nearMidStart.length*.25);
  const columns = two ? [[0,middle],[middle,width]] : [[0,width]];
  function screenRect(b) {
    const [a,c] = viewport.convertToViewportPoint(x0+b.left,y1-b.top);
    const [d,e] = viewport.convertToViewportPoint(x0+b.right,y1-b.bottom);
    const x=clamp(Math.min(a,d)/viewport.width), y=clamp(Math.min(c,e)/viewport.height);
    return { x,y,width:clamp(Math.max(a,d)/viewport.width)-x,height:clamp(Math.max(c,e)/viewport.height)-y };
  }
  const targets = columns.flatMap(([left,right])=>{
    const column = runs.filter(r=>r.left>=left && r.left<right);
    const numbers = proofLineNumbers(column, width);
    const rows = makeRows(column.filter(r => !numbers.has(r)));
    return (target==='formulas' ? formulaTargets(rows,left,right) : quoteTargets(rows,quote)).map(t=>{
      const boxes=t.boxes || [t.box];
      const result={text:t.text,...(t.number?{number:t.number}:{}),rects:boxes.map(screenRect).filter(r=>r.width>0 && r.height>0)};
      if (withContext) {
        const near=rows.filter(row=>row.y>=boxes[0].top-65 && row.y<=boxes.at(-1).bottom+75);
        result.context=near.map(row=>row.runs.map(run=>run.text).join(' ')).join('\n').slice(0,2500);
      }
      return result;
    }).filter(t=>t.rects.length);
  });
  return { readable:runs.length>0, targets };
}
