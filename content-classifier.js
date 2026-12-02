(() => {
  if (globalThis.DuoSolverClassifier) return;

  function classifyExercise(input = {}) {
    const writable = Boolean(input.writable);
    const translationPrompt = Boolean(input.translationPrompt);
    const clozePrompt = Boolean(input.clozePrompt);
    const phraseBankPrompt = Boolean(input.phraseBankPrompt);
    const audioWordBankPrompt = Boolean(input.audioWordBankPrompt);
    const choicePrompt = Boolean(input.choicePrompt);
    const matchingPrompt = Boolean(input.matchingPrompt);
    const optionCount = Number(input.optionCount) || 0;
    const wordBankCount = Number(input.wordBankCount) || 0;
    const matchingCardCount = Number(input.matchingCardCount) || 0;

    if (audioWordBankPrompt && wordBankCount >= 1) return "word_bank";
    if (phraseBankPrompt && wordBankCount >= 4) return "word_bank";
    if (writable) return "text_input";
    if (matchingPrompt && matchingCardCount >= 4 && matchingCardCount <= 20) return "matching";
    if ((choicePrompt || optionCount >= 2) && optionCount >= 2 && optionCount <= 8) {
      return "multiple_choice";
    }
    if ((translationPrompt || clozePrompt) && wordBankCount >= 4) return "word_bank";
    return "general";
  }

  globalThis.DuoSolverClassifier = Object.freeze({ classifyExercise });
})();
