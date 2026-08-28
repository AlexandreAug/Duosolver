const OLLAMA_URL = "http://127.0.0.1:11434";

const SOLVER_INSTRUCTIONS = `You solve English-learning exercises from a compact snapshot of a visible Duolingo page.
Return actions that solve the current exercise accurately.

Rules:
- Use only element ids present in the snapshot.
- Respect the requested direction of translation.
- If preferredAnswer is present in the snapshot, treat it as Duolingo's ground truth. Reproduce it exactly instead of substituting synonyms.
- Never reproduce a value listed in rejectedAnswers. Those answers were explicitly marked wrong by Duolingo.
- For a word bank, solve the translation first, then select only the necessary tokens in the exact answer order. The bank contains distractors: never click every token just because it is listed.
- For matching, click the two members of each pair consecutively.
- For text inputs, use fill. For choices and tokens, use click.
- Never click Check, Continue, Skip, submit, navigation, purchase, or account controls.
- For listening or speaking, click only the visible option meaning “can't listen now” or “can't speak now”. If unavailable, return no actions.
- Prefer the smallest sufficient action list.`;

const SOLUTION_SCHEMA = {
  type: "object",
  properties: {
    actions: {
      type: "array",
      maxItems: 40,
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["click", "fill"] },
          id: { type: "string" },
          value: { type: "string" }
        },
        required: ["type", "id", "value"]
      }
    },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    note: { type: "string", maxLength: 200 }
  },
  required: ["actions", "confidence", "note"]
};

const WORD_BANK_SCHEMA = {
  type: "object",
  properties: {
    answerTokens: {
      type: "array",
      minItems: 1,
      maxItems: 30,
      items: { type: "string" }
    },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    note: { type: "string", maxLength: 200 }
  },
  required: ["answerTokens", "confidence", "note"]
};

const MULTIPLE_CHOICE_SCHEMA = {
  type: "object",
  properties: {
    selectedText: { type: "string" },
    completedSentence: { type: "string", maxLength: 500 },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    note: { type: "string", maxLength: 160 }
  },
  required: ["selectedText", "completedSentence", "confidence", "note"]
};

const DIRECT_VOCABULARY_SCHEMA = {
  type: "object",
  properties: {
    selectedText: { type: "string" }
  },
  required: ["selectedText"]
};

const FAST_TEXT_ANSWER_SCHEMA = {
  type: "object",
  properties: {
    answerText: { type: "string", minLength: 1, maxLength: 160 }
  },
  required: ["answerText"]
};

const FAST_WORD_BANK_SCHEMA = {
  type: "object",
  properties: {
    answerTokens: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: { type: "string" }
    }
  },
  required: ["answerTokens"]
};

const TEXT_ANSWER_SCHEMA = {
  type: "object",
  properties: {
    answerText: { type: "string", minLength: 1, maxLength: 500 },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    note: { type: "string", maxLength: 160 }
  },
  required: ["answerText", "confidence", "note"]
};

const FULL_TRANSLATION_SCHEMA = {
  type: "object",
  properties: {
    fullTranslation: { type: "string", minLength: 1, maxLength: 600 },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    note: { type: "string", maxLength: 120 }
  },
  required: ["fullTranslation", "confidence", "note"]
};

const TEXT_REVIEW_SCHEMA = {
  type: "object",
  properties: {
    answerText: { type: "string", minLength: 1, maxLength: 500 },
    changed: { type: "boolean" },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    note: { type: "string", maxLength: 120 }
  },
  required: ["answerText", "changed", "confidence", "note"]
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "DUOSOLVER_SOLVE") {
    solve(message.snapshot)
      .then((solution) => sendResponse({ ok: true, solution }))
      .catch((cause) => sendResponse({ ok: false, error: humanizeError(cause) }));
    return true;
  }

  if (message?.type === "DUOSOLVER_TEST_OLLAMA") {
    testOllama(message.model)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((cause) => sendResponse({ ok: false, error: humanizeError(cause) }));
    return true;
  }

  return false;
});

async function testOllama(requestedModel) {
  const response = await fetch(`${OLLAMA_URL}/api/tags`);
  if (response.status === 403) {
    throw new Error("O Ollama bloqueou a extensão (HTTP 403). Configure OLLAMA_ORIGINS e reinicie completamente o Ollama.");
  }
  if (!response.ok) throw new Error(`Ollama respondeu com HTTP ${response.status}.`);
  const data = await response.json();
  const names = (data.models || []).map((item) => item.name);
  const model = requestedModel || "qwen3:14b";
  const present = names.some((name) => name === model || name.replace(/:latest$/, "") === model.replace(/:latest$/, ""));
  if (!present) throw new Error(`Ollama está ativo, mas falta o modelo ${model}. Execute: ollama pull ${model}`);
  return { model };
}

