import katex from 'katex';

// Repair only a closing group that the parser identifies as extraneous.
// Never infer a missing operand, index, opening group or command.
export function renderNoteFormula(source, options = {}) {
  let latex = source;
  for (let repairs = 0; ; repairs++) {
    try {
      const html = katex.renderToString(latex, { ...options, throwOnError: true, trust: false });
      return { latex, html };
    } catch (error) {
      const at = error.position;
      if (repairs >= 8 || error.rawMessage !== "Expected 'EOF', got '}'" || latex[at] !== '}') throw error;
      latex = latex.slice(0, at) + latex.slice(at + 1);
    }
  }
}

export function assistantFormula(source) {
  try {
    if (!source.trim()) throw new Error('公式为空');
    const { latex } = renderNoteFormula(source);
    if (!latex.trim()) throw new Error('公式为空');
    return latex;
  } catch (error) {
    const at = error.position ?? 0;
    const fragment = source.slice(Math.max(0, at - 16), at + 32);
    throw new Error('公式无法排版，本次未写入。请核对原文并修正公式后重新提交。出错处：' +
      fragment + '（' + (error.rawMessage || error.message) + '）');
  }
}
