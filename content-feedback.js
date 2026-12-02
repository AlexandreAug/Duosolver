(() => {
  if (globalThis.DuoSolverFeedback) return;
  const fold = (value) => DuoSolverShared.normalizePhrase(value);
  const correctionMarker = /^(?:resposta correta|resposta certa|correct answer|correct solution|respuesta correcta)(?:\s*:|$)/i;
  const positive = new Set(['correct', 'correto', 'correta', 'certo', 'certa', 'acertou', 'voce acertou', 'excelente', 'muito bem', 'parabens', 'great job', 'well done', 'awesome', 'perfect', 'perfeito', 'nice', 'fantastic', 'bien hecho', 'answer accepted', 'you got it']);
  const negative = new Set(['incorrect', 'incorreto', 'incorreta', 'resposta incorreta', 'incorrect answer', 'try again', 'tente novamente', 'not quite', 'almost']);

  function classify({ lines = [], metadata = [] } = {}) {
    const cleaned = lines.map(DuoSolverShared.normalizeWhitespace).filter(Boolean);
    const marker = cleaned.findIndex((line) => correctionMarker.test(line));
    let correction = '';
    if (marker >= 0) {
      const inline = cleaned[marker].split(':').slice(1).join(':').trim();
      const next = cleaned[marker + 1] || '';
      const controls = /^(continue|continuar|next|proximo|report|reportar|like|dislike)$/;
      correction = inline || (!controls.test(fold(next)) && !positive.has(fold(next)) && !negative.has(fold(next)) ? next : '');
      if (correction.length > 500) correction = '';
    }
    const normalizedMetadata = metadata.join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
    const tokens = normalizedMetadata.split(/[^a-z]+/).filter(Boolean);
    const hasPhrase = (line, phrases) => {
      const normalized = fold(line);
      return [...phrases].some((phrase) => normalized === phrase || normalized.includes(phrase));
    };
    const wrong = marker >= 0 || tokens.some((token) => ['incorrect', 'wrong', 'negative'].includes(token)) || cleaned.some((line) => hasPhrase(line, negative));
    if (wrong) return { outcome: 'incorrect', correction };
    const right = tokens.some((token) => ['correct', 'success', 'positive'].includes(token)) || cleaned.some((line) => hasPhrase(line, positive));
    return { outcome: right ? 'correct' : 'unknown', correction: '' };
  }

  function read(root, visible) {
    const nodes = [...root.querySelectorAll('[data-test], [data-testid], [role="alert"]')].filter(visible);
    const feedback = nodes.filter((node) => {
      const metadata = `${node.getAttribute('data-test') || ''} ${node.getAttribute('data-testid') || ''}`
        .replace(/([a-z])([A-Z])/g, '$1 $2');
      return /(?:^|[-_\s])(blame|feedback|incorrect|correct|success|wrong|positive|negative)(?:$|[-_\s])/i.test(metadata) || node.getAttribute('role') === 'alert';
    });
    // Prefer feedback containers so exercise vocabulary is not interpreted as a result.
    if (!feedback.length) {
      const continuing = [...root.querySelectorAll('button, [role="button"]')].filter(visible).some((node) => /^(continue|continuar|next|próximo|proximo)$/i.test((node.innerText || '').trim()));
      if (!continuing) return { outcome: 'unknown', correction: '' };
    }
    const text = feedback.length ? feedback.map((node) => node.innerText || '').join('\n') : root.innerText || '';
    return classify({ lines: text.split(/\n+/), metadata: feedback.map((node) => `${node.getAttribute('data-test') || ''} ${node.getAttribute('data-testid') || ''}`) });
  }
  globalThis.DuoSolverFeedback = Object.freeze({ classify, read });
})();