async function solve(snapshot) {
  const saved = await chrome.storage.local.get({
    ollamaModel: "qwen3:14b",
    ollamaFastVocabularyModel: "qwen3:4b"
  });
  const legacyModels = new Set(["gemma3:4b", "qwen3:4b"]);
  const ollamaModel = legacyModels.has(saved.ollamaModel) ? "qwen3:14b" : saved.ollamaModel;
  if (legacyModels.has(saved.ollamaModel)) await chrome.storage.local.set({ ollamaModel });
  if (snapshot?.exerciseType === "multiple_choice" && snapshot.multipleChoiceOptions?.length) {
    return solveMultipleChoice(snapshot, ollamaModel, saved.ollamaFastVocabularyModel || "qwen3:4b");
  }
  if (snapshot?.exerciseType === "word_bank" && snapshot.wordBankTokens?.length) {
    return solveWordBank(
      snapshot,
      ollamaModel,
      saved.ollamaFastVocabularyModel || "qwen3:4b"
    );
  }
  if (snapshot?.exerciseType === "text_input" && snapshot.writableElement?.id) {
    return solveTextInput(
      snapshot,
      ollamaModel,
      saved.ollamaFastVocabularyModel || "qwen3:4b"
    );
  }
  return requestOllama(snapshot, ollamaModel, SOLUTION_SCHEMA, SOLVER_INSTRUCTIONS, {
    think: true,
    numPredict: 1800
  });
}

async function solveTextInput(snapshot, ollamaModel, fastVocabularyModel = ollamaModel) {
  const isCloze = snapshot.textEntryMode === "cloze";
  if (!isCloze && snapshot.preferredAnswer) {
    return {
      actions: [{ type: "fill", id: snapshot.writableElement.id, value: snapshot.preferredAnswer }],
      confidence: 1,
      note: "Resposta oficial aprendida do Duolingo."
    };
  }

  const learnedMissingText = isCloze
    ? extractMissingText(snapshot.preferredAnswer, snapshot.writableElement.context)
    : "";
  if (learnedMissingText) {
    return {
      actions: [{ type: "fill", id: snapshot.writableElement.id, value: learnedMissingText }],
      confidence: 1,
      note: "Trecho oficial aprendido do Duolingo."
    };
  }

  if (isCloze && shouldUseFastCloze(snapshot)) {
    return solveFastClozeTextInput(snapshot, fastVocabularyModel, ollamaModel);
  }
  if (isCloze) return solveClozeTextInput(snapshot, ollamaModel);

  const prompt = `Solve the visible Duolingo text-entry exercise.

VISIBLE_PAGE_TEXT:
${snapshot.pageText}

EXERCISE_LINES_JSON:
${JSON.stringify(snapshot.exercisePromptLines || [])}

TEXT_FIELD_CONTEXT_JSON:
${JSON.stringify(snapshot.writableElement.context || {})}

DUOLINGO_PREFERRED_ANSWER:
${snapshot.preferredAnswer ? JSON.stringify(snapshot.preferredAnswer) : "null"}

REJECTED_ANSWERS_JSON:
${JSON.stringify(snapshot.rejectedAnswers || [])}

Entry mode: ${isCloze ? "complete only the missing blank" : "write the full requested translation"}.

Decision procedure:
1. Identify the complete source sentence and the partial target sentence containing the field.
2. Produce a complete, faithful target sentence before deciding what belongs in the field.
3. Preserve every source meaning unit, especially time, place, quantity, degree, negation, and cause. Never omit a final location phrase such as "no centro da cidade" ("downtown").
4. Remove only the exact target text already shown in context.before and context.after.
5. Return in answerText exactly the remaining text that must be typed INSIDE the empty field.

${isCloze ? "Do not repeat the words already shown before or after the blank." : "Return the complete translation, without explanations."} If a preferred answer is present, it is authoritative. Before returning, verify that translating answerText together with the fixed context accounts for the whole source sentence.`;
  const result = await requestOllama(
    prompt,
    ollamaModel,
    TEXT_ANSWER_SCHEMA,
    "You solve language-learning text fields faithfully. First account for every part of the source sentence, then return only the text that belongs inside the actual answer field. Never click or repeat translation hints.",
    { think: true, numPredict: 1600 }
  );
  const draftAnswer = String(result.answerText || "").trim();
  const reviewed = await reviewTextAnswer(snapshot, draftAnswer, ollamaModel, false);
  const answerText = reviewed.answerText;
  if (!answerText) throw new Error("O modelo não informou o texto para o campo da resposta.");
  assertNotRejected(answerText, snapshot);
  return {
    actions: [{ type: "fill", id: snapshot.writableElement.id, value: answerText }],
    confidence: Math.min(Number(result.confidence) || 0, Number(reviewed.confidence) || 0),
    note: reviewed.changed ? "Resposta textual corrigida pela revisão local." : result.note
  };
}

function shouldUseFastCloze(snapshot) {
  const context = snapshot?.writableElement?.context || {};
  const fixedText = normalizedPhrase(`${context.before || ""} ${context.after || ""}`);
  const promptText = normalizedPhrase((snapshot?.challengePromptLines || []).join(" "));
  const rejected = snapshot?.rejectedAnswers || [];
  return Boolean(fixedText) && fixedText.split(" ").length >= 2 &&
    promptText.split(" ").length <= 32 && rejected.length === 0 &&
    (Number(snapshot?.mistakeCount) || 0) === 0 && !snapshot?.storyMode;
}

