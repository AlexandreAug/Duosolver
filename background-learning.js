(() => {
  if (globalThis.DuoSolverLearning) return;
  let queue = Promise.resolve();
  let cache = null;
  let loading = null;
  const clean = (value) => DuoSolverShared.normalizeWhitespace(value).slice(0, 500);
  const equal = (a, b) => DuoSolverShared.answerIdentity(a) === DuoSolverShared.answerIdentity(b);
  function serialize(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }
  async function records() {
    if (!cache) {
      if (!loading) loading = (async () => {
        const saved = await chrome.storage.local.get({ duolingoCorrections: {}, duolingoCorrectionsLegacy: {} });
        const entries = Object.entries(saved.duolingoCorrections || {});
        const legacy = Object.fromEntries(entries.filter(([, value]) => value?.schemaVersion !== 4));
        // Preserve old data for export, but do not execute unverified old answers.
        if (Object.keys(legacy).length) await chrome.storage.local.set({ duolingoCorrectionsLegacy: { ...saved.duolingoCorrectionsLegacy, ...legacy } });
        return Object.fromEntries(entries.filter(([, value]) => value?.schemaVersion === 4));
      })();
      try { cache = await loading; } finally { loading = null; }
    }
    return cache;
  }
  async function lookup(key, descriptor) {
    await queue;
    const all = await records();
    const exact = all[key];
    const direction = descriptor?.direction || "unknown";
    // Records created before the target-language lock used direction
    // "unknown". Do not replay one of those records into a now-known
    // English/Portuguese exercise: old mixed-language answers are precisely
    // what can make a correction blank alternate between languages.
    const exactCompatible = exact && (direction === "unknown" || exact.direction === direction);
    const official = Object.values(all).filter(candidate =>
      candidate.officialAnswer && candidate.exerciseType === 'text_input' &&
      descriptor?.exerciseType === 'text_input' && candidate.sourceSignature === descriptor.sourceSignature &&
      candidate.direction === direction)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const record = (exactCompatible ? exact : null) ||
      DuoSolverShared.findTransferableRecord(Object.values(all), descriptor) || {};
    const rejectedAnswers = record.rejectedAnswers || [];
    const answer = official?.officialAnswer || record.answer || '';
    return {
      answer: rejectedAnswers.some((item) => equal(item, answer)) ? '' : answer,
      rejectedAnswers, mistakeCount: record.mistakeCount || 0,
      examples: DuoSolverShared.rankLearningExamples(Object.values(all), descriptor, record.answer, 3)
    };
  }
  function learn(event) {
    return serialize(async () => {
      if (!event?.key || !event.eventId || !['correct', 'incorrect'].includes(event.outcome)) throw new Error('ERRO 600 - Feedback inválido.');
      const all = await records();
      const previous = all[event.key] || {};
      if ((previous.eventIds || []).includes(event.eventId)) return false;
      const attempted = clean(event.attempted);
      const correction = clean(event.correction);
      let answer = event.outcome === 'correct' ? attempted : correction || previous.answer || '';
      let rejected = [...(previous.rejectedAnswers || [])];
      if (event.outcome === 'incorrect' && attempted && !equal(attempted, correction)) rejected.push(attempted);
      if ((event.outcome === 'correct' && attempted) || correction) rejected = rejected.filter((item) => !equal(item, answer));
      if (rejected.some((item) => equal(item, answer))) answer = '';
      const record = {
        ...event.descriptor, schemaVersion: 4, answer, challenge: clean(event.challenge),
        officialAnswer: correction || previous.officialAnswer || '',
        rejectedAnswers: [...new Map(rejected.map((item) => [DuoSolverShared.answerIdentity(item), item])).values()].slice(-12),
        mistakeCount: (previous.mistakeCount || 0) + Number(event.outcome === 'incorrect'),
        acceptedCount: (previous.acceptedCount || 0) + Number(event.outcome === 'correct'),
        correctionCount: (previous.correctionCount || 0) + Number(Boolean(correction)),
        eventIds: [...(previous.eventIds || []), event.eventId].slice(-20), updatedAt: Date.now()
      };
      const next = Object.fromEntries(Object.entries({ ...all, [event.key]: record }).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 1500));
      await chrome.storage.local.set({ duolingoCorrections: next });
      cache = next;
      return true;
    });
  }
  function clear() {
    return serialize(async () => {
      await chrome.storage.local.set({ duolingoCorrections: {}, duolingoCorrectionsLegacy: {}, directVocabularyCache: {} });
      cache = {};
    });
  }
  globalThis.DuoSolverLearning = Object.freeze({ lookup, learn, clear });
})();
