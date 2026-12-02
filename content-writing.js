(() => {
  if (globalThis.DuoSolverWriting) return;
  const normalize = (value) => DuoSolverShared.normalizeWhitespace(value);
  function read(target) {
    return DuoSolverDom.isNativeTextControl(target) ? target.value || ''
      : DuoSolverDom.isContentEditableControl(target) ? target.textContent || '' : '';
  }
  let writeDepth = 0;
  function write(target, value) {
    writeDepth += 1;
    try {
    if (!DuoSolverDom.isStrictWritableTarget(target)) return false;
    target.focus({ preventScroll: true });
    const allowed = target.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: value }));
    if (!allowed) return false;
    if (DuoSolverDom.isNativeTextControl(target)) {
      const prototype = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      if (!setter) return false;
      setter.call(target, value);
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(target);
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand?.('insertText', false, value)) target.textContent = value;
    }
    target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
    return normalize(read(target)) === normalize(value);
    } finally { writeDepth -= 1; }
  }
  async function fill(value, { resolve, current, delay }) {
    if (!value || value.length > 500) throw new Error('ERRO 500 - Resposta de escrita vazia ou longa demais.');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!current()) return false;
      const target = resolve();
      if (!target || !target.isConnected || !DuoSolverDom.isStrictWritableTarget(target)) {
        if (attempt === 2) throw new Error('ERRO 501 - Não encontrei um campo de resposta editável e inequívoco.');
        await delay(60);
        continue;
      }
      if (!write(target, value)) {
        throw new Error('ERRO 502 - O campo recusou a escrita. Revise a atividade e pressione Continuar.');
      }
      await delay(70);
      if (!current()) return false;
      const live = resolve();
      if (live === target && live?.isConnected && normalize(read(live)) === normalize(value)) return true;
    }
    throw new Error('ERRO 503 - O campo foi recriado sem preservar a resposta.');
  }
  globalThis.DuoSolverWriting = Object.freeze({ fill, read, isWriting: () => writeDepth > 0 });
})();