async function solveFastClozeTextInput(snapshot, fastModel, fallbackModel) {
  const context = snapshot.writableElement.context || {};
  const prompt = `Complete only the missing text in this short translation exercise.\n\nINSTRUCTION_AND_SOURCE_LINES_JSON:\n${JSON.stringify(snapshot.challengePromptLines || snapshot.exercisePromptLines || [])}\n\nFIXED_TEXT_BEFORE_BLANK:\n${JSON.stringify(context.before || "")}\n\nFIXED_TEXT_AFTER_BLANK:\n${JSON.stringify(context.after || "")}\n\nReturn in answerText only the words missing between the fixed text. Preserve the meaning, punctuation and target language. Do not repeat the fixed text.`;
  const systemPrompt = "Complete a short bilingual sentence accurately. Return only the missing words in the constrained answerText field.";
  const runtime = { think: false, numPredict: 40, numCtx: 1024 };
  let result;
  try {
    result = await requestOllama(prompt, fastModel, FAST_TEXT_ANSWER_SCHEMA, systemPrompt, runtime);
  } catch (cause) {
    if (fastModel === fallbackModel || !/model|not found|missing/i.test(cause?.message || "")) throw cause;
    result = await requestOllama(prompt, fallbackModel, FAST_TEXT_ANSWER_SCHEMA, systemPrompt, runtime);
  }
  const answerText = String(result.answerText || "").trim();
  if (!answerText || !/[\p{L}\p{N}]/u.test(answerText)) {
    throw new Error("A rota rápida não produziu texto válido para a lacuna.");
  }
  assertNotRejected(answerText, snapshot);
  return {
    actions: [{ type: "fill", id: snapshot.writableElement.id, value: answerText }],
    confidence: Number(result.confidence) || 0.95,
    note: "Lacuna curta resolvida pela rota rápida local."
  };
}

async function solveClozeTextInput(snapshot, ollamaModel) {
  const context = snapshot.writableElement.context || {};
  const prompt = `Translate the source sentence into the language used by the required prefix.

SOURCE_AND_INSTRUCTION_LINES_JSON:
${JSON.stringify(snapshot.challengePromptLines || snapshot.exercisePromptLines || [])}

REQUIRED_PREFIX:
${JSON.stringify(context.before || "")}

REQUIRED_SUFFIX:
${JSON.stringify(context.after || "")}

DUOLINGO_PREFERRED_ANSWER:
${snapshot.preferredAnswer ? JSON.stringify(snapshot.preferredAnswer) : "null"}

REJECTED_ANSWERS_JSON:
${JSON.stringify(snapshot.rejectedAnswers || [])}

Ignore the exercise instruction line and translate the source sentence. Return the entire translated sentence in fullTranslation. It must begin exactly with REQUIRED_PREFIX, end with REQUIRED_SUFFIX, contain no source-language words, and preserve every fact in the source. If DUOLINGO_PREFERRED_ANSWER is present, reproduce it exactly.`;
  const result = await requestOllama(
    prompt,
    ollamaModel,
    FULL_TRANSLATION_SCHEMA,
    "Translate faithfully. Output the complete target-language sentence in fullTranslation while preserving the required prefix and suffix.",
    { think: true, numPredict: 1400 }
  );
  const draftAnswer = extractMissingText(result.fullTranslation, snapshot.writableElement.context);
  if (!draftAnswer) {
    throw new Error("A tradução completa não correspondeu ao texto fixo ao redor da lacuna.");
  }
  const reviewed = await reviewTextAnswer(snapshot, draftAnswer, ollamaModel, true);
  const answerText = reviewed.answerText;
  assertNotRejected(answerText, snapshot);
  return {
    actions: [{ type: "fill", id: snapshot.writableElement.id, value: answerText }],
    confidence: Math.min(Number(result.confidence) || 0, Number(reviewed.confidence) || 0),
    note: reviewed.changed ? "Trecho da lacuna corrigido pela revisão local." : result.note
  };
}

async function reviewTextAnswer(snapshot, draftAnswer, ollamaModel, isCloze) {
  if (!draftAnswer || draftAnswer.length > 500) {
    throw new Error("A primeira solução textual ficou vazia ou inválida.");
  }
  const context = snapshot.writableElement?.context || {};
  const result = await requestOllama(
    `Review a proposed answer for a visible Duolingo writing exercise and correct it when necessary.

INSTRUCTION_AND_SOURCE_LINES_JSON:
${JSON.stringify(snapshot.challengePromptLines || snapshot.exercisePromptLines || [])}

FIXED_TEXT_BEFORE_FIELD:
${JSON.stringify(context.before || "")}

FIXED_TEXT_AFTER_FIELD:
${JSON.stringify(context.after || "")}

PROPOSED_FIELD_TEXT:
${JSON.stringify(draftAnswer)}

REJECTED_ANSWERS_JSON:
${JSON.stringify(snapshot.rejectedAnswers || [])}

The answerText must contain exactly what belongs inside the editable field, in the requested target language. ${isCloze ? "Do not repeat FIXED_TEXT_BEFORE_FIELD or FIXED_TEXT_AFTER_FIELD." : "Return the complete requested translation."} Preserve every fact, tense, negation, relation and modifier from the source. Never return an instruction, explanation, source-language sentence, JSON fragment, or rejected answer. Set changed=true only if you corrected the proposal.`,
    ollamaModel,
    TEXT_REVIEW_SCHEMA,
    "You are the final accuracy reviewer for a language-learning answer. Return only a corrected field value and review metadata. Do not accept nonsense or text copied from the instruction.",
    { think: true, numPredict: 1200 }
  );
  const answerText = String(result.answerText || "").trim();
  if (!answerText || !/[\p{L}\p{N}]/u.test(answerText)) {
    throw new Error("A revisão local não produziu uma resposta textual válida.");
  }
  assertNotRejected(answerText, snapshot);
  return { ...result, answerText };
}

