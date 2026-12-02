(() => {
  if (globalThis.DuoSolverValidators) return;

  const normalize = (value) => globalThis.DuoSolverShared.normalizePhrase(value);
  const words = (value) => globalThis.DuoSolverShared.words(value);

  function answerLikelyWrongLanguage(snapshot, answer) {
    const target = snapshot?.targetLanguage;
    const raw = String(answer || "").toLocaleLowerCase();
    const normalized = normalize(raw);
    if (!target || !normalized) return false;
    if (target === "English") {
      return /[áàãâçéêíóôõú]/u.test(raw) || /\b(eu|voce|você|nao|não|uma|umas|uns|que|para|com|está|esta|são|isso|esse|essa)\b/u.test(normalized);
    }
    if (target === "Portuguese") {
      return /\b(the|this|that|these|those|is|are|was|were|with|without|you|your|not)\b/u.test(normalized);
    }
    return false;
  }

  function choiceNeedsReview(snapshot, result, selectedText) {
    if ((Number(snapshot?.mistakeCount) || 0) > 0 || (Number(snapshot?.retryLevel) || 0) > 0) return true;
    if (snapshot?.storyMode) return true;
    if ((Number(result?.confidence) || 0) < 0.82) return true;
    const completed = normalize(result?.completedSentence);
    const selected = normalize(selectedText);
    return Boolean(completed && selected && !completed.includes(selected));
  }

  function analyzeWordBank(answerTokens, sourceText, availableTokens) {
    const sourceWordCount = words(sourceText).length;
    const selectedWordCount = (answerTokens || []).reduce((total, token) => total + words(token).length, 0);
    const wholeBank = Array.isArray(answerTokens) && answerTokens.length === (availableTokens || []).length;
    return {
      sourceWordCount,
      selectedWordCount,
      wholeBank,
      suspiciouslyShort: sourceWordCount >= 5 && selectedWordCount < Math.floor(sourceWordCount * 0.45),
      suspiciouslyLong: selectedWordCount > Math.max(sourceWordCount + 5, Math.ceil(sourceWordCount * 1.9))
    };
  }

  function wordBankNeedsReview(snapshot, result, sourceText, availableTokens) {
    const analysis = analyzeWordBank(result?.answerTokens, sourceText, availableTokens);
    const answerSequence = normalize((result?.answerTokens || []).join(" "));
    const completedSentence = normalize(result?.completedSentence);
    const compositionMismatch = Boolean(answerSequence && completedSentence && answerSequence !== completedSentence);
    return (Number(snapshot?.mistakeCount) || 0) > 0 || (Number(snapshot?.retryLevel) || 0) > 0 ||
      snapshot?.storyMode || (Number(result?.confidence) || 0) < 0.82 ||
      analysis.suspiciouslyShort || analysis.suspiciouslyLong ||
      (analysis.wholeBank && availableTokens.length > analysis.sourceWordCount + 1) ||
      compositionMismatch ||
      answerLikelyWrongLanguage(snapshot, (result?.answerTokens || []).join(" "));
  }

  function textNeedsReview(snapshot, result, answerText, isCloze) {
    const answerWords = words(answerText).length;
    if (!answerWords) return true;
    if (answerLikelyWrongLanguage(snapshot, answerText)) return true;
    if ((Number(snapshot?.mistakeCount) || 0) > 0 || (Number(snapshot?.retryLevel) || 0) > 0) return true;
    if ((Number(result?.confidence) || 0) < 0.86) return true;
    if (isCloze) return answerWords > 8;
    const sourceWords = words((snapshot?.challengePromptLines || []).join(" ")).length;
    return sourceWords >= 6 && (answerWords < Math.floor(sourceWords * 0.45) || answerWords > Math.ceil(sourceWords * 1.9));
  }

  globalThis.DuoSolverValidators = Object.freeze({
    choiceNeedsReview,
    analyzeWordBank,
    wordBankNeedsReview,
    textNeedsReview,
    answerLikelyWrongLanguage
  });
})();