async function solveMultipleChoice(snapshot, ollamaModel, fastVocabularyModel = ollamaModel) {
  const options = snapshot.multipleChoiceOptions;
  const unselectedOptions = options.filter((option) => !option.selected);
  const learnedOption = findLearnedOption(snapshot.preferredAnswer, unselectedOptions);
  if (learnedOption) {
    return {
      actions: [{ type: "click", id: learnedOption.id, value: "" }],
      confidence: 1,
      note: "Resposta oficial aprendida do Duolingo."
    };
  }
  const allowedOptions = unselectedOptions.filter((option) => !isRejectedAnswerValue(option.text, snapshot));
  if (!allowedOptions.length) {
    throw new Error("Todas as alternativas disponíveis já foram rejeitadas pelo Duolingo; intervenção necessária.");
  }
  const directVocabularyTerm = extractDirectVocabularyTerm(snapshot);
  if (directVocabularyTerm) {
    return solveDirectVocabularyChoice(
      snapshot,
      directVocabularyTerm,
      allowedOptions,
      ollamaModel,
      fastVocabularyModel
    );
  }
  const schema = structuredClone(MULTIPLE_CHOICE_SCHEMA);
  schema.properties.selectedText.enum = [...new Set(allowedOptions.map((option) => option.text))];
  const prompt = `Choose the single correct answer for this Duolingo multiple-choice or sentence-completion question.

INSTRUCTION_AND_TERM_JSON:
${JSON.stringify(snapshot.challengePromptLines)}

VISIBLE_PAGE_TEXT:
${snapshot.pageText}

STORY_CONTEXT_FROM_PREVIOUS_SCREENS:
${snapshot.storyContext || "(none)"}

ANSWER_OPTIONS_JSON:
${JSON.stringify(options)}

ALREADY_SELECTED_OPTIONS_JSON:
${JSON.stringify(options.filter((option) => option.selected).map((option) => option.text))}

REJECTED_ANSWERS_JSON:
${JSON.stringify(snapshot.rejectedAnswers || [])}

Decision procedure:
1. If there is a blank, substitute each option into it. If this is a story or dialogue question, read the visible passage and answer the question from that context.
1a. Some sentence-completion screens contain several blanks. ALREADY_SELECTED_OPTIONS_JSON contains words already placed into earlier blanks. Never select them again; choose the next word required by the still-incomplete sentence.
2. Reject any option contradicted by the passage or that makes the completed target sentence ungrammatical.
3. Among the remaining options, choose the one matching the source meaning or story facts.
4. In English, a word ending in apostrophe-s is possessive or a contraction. It cannot act as a standalone time adverb after a completed noun phrase (for example, "the letter tomorrow's" is invalid, while "the letter tomorrow" is valid).
5. Write the resulting complete sentence in completedSentence. For a reading-comprehension question without a blank, write a short answer containing the selected option text.

Return selectedText copied exactly from one unselected ANSWER_OPTIONS_JSON text value. Do not choose by list position: independently evaluate all options, including the second and third. The completed target sentence is decisive. Never choose a navigation, exit, close, skip, or lesson control.`;
  const result = await requestOllama(
    prompt,
    ollamaModel,
    schema,
    "You solve vocabulary and sentence-completion multiple-choice questions. Select exactly one supplied answer text using meaning and grammar. Only option texts in the schema are allowed.",
    { think: true, numPredict: 1200 }
  );
  const reviewed = await requestOllama(
    `${prompt}

FIRST_ANALYSIS_JSON:
${JSON.stringify(result)}

Independently solve the question again. Check every option against meaning, grammar and the visible context. Keep the first selection only if it survives this independent review; otherwise correct it.`,
    ollamaModel,
    schema,
    "You are the final independent reviewer for a Duolingo multiple-choice answer. Re-solve the problem and return exactly one supplied option. Accuracy is more important than speed.",
    { think: true, numPredict: 1200 }
  );
  const selected = allowedOptions.find((option) => normalizeToken(option.text) === normalizeToken(reviewed.selectedText));
  if (!selected) {
    throw new Error("O modelo não escolheu uma das alternativas disponíveis.");
  }
  assertNotRejected(selected.text, snapshot);
  return {
    actions: [{ type: "click", id: selected.id, value: "" }],
    confidence: Math.min(Number(result.confidence) || 0, Number(reviewed.confidence) || 0),
    note: normalizeToken(result.selectedText) === normalizeToken(reviewed.selectedText)
      ? "Duas análises locais concordaram com a alternativa."
      : "A revisão local corrigiu a primeira alternativa."
  };
}

async function solveDirectVocabularyChoice(snapshot, term, allowedOptions, ollamaModel, fastVocabularyModel) {
  const cacheKey = directVocabularyCacheKey(term, allowedOptions);
  const { directVocabularyCache = {} } = await chrome.storage.local.get({ directVocabularyCache: {} });
  const cached = allowedOptions.find((option) =>
    normalizeToken(option.text) === normalizeToken(directVocabularyCache[cacheKey]?.selectedText));
  if (cached && !isRejectedAnswerValue(cached.text, snapshot)) {
    return {
      actions: [{ type: "click", id: cached.id, value: "" }],
      confidence: 1,
      note: "Tradução direta recuperada do cache local."
    };
  }

  const schema = structuredClone(DIRECT_VOCABULARY_SCHEMA);
  schema.properties.selectedText.enum = [...new Set(allowedOptions.map((option) => option.text))];
  const input = `Translate SOURCE_TERM and choose its exact equivalent from OPTIONS_JSON. Copy the chosen option exactly.\n\nSOURCE_TERM: ${JSON.stringify(term)}\nOPTIONS_JSON: ${JSON.stringify(allowedOptions.map((option) => option.text))}`;
  const systemPrompt = "Choose the exact translation of the supplied word or short phrase. Return only the constrained JSON field selectedText.";
  const runtime = { think: false, numPredict: 40, numCtx: 1024 };
  let result;
  try {
    result = await requestOllama(input, fastVocabularyModel, schema, systemPrompt, runtime);
  } catch (cause) {
    if (fastVocabularyModel === ollamaModel || !/model|not found|missing/i.test(cause?.message || "")) throw cause;
    result = await requestOllama(input, ollamaModel, schema, systemPrompt, runtime);
  }
  const selected = allowedOptions.find((option) =>
    normalizeToken(option.text) === normalizeToken(result.selectedText));
  if (!selected) throw new Error("A tradução rápida não correspondeu a uma alternativa disponível.");
  assertNotRejected(selected.text, snapshot);

  directVocabularyCache[cacheKey] = { selectedText: selected.text, updatedAt: Date.now() };
  const entries = Object.entries(directVocabularyCache)
    .sort((left, right) => (right[1]?.updatedAt || 0) - (left[1]?.updatedAt || 0))
    .slice(0, 500);
  await chrome.storage.local.set({ directVocabularyCache: Object.fromEntries(entries) });
  return {
    actions: [{ type: "click", id: selected.id, value: "" }],
    confidence: 0.98,
    note: "Tradução direta resolvida pela rota rápida local."
  };
}

function extractDirectVocabularyTerm(snapshot) {
  const lines = (snapshot?.challengePromptLines || []).map((line) => String(line || "").trim()).filter(Boolean);
  const instruction = lines.find((line) => {
    const value = normalizedPhrase(line);
    return [
      "selecione o significado correto", "select the correct meaning", "elige el significado correcto",
      "choose the option that means", "choose the word that means",
      "escolha a opcao que significa", "escolha a palavra que significa"
    ].some((phrase) => value.includes(normalizedPhrase(phrase)));
  });
  if (!instruction) return "";

  const quoted = instruction.match(/["“”']([^"“”']{1,80})["“”']/u)?.[1]?.trim();
  if (quoted && normalizedPhrase(quoted).split(" ").length <= 8) return quoted;

  const optionLabels = new Set((snapshot.multipleChoiceOptions || []).map((option) => normalizedPhrase(option.text)));
  const term = lines.find((line) => {
    if (line === instruction || optionLabels.has(normalizedPhrase(line))) return false;
    const words = normalizedPhrase(line).split(" ").filter(Boolean);
    return words.length >= 1 && words.length <= 6 && line.length <= 80 && !/[.!?]/u.test(line);
  });
  return term || "";
}

function directVocabularyCacheKey(term, options) {
  return `${normalizedPhrase(term)}|${options.map((option) => normalizedPhrase(option.text)).sort().join("|")}`;
}

async function solveWordBank(snapshot, ollamaModel, fastVocabularyModel = ollamaModel) {
  const tokens = snapshot.wordBankTokens;
  const learnedActions = mapLearnedAnswer(snapshot.preferredAnswer, tokens);
  if (learnedActions) {
    return {
      actions: learnedActions,
      confidence: 1,
      note: "Resposta oficial aprendida do Duolingo."
    };
  }
  const promptLines = snapshot.exercisePromptLines?.length
    ? snapshot.exercisePromptLines
    : [snapshot.pageText];
  if (shouldUseFastWordBank(snapshot, promptLines, tokens)) {
    const fastResult = await solveFastWordBank(
      snapshot,
      promptLines,
      tokens,
      fastVocabularyModel,
      ollamaModel
    );
    if (fastResult) return fastResult;
  }
  const available = tokens.map((item) => item.text);
  const capitalizedStart = findUniqueCapitalizedToken(tokens);
  const wordBankSchema = structuredClone(WORD_BANK_SCHEMA);
  wordBankSchema.properties.answerTokens.items.enum = [...new Set(available)];
  const prompt = `Translate the visible exercise using ONLY the supplied word-bank tokens.

INSTRUCTION_AND_SOURCE_LINES_JSON:
${JSON.stringify(promptLines)}

AVAILABLE_TOKENS_JSON:
${JSON.stringify(available)}

DUOLINGO_PREFERRED_ANSWER:
${snapshot.preferredAnswer ? JSON.stringify(snapshot.preferredAnswer) : "null"}

REJECTED_ANSWERS_JSON:
${JSON.stringify(snapshot.rejectedAnswers || [])}

UNIQUE_CAPITALIZED_START_CANDIDATE:
${capitalizedStart ? JSON.stringify(capitalizedStart.text) : "null"}

Hard constraints:
1. Every answerTokens item MUST be copied character-for-character from AVAILABLE_TOKENS_JSON.
2. Use each token at most once unless it appears more than once in AVAILABLE_TOKENS_JSON.
3. If DUOLINGO_PREFERRED_ANSWER is not null, it is authoritative. Reconstruct that exact answer with the available tokens and do not replace its words with synonyms.
4. Preserve EVERY source meaning unit: copulas, articles, nouns, adjectives, and relations. Do not shorten or summarize.
5. Translate each comma-separated source segment independently and preserve segment order. Tokens for the first segment must precede tokens for later segments.
6. Within each segment, use natural target-language grammar. In Portuguese, descriptive adjectives normally follow the noun.
7. An informal positive adjective such as "cool" may map to "interessante" when that is the offered adjective.
8. When translating to Portuguese, English "his/her + noun" may map to "o/a + noun + dele/dela" when those tokens are offered.
9. Distractors may exist; omit only tokens that do not represent the source. Some exercises legitimately require every token.
10. Never preserve the displayed bank order unless it is coincidentally correct.
11. If a preferred translation needs an unavailable word, use the closest available equivalent.
12. If UNIQUE_CAPITALIZED_START_CANDIDATE is not null, it is the likely first word. Put it first unless the source meaning proves it is a distractor.
13. Before returning JSON, verify token counts, complete meaning, segment order, and grammar.`;
  const result = await requestOllama(
    prompt,
    ollamaModel,
    wordBankSchema,
    "Solve Duolingo translations exactly. Preserve every semantic component and the source segment order. The word bank is a hard closed vocabulary: never invent a token, never copy its display order, and exclude only true distractors.",
    { think: true, numPredict: 2200 }
  );
  const reviewed = await requestOllama(
    `${prompt}

FIRST_ANSWER_TOKENS_JSON:
${JSON.stringify(result.answerTokens)}

Independently translate the source again. Verify every meaning unit, word order, agreement and token count. Return the corrected token sequence; it may equal the first sequence only after checking it completely.`,
    ollamaModel,
    wordBankSchema,
    "You are the final independent reviewer for a Duolingo word-bank translation. Reconstruct the exact translation using only available tokens. Accuracy is more important than speed.",
    { think: true, numPredict: 2200 }
  );
  const orderedAnswerTokens = prioritizeCapitalizedStart(reviewed.answerTokens, capitalizedStart);
  const actions = mapAnswerTokens(orderedAnswerTokens, tokens);
  if (!actions.length) throw new Error("O modelo não selecionou nenhuma palavra da resposta.");
  assertActionsNotRejected(actions, tokens, snapshot);
  return {
    actions,
    confidence: Math.min(Number(result.confidence) || 0, Number(reviewed.confidence) || 0),
    note: JSON.stringify(result.answerTokens) === JSON.stringify(reviewed.answerTokens)
      ? "Duas análises locais concordaram com a tradução."
      : "A revisão local corrigiu a primeira tradução."
  };
}

function shouldUseFastWordBank(snapshot, promptLines, tokens) {
  const sourceText = extractWordBankSourceText(promptLines);
  const sourceWordCount = normalizedWords(sourceText).length;
  return sourceWordCount >= 1 && sourceWordCount <= 12 && tokens.length >= 2 && tokens.length <= 16 &&
    !(snapshot.rejectedAnswers || []).length && (Number(snapshot.mistakeCount) || 0) === 0 &&
    !snapshot.storyMode;
}

function extractWordBankSourceText(promptLines) {
  const instructionPatterns = [
    "escreva em", "write in", "translate", "traduza", "traduzir", "escribe en",
    "complete a traducao", "complete the translation"
  ];
  return (promptLines || [])
    .filter((line) => !instructionPatterns.some((pattern) =>
      normalizedPhrase(line).includes(normalizedPhrase(pattern))))
    .join(" ")
    .trim();
}

async function solveFastWordBank(snapshot, promptLines, tokens, fastModel, fallbackModel) {
  const available = tokens.map((item) => item.text);
  const schema = structuredClone(FAST_WORD_BANK_SCHEMA);
  schema.properties.answerTokens.maxItems = Math.min(20, available.length);
  schema.properties.answerTokens.items.enum = [...new Set(available)];
  const prompt = `Solve the final short Duolingo word-bank exercise.

Example A source: This book is too expensive.
Example A tokens: ["caro","livro","Este","demais","jornal","é"]
Example A answer: ["Este","livro","é","caro","demais"]

Example B source: Este livro é caro demais.
Example B tokens: ["too","This","newspaper","book","is","expensive"]
Example B answer: ["This","book","is","too","expensive"]

FINAL_INSTRUCTION_AND_SOURCE_JSON:
${JSON.stringify(promptLines)}

FINAL_AVAILABLE_TOKENS_JSON:
${JSON.stringify(available)}

Translate the final source completely. Return the exact necessary tokens in natural target-language order. Use each source meaning once, choose only one of synonymous distractors, and never include an unrelated token.`;
  let result;
  try {
    result = await requestOllama(
      prompt,
      fastModel,
      schema,
      "Solve only the final short translation. Use the closed word bank exactly, omit synonym distractors, enforce agreement, and return only answerTokens.",
      { think: false, numPredict: 60, numCtx: 1536 }
    );
  } catch (cause) {
    if (fastModel === fallbackModel || !/model|not found|missing/i.test(cause?.message || "")) return null;
    return null;
  }

  let answerTokens = enforceFastWordBankPatterns(
    result.answerTokens,
    extractWordBankSourceText(promptLines),
    tokens,
    promptLines
  );
  const capitalizedStart = findUniqueCapitalizedToken(tokens);
  answerTokens = prioritizeCapitalizedStart(answerTokens, capitalizedStart);
  let actions;
  try {
    actions = mapAnswerTokens(answerTokens, tokens);
    assertActionsNotRejected(actions, tokens, snapshot);
  } catch (_cause) {
    return null;
  }
  const sourceWordCount = normalizedWords(extractWordBankSourceText(promptLines)).length;
  const selectedWordCount = answerTokens.reduce((total, token) => total + normalizedWords(token).length, 0);
  const suspiciouslyLong = selectedWordCount > Math.max(sourceWordCount + 4, Math.ceil(sourceWordCount * 1.8));
  const selectedWholeBank = actions.length === tokens.length && tokens.length > sourceWordCount + 1;
  if (!actions.length || suspiciouslyLong || selectedWholeBank) return null;
  return {
    actions,
    confidence: 0.96,
    note: "Tradução curta resolvida pela rota rápida com validação estrutural."
  };
}

function enforceFastWordBankPatterns(answerTokens, sourceText, availableTokens, promptLines = []) {
  if (!Array.isArray(answerTokens)) return answerTokens;
  const sourceWords = normalizedWords(sourceText);
  const instruction = normalizedPhrase((promptLines || []).join(" "));
  const targetsPortuguese = instruction.includes("portugues") || instruction.includes("portuguese");
  const endsWithTooModifier = sourceWords.length >= 2 && sourceWords[sourceWords.length - 2] === "too";
  if (!targetsPortuguese || !endsWithTooModifier) return answerTokens;

  const demais = availableTokens.find((token) => normalizedPhrase(token.text) === "demais")?.text;
  if (!demais) return answerTokens;
  const withoutDemais = answerTokens.filter((token) => normalizedPhrase(token) !== "demais");
  return [...withoutDemais, demais];
}

function normalizeAnswer(value) {
  return normalizeToken(value).replace(/[^\p{L}\p{N}']+/gu, " ").replace(/\s+/g, " ").trim();
}

function assertNotRejected(answer, snapshot) {
  if (isRejectedAnswerValue(answer, snapshot)) {
    throw new Error("O modelo repetiu uma resposta rejeitada pelo Duolingo. Uma nova análise é necessária.");
  }
}

function isRejectedAnswerValue(answer, snapshot) {
  const candidate = normalizeAnswer(answer);
  return Boolean(candidate) && (snapshot.rejectedAnswers || [])
    .some((item) => normalizeAnswer(item) === candidate);
}

function assertActionsNotRejected(actions, tokens, snapshot) {
  const byId = new Map(tokens.map((token) => [token.id, token.text]));
  assertNotRejected(actions.map((action) => byId.get(action.id) || "").filter(Boolean).join(" "), snapshot);
}

async function solveWordBankAsSentence(promptLines, tokens, ollamaModel, rejectedAnswers = []) {
  const result = await requestOllama(
    `Translate the complete Duolingo source sentence into the requested target language.

INSTRUCTION_AND_SOURCE_LINES_JSON:
${JSON.stringify(promptLines)}

AVAILABLE_WORD_FORMS_JSON:
${JSON.stringify(tokens.map((token) => token.text))}

REJECTED_ANSWERS_JSON:
${JSON.stringify(rejectedAnswers)}

Return one natural complete sentence in fullTranslation. Use only words and grammatical forms available in AVAILABLE_WORD_FORMS_JSON, but do not copy distractors and do not return a token list. Preserve every source meaning unit. Never reproduce a sentence in REJECTED_ANSWERS_JSON.`,
    ollamaModel,
    FULL_TRANSLATION_SCHEMA,
    "Translate the source faithfully as one normal sentence. Use the supplied word forms, omit distractors, and never explain the answer.",
    { think: false, numPredict: 700 }
  );
  const actions = mapLearnedAnswer(result.fullTranslation, tokens);
  if (!actions?.length) return null;
  return {
    actions,
    confidence: result.confidence,
    note: "Banco reconstruído a partir da tradução completa."
  };
}

function findUniqueCapitalizedToken(tokens) {
  const candidates = (tokens || []).filter((token) => {
    const firstLetter = String(token.text || "").match(/\p{L}/u)?.[0] || "";
    return firstLetter && firstLetter === firstLetter.toLocaleUpperCase() &&
      firstLetter !== firstLetter.toLocaleLowerCase();
  });
  return candidates.length === 1 ? candidates[0] : null;
}

function prioritizeCapitalizedStart(answerTokens, capitalizedStart) {
  if (!capitalizedStart || !Array.isArray(answerTokens)) return answerTokens;
  const wanted = normalizeToken(capitalizedStart.text);
  const index = answerTokens.findIndex((token) => normalizeToken(token) === wanted);
  if (index <= 0) return answerTokens;
  return [answerTokens[index], ...answerTokens.slice(0, index), ...answerTokens.slice(index + 1)];
}

function mapAnswerTokens(answerTokens, availableTokens) {
  if (!Array.isArray(answerTokens) || !answerTokens.length) {
    throw new Error("O modelo não formou uma resposta com o banco de palavras.");
  }
  const unused = [...availableTokens];
  return answerTokens.map((answer) => {
    const wanted = normalizeToken(answer);
    const index = unused.findIndex((item) => normalizeToken(item.text) === wanted);
    if (index < 0) throw new Error(`O modelo usou uma palavra que não está disponível: ${answer}`);
    const [token] = unused.splice(index, 1);
    return { type: "click", id: token.id, value: "" };
  });
}

function mapLearnedAnswer(answer, availableTokens) {
  const targetWords = normalizedWords(answer);
  if (!targetWords.length || !availableTokens?.length) return null;

  const unused = availableTokens.map((token, index) => ({
    ...token,
    index,
    words: normalizedWords(token.text)
  }));
  const actions = [];
  let cursor = 0;

  while (cursor < targetWords.length) {
    const matches = unused
      .filter((token) => token.words.length > 0)
      .filter((token) => token.words.every((word, offset) => targetWords[cursor + offset] === word))
      .sort((left, right) => right.words.length - left.words.length || left.index - right.index);
    if (!matches.length) return null;

    const chosen = matches[0];
    actions.push({ type: "click", id: chosen.id, value: "" });
    unused.splice(unused.indexOf(chosen), 1);
    cursor += chosen.words.length;
  }

  return actions;
}

function findLearnedOption(answer, options) {
  const learned = normalizedPhrase(answer);
  if (!learned) return null;
  const exact = options.find((option) => normalizedPhrase(option.text) === learned);
  if (exact) return exact;

  const answerWords = normalizedWords(answer);
  return options.find((option) => {
    const optionWords = normalizedWords(option.text);
    if (!optionWords.length || optionWords.length > answerWords.length) return false;
    return answerWords.some((_word, start) =>
      optionWords.every((word, offset) => answerWords[start + offset] === word));
  }) || null;
}

function extractMissingText(answer, context = {}) {
  const answerTokens = originalWordTokens(answer);
  if (!answerTokens.length) return "";
  const answerWords = answerTokens.map((token) => normalizedPhrase(token));
  const beforeWords = normalizedWords(context.before);
  const afterWords = normalizedWords(context.after);

  if (beforeWords.length && !beforeWords.every((word, index) => answerWords[index] === word)) return "";
  if (afterWords.length && !afterWords.every((word, offset) =>
    answerWords[answerWords.length - afterWords.length + offset] === word)) return "";

  const end = answerTokens.length - afterWords.length;
  if (end <= beforeWords.length) return "";
  return answerTokens.slice(beforeWords.length, end).join(" ");
}

function originalWordTokens(value) {
  return String(value || "")
    .replace(/[\u2018\u2019]/g, "'")
    .match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) || [];
}

function normalizedWords(value) {
  const phrase = normalizedPhrase(value);
  return phrase ? phrase.split(" ") : [];
}

function normalizedPhrase(value) {
  return String(value || "")
    .replace(/[\u2018\u2019]/g, "'")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizeToken(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase();
}

async function requestOllama(input, ollamaModel, schema, systemPrompt, runtime = {}) {
  const response = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: ollamaModel,
      stream: false,
      think: runtime.think ?? false,
      format: schema,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: typeof input === "string" ? input : JSON.stringify(input) }
      ],
      options: {
        temperature: 0,
        num_ctx: runtime.numCtx ?? 8192,
        num_predict: runtime.numPredict ?? 700
      },
      keep_alive: "30m"
    })
  });

  const data = await response.json().catch(() => ({}));
  if (response.status === 403) {
    throw new Error("O Ollama bloqueou a extensão (HTTP 403). Configure OLLAMA_ORIGINS e reinicie completamente o Ollama.");
  }
  if (!response.ok) {
    if (runtime.think && !runtime.didFallback && /think|reason/i.test(data.error || "")) {
      return retryWithoutThinking(input, ollamaModel, schema, systemPrompt, runtime);
    }
    throw new Error(data.error || `Ollama respondeu com HTTP ${response.status}.`);
  }
  const raw = data?.message?.content;
  if (!raw) {
    if (runtime.think && !runtime.didFallback) {
      return retryWithoutThinking(input, ollamaModel, schema, systemPrompt, runtime);
    }
    throw new Error("O modelo local não devolveu uma solução.");
  }
  let solution;
  try {
    solution = JSON.parse(raw);
  } catch (cause) {
    if (runtime.think && !runtime.didFallback) {
      return retryWithoutThinking(input, ollamaModel, schema, systemPrompt, runtime);
    }
    throw cause;
  }
  if (!Array.isArray(solution.actions) && !Array.isArray(solution.answerTokens) &&
      typeof solution.selectedText !== "string" && typeof solution.answerText !== "string" &&
      typeof solution.fullTranslation !== "string") {
    if (runtime.think && !runtime.didFallback) {
      return retryWithoutThinking(input, ollamaModel, schema, systemPrompt, runtime);
    }
    throw new Error("Formato de solução local inválido.");
  }
  return solution;
}

function retryWithoutThinking(input, ollamaModel, schema, systemPrompt, runtime) {
  return requestOllama(input, ollamaModel, schema, systemPrompt, {
    ...runtime,
    think: false,
    numPredict: 1200,
    didFallback: true
  });
}

function humanizeError(cause) {
  const message = cause?.message || "Erro desconhecido.";
  if (/failed to fetch|networkerror|load failed/i.test(message)) {
    return "Não conectei ao Ollama. Instale/inicie o Ollama e permita chrome-extension://* em OLLAMA_ORIGINS.";
  }
  if (/403|bloqueou a extensao|bloqueou a extensão/i.test(message)) {
    return "Ollama bloqueou a extensão (403). Execute o configurador e depois feche e reabra completamente o Ollama.";
  }
  if (/not found|model.*missing/i.test(message)) return `Modelo local não encontrado. ${message}`;
  return message;
}
