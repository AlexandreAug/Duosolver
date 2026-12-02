importScripts("shared.js", "background-ollama.js", "background-validators.js", "background-learning.js");

const { MESSAGES, MODELS } = DuoSolverShared;
const PERFORMANCE_ALARM_NAME = "duosolver-performance-minute";
const PERFORMANCE_EVENT_LIMIT = 2000;
const PERFORMANCE_LOG_LIMIT = 1440;

// O popup tradicional fecha ao perder o foco. O Side Panel mantém a interface
// aberta e deixa o Chrome oferecer o alfinete nativo no topo do painel.
if (typeof chrome.sidePanel?.setPanelBehavior === "function") {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

// Ollama emits JSON keys in schema order. Put the reasoning and the complete
// sentence BEFORE the answer, so the model decides the meaning first and only
// then commits to tokens/options. Confidence and note always come last.
const WORD_BANK_SCHEMA = {
  type: "object",
  properties: {
    reasoning: { type: "string", maxLength: 400 },
    completedSentence: { type: "string", minLength: 1, maxLength: 600 },
    answerTokens: {
      type: "array",
      minItems: 1,
      maxItems: 30,
      items: { type: "string" }
    },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    note: { type: "string", maxLength: 200 }
  },
  required: ["reasoning", "completedSentence", "answerTokens", "confidence", "note"]
};

const MULTIPLE_CHOICE_SCHEMA = {
  type: "object",
  properties: {
    reasoning: { type: "string", maxLength: 400 },
    completedSentence: { type: "string", maxLength: 500 },
    selectedText: { type: "string" },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    note: { type: "string", maxLength: 160 }
  },
  required: ["reasoning", "completedSentence", "selectedText", "confidence", "note"]
};

const MATCHING_SCHEMA = {
  type: "object",
  properties: {
    actions: {
      type: "array",
      minItems: 4,
      maxItems: 40,
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["click"] },
          id: { type: "string" },
          value: { type: "string", maxLength: 0 }
        },
        required: ["type", "id", "value"]
      }
    },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    note: { type: "string", maxLength: 160 }
  },
  required: ["actions", "confidence", "note"]
};

const DIRECT_VOCABULARY_SCHEMA = {
  type: "object",
  properties: {
    selectedText: { type: "string" }
  },
  required: ["selectedText"]
};

const TEXT_ANSWER_SCHEMA = {
  type: "object",
  properties: {
    reasoning: { type: "string", maxLength: 400 },
    answerText: { type: "string", minLength: 1, maxLength: 500 },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    note: { type: "string", maxLength: 160 }
  },
  required: ["reasoning", "answerText", "confidence", "note"]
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

const CLOZE_REPAIR_SCHEMA = {
  type: "object",
  properties: {
    answerText: { type: "string", minLength: 1, maxLength: 500 },
    completedSentence: { type: "string", minLength: 1, maxLength: 600 },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    note: { type: "string", maxLength: 120 }
  },
  required: ["answerText", "completedSentence", "confidence", "note"]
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

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if ([MESSAGES.learn, MESSAGES.lookup, MESSAGES.clearMemory].includes(message?.type)) {
    if (message.type === MESSAGES.learn) {
      recordPerformanceEvent({
        type: "feedback",
        outcome: message.event?.outcome || "unknown",
        corrected: Boolean(message.event?.correction),
        exerciseType: message.event?.descriptor?.exerciseType || "unknown",
        targetLanguage: message.event?.descriptor?.direction || "unknown",
        createdAt: Date.now()
      });
    }
    const operation = message.type === MESSAGES.learn ? DuoSolverLearning.learn(message.event)
      : message.type === MESSAGES.lookup ? DuoSolverLearning.lookup(message.key, message.descriptor)
      : DuoSolverLearning.clear();
    operation.then((result) => sendResponse({ ok: true, result }))
      .catch((cause) => sendResponse({ ok: false, error: humanizeError(cause) }));
    return true;
  }
  if (message?.type === MESSAGES.solve) {
    const execution = DuoSolverOllama.begin(sender.tab?.id, message.requestId);
    const started = Date.now();
    execution.metrics = { calls: 0, models: [], thinkingCalls: 0 };
    let outcome = 'error';
    solve(message.snapshot, execution)
      .then((solution) => { outcome = 'solved'; sendResponse({ ok: true, solution }); })
      .catch((cause) => sendResponse({ ok: false, error: humanizeError(cause) }))
      .finally(() => {
        execution.finish();
        recordDiagnostic({ exerciseType: message.snapshot?.exerciseType || 'unknown', targetLanguage: message.snapshot?.targetLanguage || '', durationMs: Date.now() - started,
          ...execution.metrics, outcome: execution.signal.aborted ? 'cancelled' : outcome, createdAt: Date.now() });
      });
    return true;
  }

  if (message?.type === MESSAGES.cancelSolve) {
    sendResponse({ ok: true, cancelled: DuoSolverOllama.cancel(sender.tab?.id, message.requestId) });
    return false;
  }

  if (message?.type === MESSAGES.testOllama) {
    testOllama(message.model)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((cause) => sendResponse({ ok: false, error: humanizeError(cause) }));
    return true;
  }

  return false;
});

async function testOllama(requestedModel) {
  return DuoSolverOllama.testModel(requestedModel || MODELS.accurate);
}

async function solve(snapshot, execution = {}) {
  const manifestVersion = chrome.runtime.getManifest?.().version;
  const expectedVersion = String(manifestVersion || DuoSolverShared.VERSION);
  if (snapshot?.clientVersion !== expectedVersion) {
    throw new Error('ERRO 300 - A aba está usando uma versão antiga do DuoSolver. Recarregue a extensão e a aba do Duolingo.');
  }
  const ask = (input, model, schema, systemPrompt, runtime = {}) => {
    if (execution.metrics) {
      execution.metrics.calls += 1;
      execution.metrics.thinkingCalls += Number(Boolean(runtime.think));
      if (!execution.metrics.models.includes(model)) execution.metrics.models.push(model);
    }
    return requestOllama(input, model, schema, systemPrompt, {
      ...runtime, signal: execution.signal, onMetrics: (call) => accumulateCallMetrics(execution.metrics, call)
    });
  };
  const saved = await chrome.storage.local.get({
    ollamaModel: MODELS.accurate,
    ollamaFastVocabularyModel: ""
  });
  const ollamaModel = saved.ollamaModel || MODELS.accurate;
  let solution;
  if (snapshot?.exerciseType === "matching" && snapshot.matchingCards?.length) {
    solution = await solveMatching(snapshot, ollamaModel, ask);
  } else if (snapshot?.exerciseType === "multiple_choice" && snapshot.multipleChoiceOptions?.length) {
    solution = await solveMultipleChoice(snapshot, ollamaModel, saved.ollamaFastVocabularyModel || ollamaModel, ask);
  } else if (snapshot?.exerciseType === "word_bank" && snapshot.wordBankTokens?.length) {
    solution = await solveWordBank(snapshot, ollamaModel, ask);
  } else if (snapshot?.exerciseType === "text_input" && snapshot.writableElement?.id) {
    solution = await solveTextInput(snapshot, ollamaModel, ask);
  } else {
    throw new Error(`ERRO 301 - Não reconheci os controles deste exercício (${snapshot?.exerciseType || "sem classificação"}). Exporte Memória e diagnóstico no painel para identificar o formato real.`);
  }
  // Memory answers are official Duolingo answers. A thinking review that
  // re-solved the exercise and reached the same answer already is the
  // independent check; a third call would only add latency.
  if (solution.confirmedMemory || solution.reviewAgreed) return solution;
  return verifyBeforeExecution(snapshot, solution, ollamaModel, ask);
}

function accumulateCallMetrics(metrics, call) {
  if (!metrics || !call) return;
  metrics.promptTokens = (metrics.promptTokens || 0) + call.promptTokens;
  metrics.outputTokens = (metrics.outputTokens || 0) + call.outputTokens;
  metrics.loadMs = (metrics.loadMs || 0) + call.loadMs;
  metrics.ollamaMs = (metrics.ollamaMs || 0) + call.totalMs;
  metrics.maxPromptTokens = Math.max(metrics.maxPromptTokens || 0, call.promptTokens);
  // A load above one second means Ollama (re)loaded the model for this call.
  metrics.modelLoads = (metrics.modelLoads || 0) + Number(call.loadMs > 1000);
  metrics.truncatedOutputs = (metrics.truncatedOutputs || 0) + Number(call.doneReason === "length");
  // The prompt filled the whole context window, so Ollama cut part of it.
  metrics.contextOverflows = (metrics.contextOverflows || 0) +
    Number(call.promptTokens >= (DuoSolverOllama.NUM_CTX || 8192));
}

// Text form of the proposed answer, so the reviewer compares words instead
// of opaque element IDs, and the code can check agreement deterministically.
function proposedAnswerText(snapshot, solution) {
  const actions = Array.isArray(solution?.actions) ? solution.actions : [];
  if (snapshot?.exerciseType === "text_input") return String(actions[0]?.value || "");
  if (snapshot?.exerciseType === "multiple_choice") {
    const option = (snapshot.multipleChoiceOptions || []).find((item) => item.id === actions[0]?.id);
    return option?.text || "";
  }
  if (snapshot?.exerciseType === "word_bank") {
    const byId = new Map((snapshot.wordBankTokens || []).map((token) => [token.id, token.text]));
    return actions.map((action) => byId.get(action.id) || "").filter(Boolean).join(" ");
  }
  return "";
}

function sameAnswer(left, right) {
  const a = normalizeAnswer(left);
  return Boolean(a) && a === normalizeAnswer(right);
}

const VERIFY_SCHEMA = {
  type: "object",
  properties: {
    independentAnswer: { type: "string", maxLength: 600 },
    approved: { type: "boolean" },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    note: { type: "string", maxLength: 300 }
  },
  required: ["independentAnswer", "approved", "confidence", "note"]
};

// Approval no longer rests on the model's self-reported confidence alone.
// The reviewer writes its own answer first; if it matches the proposal word
// for word, that agreement is the evidence. A different but acceptable
// wording (translations have many valid forms) still needs approved=true
// and a high confidence.
const VERIFY_MIN_CONFIDENCE_WITHOUT_AGREEMENT = 0.9;

async function verifyBeforeExecution(snapshot, solution, model, ask = requestOllama) {
  const proposedText = proposedAnswerText(snapshot, solution);
  const answerKind = snapshot.exerciseType === "text_input"
    ? (snapshot.textEntryMode === "cloze" ? "only the words typed inside the blank, without the fixed text around it" : "the complete text typed in the field")
    : snapshot.exerciseType === "multiple_choice" ? "the exact text of the option you would select"
    : snapshot.exerciseType === "word_bank" ? "the bank words you would click, in order, joined by spaces"
    : "an empty string (pairs are judged from the IDs)";
  const reviewed = await ask(`Review this exercise BEFORE any clicks, typing or submission. A wrong answer costs the user a life.
EXERCISE_JSON:
${JSON.stringify({ type: snapshot.exerciseType, lines: snapshot.challengePromptLines || snapshot.exercisePromptLines,
    targetLanguage: requestedTargetLanguage(snapshot), field: snapshot.writableElement?.context,
    tokens: snapshot.wordBankTokens, options: snapshot.multipleChoiceOptions, cards: snapshot.matchingCards,
    storyContext: snapshot.storyContext, audioWordBankPrompt: snapshot.audioWordBankPrompt, rejectedAnswers: snapshot.rejectedAnswers })}
PROPOSED_SOLUTION_JSON:
${JSON.stringify(solution)}
PROPOSED_ANSWER_TEXT:
${JSON.stringify(proposedText)}
First solve the exercise yourself from the visible evidence and write in independentAnswer ${answerKind}. Then compare it with the proposal. Check every meaning unit, tense, quantity, negation, fixed text, token order and selected ID. Set approved=true only if the proposal is a correct answer: either it matches your answer or it is an equally correct wording of the same meaning. If audio or any other missing information is essential, or a materially different answer is equally plausible, set approved=false. Never guess to keep the automation moving. Self-reported confidence in the proposal is not evidence. Do not propose replacement actions.`, model, VERIFY_SCHEMA,
    'You are a conservative accuracy reviewer. Preserve the user’s limited lives: abstain when evidence is incomplete or ambiguous. Return only the requested JSON.',
    { think: true });
  const confidence = Number(reviewed.confidence);
  const validConfidence = Number.isFinite(confidence) && confidence >= 0 && confidence <= 1;
  const agreed = Boolean(proposedText) && sameAnswer(reviewed.independentAnswer, proposedText);
  const approved = reviewed.approved === true && validConfidence &&
    (agreed || confidence >= VERIFY_MIN_CONFIDENCE_WITHOUT_AGREEMENT);
  if (!approved) {
    throw new Error('ERRO 321 - A revisão não confirmou a resposta com segurança. A automação pausou antes de responder; resolva ou confira manualmente.');
  }
  return { ...solution, independentlyReviewed: true, reviewAgreed: agreed, confidence };
}

async function solveMatching(snapshot, ollamaModel, ask = requestOllama) {
  const cards = (snapshot.matchingCards || []).filter((card) => card?.id && card.text);
  if (cards.length < 4 || cards.length > 20 || cards.length % 2 !== 0) {
    throw new Error("ERRO 302 - Não encontrei um número válido de cartões para combinar.");
  }
  const schema = structuredClone(MATCHING_SCHEMA);
  schema.properties.actions.items.properties.id.enum = cards.map((card) => card.id);
  const prompt = `Combine os pares desta atividade do Duolingo. Cada cartão tem um texto e uma identificação opaca.

MATCHING_CARDS_JSON:
${JSON.stringify(cards)}

Escolha os pares pelo significado, traduzindo mentalmente quando necessário. Retorne actions com dois cliques consecutivos para cada par correto. Use cada cartão exatamente uma vez, não repita identificações e não clique em controles de progresso. O campo value deve ser sempre uma string vazia.`;
  const result = await ask(
    prompt,
    ollamaModel,
    schema,
    "Você resolve atividades de associação. Encontre todos os pares de tradução e retorne somente cliques nos cartões fornecidos, dois por par.",
    { think: false, numPredict: 700 }
  );
  const actions = Array.isArray(result.actions) ? result.actions : [];
  if (actions.length !== cards.length || actions.length % 2 !== 0) {
    throw new Error("ERRO 303 - O modelo não devolveu todos os pares da atividade.");
  }
  const validIds = new Set(cards.map((card) => card.id));
  const seenIds = new Set();
  for (const action of actions) {
    if (action?.type !== "click" || !validIds.has(action.id) || seenIds.has(action.id)) {
      throw new Error("ERRO 304 - O modelo repetiu ou inventou um cartão na associação.");
    }
    seenIds.add(action.id);
  }
  return {
    actions: actions.map((action) => ({ type: "click", id: action.id, value: "" })),
    confidence: Number(result.confidence) || 0,
    note: result.note || "Pares selecionados por significado."
  };
}

async function solveTextInput(snapshot, ollamaModel, ask = requestOllama) {
  const isCloze = snapshot.textEntryMode === "cloze";
  const targetLanguage = requestedTargetLanguage(snapshot);
  if (!isCloze && snapshot.preferredAnswer && !DuoSolverValidators.answerLikelyWrongLanguage(snapshot, snapshot.preferredAnswer)) {
    return {
      actions: [{ type: "fill", id: snapshot.writableElement.id, value: snapshot.preferredAnswer }],
      confidence: 1,
      note: "Resposta oficial aprendida do Duolingo.",
      confirmedMemory: true
    };
  }

  const learnedMissingText = isCloze && extractMissingText(snapshot.preferredAnswer, snapshot.writableElement.context)
    ? normalizeClozeAnswer(snapshot.preferredAnswer, snapshot.writableElement.context)
    : "";
  if (learnedMissingText && !DuoSolverValidators.answerLikelyWrongLanguage(snapshot, learnedMissingText)) {
    assertTextNotRejected(learnedMissingText, snapshot);
    return {
      actions: [{ type: "fill", id: snapshot.writableElement.id, value: learnedMissingText }],
      confidence: 1,
      note: "Trecho oficial aprendido do Duolingo.",
      confirmedMemory: true
    };
  }

  if (isCloze) return solveClozeTextInput({ ...snapshot, preferredAnswer: "" }, ollamaModel, ask);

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

SIMILAR_CORRECTED_EXAMPLES_JSON:
${JSON.stringify(snapshot.learningExamples || [])}

RETRY_CONTEXT:
${JSON.stringify({ level: snapshot.retryLevel || 0, previousAttempt: snapshot.previousAttempt || "" })}

TRANSLATION_RULE:
Translate the meaning of the complete source sentence into one natural sentence in TARGET_LANGUAGE. Never translate word by word or keep source-language word order (Portuguese "carro vermelho" is English "red car", not "car red"). Preserve idioms, contractions, articles, prepositions, agreement, tense and every meaning unit.
In reasoning, state in at most two short sentences the source meaning units (subject, verb and tense, objects, modifiers, negation, time and place) and how they map to TARGET_LANGUAGE.

Entry mode: ${isCloze ? "complete only the missing blank" : "write the full requested translation"}.

TARGET_LANGUAGE: ${targetLanguage || "Not stated explicitly; infer it from the instruction, never from the language of the instruction itself."}
Hard language rule: the answerText MUST be written in TARGET_LANGUAGE. The language used by the instruction is not the answer language.

Decision procedure:
1. Identify the complete source sentence and the partial target sentence containing the field.
2. Produce a complete, faithful target sentence before deciding what belongs in the field.
3. Preserve every source meaning unit, especially time, place, quantity, degree, negation, and cause. Never omit a final location phrase such as "no centro da cidade" ("downtown").
4. Remove only the exact target text already shown in context.before and context.after.
5. Return in answerText exactly the remaining text that must be typed INSIDE the empty field.

${isCloze ? "Do not repeat the words already shown before or after the blank." : "Return the complete translation, without explanations."} If a preferred answer is present, it is authoritative. Before returning, verify that translating answerText together with the fixed context accounts for the whole source sentence.`;
  const result = await ask(
    prompt,
    ollamaModel,
    TEXT_ANSWER_SCHEMA,
    "You solve language-learning text fields faithfully. First account for every part of the source sentence, then return only the text that belongs inside the actual answer field. Never click or repeat translation hints.",
    { think: false, numPredict: 500 }
  );
  const draftAnswer = String(result.answerText || "").trim();
  const reviewed = DuoSolverValidators.textNeedsReview(snapshot, result, draftAnswer, false)
    ? await reviewTextAnswer(snapshot, draftAnswer, ollamaModel, false, ask)
    : { answerText: draftAnswer, confidence: result.confidence, changed: false };
  const answerText = reviewed.answerText;
  if (!answerText) throw new Error("ERRO 305 - O modelo não informou o texto para o campo da resposta.");
  if (DuoSolverValidators.answerLikelyWrongLanguage(snapshot, answerText)) {
    throw new Error(`ERRO 306 - A resposta gerada não está no idioma solicitado (${targetLanguage || "idioma do exercício"}); tentativa bloqueada.`);
  }
  assertTextNotRejected(answerText, snapshot);
  return {
    actions: [{ type: "fill", id: snapshot.writableElement.id, value: answerText }],
    reviewAgreed: Boolean(reviewed.reviewed) && sameAnswer(draftAnswer, answerText),
    confidence: Math.min(Number(result.confidence) || 0, Number(reviewed.confidence) || 0),
    note: reviewed.changed ? "Resposta textual corrigida pela revisão local." : result.note
  };
}

async function solveClozeTextInput(snapshot, ollamaModel, ask = requestOllama) {
  const context = snapshot.writableElement.context || {};
  const targetLanguage = requestedTargetLanguage(snapshot);
  if (!context.before && !context.after) {
    throw new Error("ERRO 307 - Não consegui identificar o texto fixo ao redor da lacuna; a resposta foi bloqueada para não preencher a frase inteira.");
  }
  const prompt = `Complete the missing field in this visible Duolingo sentence.

SOURCE_AND_INSTRUCTION_LINES_JSON:
${JSON.stringify(snapshot.challengePromptLines || snapshot.exercisePromptLines || [])}

REQUIRED_PREFIX:
${JSON.stringify(context.before || "")}

REQUIRED_SUFFIX:
${JSON.stringify(context.after || "")}

TARGET_LANGUAGE: ${targetLanguage || "Not stated explicitly; infer it from the instruction, never from the language of the instruction itself."}
Hard language rule: fullTranslation MUST be written in TARGET_LANGUAGE. The language used by the instruction is not the answer language.

DUOLINGO_PREFERRED_ANSWER:
${snapshot.preferredAnswer ? JSON.stringify(snapshot.preferredAnswer) : "null"}

REJECTED_ANSWERS_JSON:
${JSON.stringify(snapshot.rejectedAnswers || [])}

SIMILAR_CORRECTED_EXAMPLES_JSON:
${JSON.stringify(snapshot.learningExamples || [])}

RETRY_CONTEXT:
${JSON.stringify({ level: snapshot.retryLevel || 0, previousAttempt: snapshot.previousAttempt || "" })}

Translate the entire source sentence into fullTranslation, including its subject and all proper names. The complete translation must start with REQUIRED_PREFIX and end with REQUIRED_SUFFIX, each exactly once. Do not return just the blank. The application will extract the missing span from your complete translation. For example, with source "Fernanda se preocupa com a família dela às vezes." and suffix "about her family sometimes.", return "Fernanda worries about her family sometimes." Preserve every fact in the source.`;
  let result = await ask(
    prompt,
    ollamaModel,
    FULL_TRANSLATION_SCHEMA,
    "Translate the entire sentence faithfully, preserving the subject and proper names and the required fixed prefix and suffix.",
    { think: false, numPredict: 500 }
  );
  let draftAnswer = extractMissingText(result.fullTranslation, context);
  const initialProposal = String(result.fullTranslation || "").slice(0, 600);
  if (!draftAnswer) {
    // A natural paraphrase may omit the literal fixed ending, or the model
    // may return only the missing span. Ask for a constrained repair before
    // rejecting it; never append the fixed text to an unverified proposal.
    result = await ask(
      `STRUCTURAL_REPAIR: Fill only the editable blank in this Duolingo translation.
SOURCE_AND_INSTRUCTION_LINES_JSON:
${JSON.stringify(snapshot.challengePromptLines || snapshot.exercisePromptLines || [])}
TARGET_LANGUAGE: ${targetLanguage || "Infer from the fixed text around the blank"}
FIXED_TEXT_BEFORE_FIELD: ${JSON.stringify(context.before || "")}
FIXED_TEXT_AFTER_FIELD: ${JSON.stringify(context.after || "")}
PREVIOUS_UNALIGNED_PROPOSAL: ${JSON.stringify(initialProposal)}
REJECTED_ANSWERS_JSON: ${JSON.stringify(snapshot.rejectedAnswers || [])}

Return answerText containing ONLY the missing words to type in the field. Return completedSentence containing the complete translation made from FIXED_TEXT_BEFORE_FIELD + answerText + FIXED_TEXT_AFTER_FIELD. Include each fixed span once in its assigned position. These two outputs must agree. The fixed words are already on screen and cannot be changed or paraphrased. Preserve the whole source meaning, including quantities, tense, subject and negation. For example, with fixed prefix "They bought" and source meaning "Eles compraram três livros.", answerText is "three books" and completedSentence is "They bought three books." Do not return a full sentence inside answerText.`,
      ollamaModel,
      CLOZE_REPAIR_SCHEMA,
      "Solve the missing span, then verify the complete translation against the source. Return only the requested JSON with answerText and completedSentence.",
      { think: false, numPredict: 500 }
    );
    const aligned = extractMissingText(result.completedSentence, context);
    draftAnswer = aligned && DuoSolverShared.answerIdentity(aligned) === DuoSolverShared.answerIdentity(result.answerText)
      ? aligned : "";
  }
  if (!draftAnswer) {
    try {
      await chrome.storage.local.set({ lastClozeDiagnostic: {
        version: DuoSolverShared.VERSION, code: 308, targetLanguage,
        context: { before: context.before || "", after: context.after || "" },
        sourceLines: (snapshot.challengePromptLines || snapshot.exercisePromptLines || []).slice(0, 20),
        initialProposal, repairedAnswer: String(result.answerText || "").slice(0, 500),
        repairedSentence: String(result.completedSentence || "").slice(0, 600), createdAt: Date.now()
      } });
    } catch (_cause) { /* Diagnostic storage must not mask the original error. */ }
    throw new Error("ERRO 308 - O modelo não produziu um trecho válido para a lacuna.");
  }
  const reviewed = DuoSolverValidators.textNeedsReview(snapshot, result, draftAnswer, true)
    ? await reviewTextAnswer(snapshot, draftAnswer, ollamaModel, true, ask)
    : { answerText: draftAnswer, confidence: result.confidence, changed: false };
  const answerText = normalizeClozeAnswer(reviewed.answerText, context);
  if (!extractMissingText(`${context.before || ""} ${answerText} ${context.after || ""}`, context)) {
    throw new Error("ERRO 309 - A revisão devolveu uma frase completa em vez do trecho da lacuna; tentativa bloqueada.");
  }
  if (DuoSolverValidators.answerLikelyWrongLanguage(snapshot, answerText)) {
    throw new Error(`ERRO 306 - A resposta gerada não está no idioma solicitado (${targetLanguage || "idioma do exercício"}); tentativa bloqueada.`);
  }
  assertTextNotRejected(answerText, snapshot);
  return {
    actions: [{ type: "fill", id: snapshot.writableElement.id, value: answerText }],
    reviewAgreed: Boolean(reviewed.reviewed) && sameAnswer(draftAnswer, answerText),
    confidence: Math.min(Number(result.confidence) || 0, Number(reviewed.confidence) || 0),
    note: reviewed.changed ? "Trecho da lacuna corrigido pela revisão local." : result.note
  };
}

function normalizeClozeAnswer(answer, context = {}) {
  let text = String(answer || "").trim();
  if (!text) return "";
  // O modelo às vezes repete o trecho fixo mais de uma vez. Remova as
  // ocorrências sucessivas até sobrar apenas o texto que pertence à lacuna.
  for (let pass = 0; pass < 4; pass += 1) {
    const extracted = extractMissingText(text, context);
    if (!extracted || normalizedPhrase(extracted) === normalizedPhrase(text)) break;
    text = extracted.trim();
  }
  return text;
}

async function reviewTextAnswer(snapshot, draftAnswer, ollamaModel, isCloze, ask = requestOllama) {
  if (!draftAnswer || draftAnswer.length > 500) {
    throw new Error("ERRO 310 - A primeira solução textual ficou vazia ou inválida.");
  }
  const context = snapshot.writableElement?.context || {};
  const result = await ask(
    `Review a proposed answer for a visible Duolingo writing exercise and correct it when necessary.

INSTRUCTION_AND_SOURCE_LINES_JSON:
${JSON.stringify(snapshot.challengePromptLines || snapshot.exercisePromptLines || [])}

FIXED_TEXT_BEFORE_FIELD:
${JSON.stringify(context.before || "")}

FIXED_TEXT_AFTER_FIELD:
${JSON.stringify(context.after || "")}

TARGET_LANGUAGE: ${requestedTargetLanguage(snapshot) || "Infer from the exercise instruction"}

PROPOSED_FIELD_TEXT:
${JSON.stringify(draftAnswer)}

REJECTED_ANSWERS_JSON:
${JSON.stringify(snapshot.rejectedAnswers || [])}

SIMILAR_CORRECTED_EXAMPLES_JSON:
${JSON.stringify(snapshot.learningExamples || [])}

The answerText must contain exactly what belongs inside the editable field, in the requested target language. ${isCloze ? "Do not repeat FIXED_TEXT_BEFORE_FIELD or FIXED_TEXT_AFTER_FIELD." : "Return the complete requested translation."} Preserve every fact, tense, negation, relation and modifier from the source. Never return an instruction, explanation, source-language sentence, JSON fragment, or rejected answer. Set changed=true only if you corrected the proposal.`,
    ollamaModel,
    TEXT_REVIEW_SCHEMA,
    "You are the final accuracy reviewer for a language-learning answer. Return only a corrected field value and review metadata. Do not accept nonsense or text copied from the instruction.",
    { think: true }
  );
  let answerText = String(result.answerText || "").trim();
  if (isCloze) {
    // Review models occasionally return the complete sentence even though
    // the schema asks for the field value. Normalize that harmlessly before
    // it reaches the page, otherwise the fixed prefix is duplicated.
    answerText = normalizeClozeAnswer(answerText, context);
  }
  if (!answerText || !/[\p{L}\p{N}]/u.test(answerText)) {
    throw new Error("ERRO 311 - A revisão local não produziu uma resposta textual válida.");
  }
  assertTextNotRejected(answerText, snapshot);
  return { ...result, answerText, reviewed: true };
}

async function solveMultipleChoice(snapshot, ollamaModel, fastVocabularyModel = ollamaModel, ask = requestOllama) {
  const options = snapshot.multipleChoiceOptions;
  const unselectedOptions = options.filter((option) => !option.selected);
  const learnedOption = findLearnedOption(snapshot.preferredAnswer, unselectedOptions);
  if (learnedOption) {
    return {
      actions: [{ type: "click", id: learnedOption.id, value: "" }],
      confidence: 1,
      note: "Resposta oficial aprendida do Duolingo.",
      confirmedMemory: true
    };
  }
  const allowedOptions = unselectedOptions.filter((option) => !isRejectedAnswerValue(option.text, snapshot));
  if (!allowedOptions.length) {
    throw new Error("ERRO 312 - Todas as alternativas disponíveis já foram rejeitadas pelo Duolingo; intervenção necessária.");
  }
  const directVocabularyTerm = extractDirectVocabularyTerm(snapshot);
  if (directVocabularyTerm && !snapshot.mistakeCount && !snapshot.retryLevel) {
    return solveDirectVocabularyChoice(
      snapshot,
      directVocabularyTerm,
      allowedOptions,
      ollamaModel,
      fastVocabularyModel,
      ask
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

SIMILAR_CORRECTED_EXAMPLES_JSON:
${JSON.stringify(snapshot.learningExamples || [])}

RETRY_CONTEXT:
${JSON.stringify({ level: snapshot.retryLevel || 0, previousAttempt: snapshot.previousAttempt || "" })}

Decision procedure:
1. If there is a blank, substitute each option into it. If this is a story or dialogue question, read the visible passage and answer the question from that context.
1a. Some sentence-completion screens contain several blanks. ALREADY_SELECTED_OPTIONS_JSON contains words already placed into earlier blanks. Never select them again; choose the next word required by the still-incomplete sentence.
2. Reject any option contradicted by the passage or that makes the completed target sentence ungrammatical.
3. Among the remaining options, choose the one matching the source meaning or story facts.
4. In English, a word ending in apostrophe-s is possessive or a contraction. It cannot act as a standalone time adverb after a completed noun phrase (for example, "the letter tomorrow's" is invalid, while "the letter tomorrow" is valid).
5. Write the resulting complete sentence in completedSentence BEFORE choosing selectedText. For a reading-comprehension question without a blank, write a short answer containing the selected option text.
6. In reasoning, compare the options in at most two short sentences before deciding.

Return selectedText copied exactly from one unselected ANSWER_OPTIONS_JSON text value. Do not choose by list position: independently evaluate all options, including the second and third. The completed target sentence is decisive. Never choose a navigation, exit, close, skip, or lesson control.`;
  const result = await ask(
    prompt,
    ollamaModel,
    schema,
    "You solve vocabulary and sentence-completion multiple-choice questions. Select exactly one supplied answer text using meaning and grammar. Only option texts in the schema are allowed.",
    { think: false, numPredict: 700 }
  );
  const firstSelected = allowedOptions.find((option) =>
    normalizeToken(option.text) === normalizeToken(result.selectedText));
  if (!firstSelected) throw new Error("ERRO 313 - O modelo não escolheu uma das alternativas disponíveis.");
  const needsReview = DuoSolverValidators.choiceNeedsReview(snapshot, result, firstSelected.text);
  const reviewed = needsReview ? await ask(
    `${prompt}

FIRST_ANALYSIS_JSON:
${JSON.stringify(result)}

Independently solve the question again. Check every option against meaning, grammar and the visible context. Keep the first selection only if it survives this independent review; otherwise correct it.`,
    ollamaModel,
    schema,
    "You are the final independent reviewer for a Duolingo multiple-choice answer. Re-solve the problem and return exactly one supplied option. Accuracy is more important than speed.",
    { think: true }
  ) : result;
  const selected = allowedOptions.find((option) => normalizeToken(option.text) === normalizeToken(reviewed.selectedText));
  if (!selected) {
    throw new Error("ERRO 313 - O modelo não escolheu uma das alternativas disponíveis.");
  }
  assertNotRejected(selected.text, snapshot);
  return {
    actions: [{ type: "click", id: selected.id, value: "" }],
    reviewAgreed: needsReview && normalizeToken(result.selectedText) === normalizeToken(reviewed.selectedText),
    confidence: Math.min(Number(result.confidence) || 0, Number(reviewed.confidence) || 0),
    note: !needsReview
      ? "Alternativa aprovada pela validação estrutural."
      : (normalizeToken(result.selectedText) === normalizeToken(reviewed.selectedText)
        ? "A revisão condicional confirmou a alternativa."
        : "A revisão condicional corrigiu a primeira alternativa.")
  };
}

async function solveDirectVocabularyChoice(snapshot, term, allowedOptions, ollamaModel, fastVocabularyModel, ask = requestOllama) {
  const schema = structuredClone(DIRECT_VOCABULARY_SCHEMA);
  schema.properties.selectedText.enum = [...new Set(allowedOptions.map((option) => option.text))];
  const input = `Translate SOURCE_TERM and choose its exact equivalent from OPTIONS_JSON. Copy the chosen option exactly.\n\nSOURCE_TERM: ${JSON.stringify(term)}\nOPTIONS_JSON: ${JSON.stringify(allowedOptions.map((option) => option.text))}`;
  const systemPrompt = "Choose the exact translation of the supplied word or short phrase. Return only the constrained JSON field selectedText.";
  const runtime = { think: false, numPredict: 40 };
  let result;
  try {
    result = await ask(input, fastVocabularyModel, schema, systemPrompt, { ...runtime, fast: true });
  } catch (cause) {
    if (fastVocabularyModel === ollamaModel || !/model|not found|missing/i.test(cause?.message || "")) throw cause;
    result = await ask(input, ollamaModel, schema, systemPrompt, runtime);
  }
  const selected = allowedOptions.find((option) =>
    normalizeToken(option.text) === normalizeToken(result.selectedText));
  if (!selected) throw new Error("ERRO 314 - A tradução rápida não correspondeu a uma alternativa disponível.");
  assertNotRejected(selected.text, snapshot);

  return {
    actions: [{ type: "click", id: selected.id, value: "" }],
    confidence: 0.85,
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

async function solveWordBank(snapshot, ollamaModel, ask = requestOllama) {
  const tokens = snapshot.wordBankTokens;
  const learnedActions = DuoSolverValidators.answerLikelyWrongLanguage(snapshot, snapshot.preferredAnswer)
    ? null
    : mapLearnedAnswer(snapshot.preferredAnswer, tokens);
  if (learnedActions) {
    return {
      actions: learnedActions,
      confidence: 1,
      note: "Resposta oficial aprendida do Duolingo.",
      confirmedMemory: true
    };
  }
  const promptLines = snapshot.phraseBankPrompt && snapshot.phraseBankPromptLines?.length
    ? snapshot.phraseBankPromptLines
    : snapshot.phraseBankPrompt && snapshot.challengePromptLines?.length
    ? snapshot.challengePromptLines
    : snapshot.exercisePromptLines?.length
    ? snapshot.exercisePromptLines
    : [snapshot.pageText];
  const available = tokens.map((item) => item.text);
  const capitalizedStart = findUniqueCapitalizedToken(tokens);
  const wordBankSchema = structuredClone(WORD_BANK_SCHEMA);
  wordBankSchema.properties.answerTokens.items.enum = [...new Set(available)];
const prompt = snapshot.audioWordBankPrompt ? `Assemble the sentence using the visible text and word bank. No audio input is needed.

SENTENCE_ASSEMBLY_MODE:
The instruction may say to listen, but solve from the supplied text. Any visible sentence fragment is fixed context already on screen, not a sentence to translate. Select only the bank words needed to complete it in the same language. Do not repeat fixed words or invent unavailable tokens. If no fixed fragment is visible, arrange the bank into a natural sentence.

VISIBLE_INSTRUCTION_AND_CONTEXT_JSON:
${JSON.stringify(promptLines)}
AVAILABLE_TOKENS_JSON:
${JSON.stringify(available)}
DUOLINGO_PREFERRED_ANSWER:
${snapshot.preferredAnswer ? JSON.stringify(snapshot.preferredAnswer) : "null"}
REJECTED_ANSWERS_JSON:
${JSON.stringify(snapshot.rejectedAnswers || [])}
RETRY_CONTEXT:
${JSON.stringify({ level: snapshot.retryLevel || 0, previousAttempt: snapshot.previousAttempt || "" })}

In reasoning, say in one short sentence what the full sentence (fixed context plus your words) must say. Write completedSentence first, then answerTokens copied exactly from the bank, in the order to click them. Each occurrence can be used once. completedSentence must contain ONLY those selected bank words joined in that order, excluding all fixed context. Before returning, verify the grammar of the full sentence including the visible fixed context. Do not choose tokens based on their displayed order.` : `Translate the visible exercise using ONLY the supplied word-bank tokens.

TARGET_LANGUAGE: ${requestedTargetLanguage(snapshot) || "Not stated explicitly; infer it from the instruction, never from the instruction language."}
Hard language rule: answerTokens MUST form a natural answer in TARGET_LANGUAGE. Never answer in the language used by the instruction line.

INSTRUCTION_AND_SOURCE_LINES_JSON:
${JSON.stringify(promptLines)}

${snapshot.phraseBankPrompt ? `FULL_VISIBLE_STORY_AND_PROMPT:
${snapshot.pageText}

The final phrase-bank instruction and every blank in it are authoritative. Earlier dialogue is context for meaning; do not answer the dialogue itself.` : ""}

AVAILABLE_TOKENS_JSON:
${JSON.stringify(available)}

DUOLINGO_PREFERRED_ANSWER:
${snapshot.preferredAnswer ? JSON.stringify(snapshot.preferredAnswer) : "null"}

REJECTED_ANSWERS_JSON:
${JSON.stringify(snapshot.rejectedAnswers || [])}

SIMILAR_CORRECTED_EXAMPLES_JSON:
${JSON.stringify(snapshot.learningExamples || [])}

RETRY_CONTEXT:
${JSON.stringify({ level: snapshot.retryLevel || 0, previousAttempt: snapshot.previousAttempt || "" })}

UNIQUE_CAPITALIZED_START_CANDIDATE:
${capitalizedStart ? JSON.stringify(capitalizedStart.text) : "null"}

Hard constraints:
1. Every answerTokens item MUST be copied character-for-character from AVAILABLE_TOKENS_JSON.
2. Use each token at most once unless it appears more than once in AVAILABLE_TOKENS_JSON.
3. If DUOLINGO_PREFERRED_ANSWER is not null, it is authoritative. Reconstruct that exact answer with the available tokens and do not replace its words with synonyms.
4. Preserve EVERY source meaning unit: copulas, articles, nouns, adjectives, and relations. Do not shorten or summarize.
5. Translate each comma-separated source segment independently and preserve segment order. Tokens for the first segment must precede tokens for later segments.
6. Within each segment, use natural target-language grammar. In Portuguese, descriptive adjectives normally follow the noun.
7. When translating to Portuguese, English "his/her + noun" may map to "o/a + noun + dele/dela" when those tokens are offered.
8. Distractors may exist; omit only tokens that do not represent the source. Some exercises legitimately require every token.
9. Never preserve the displayed bank order unless it is coincidentally correct.
10. If a preferred translation needs an unavailable word, use the closest available equivalent.
11. If UNIQUE_CAPITALIZED_START_CANDIDATE is not null, it is the likely first word. Put it first unless the source meaning proves it is a distractor.
12. Write completedSentence (the natural target sentence) BEFORE answerTokens; answerTokens must spell that same sentence with the available tokens.
13. In reasoning, state in at most two short sentences the source meaning units (subject, verb and tense, objects, modifiers, negation, time and place) and how they map to TARGET_LANGUAGE.
14. Before returning JSON, verify token counts, complete meaning, segment order, and grammar.`;
  const result = await ask(
    prompt,
    ollamaModel,
    wordBankSchema,
    snapshot.audioWordBankPrompt
      ? "Complete the visible sentence from the closed word bank in the same language. Return only the missing bank tokens in grammatical order. Do not translate or repeat the fixed text."
      : "Solve Duolingo translations exactly. Preserve every semantic component and the source segment order. The word bank is a hard closed vocabulary: never invent a token, never copy its display order, and exclude only true distractors.",
    { think: false, numPredict: 900 }
  );
  const sourceText = extractWordBankSourceText(promptLines);
  const unavailableTokens = findUnavailableAnswerTokens(result.answerTokens, tokens);
  const needsReview = DuoSolverValidators.wordBankNeedsReview(snapshot, result, sourceText, tokens) || unavailableTokens.length > 0;
  const reviewed = needsReview ? await ask(
    `${prompt}

FIRST_ANSWER_TOKENS_JSON:
${JSON.stringify(result.answerTokens)}

UNAVAILABLE_FIRST_ANSWER_TOKENS_JSON:
${JSON.stringify(unavailableTokens)}

${snapshot.audioWordBankPrompt ? "Independently complete the visible sentence using only the missing bank words. Do not translate or repeat the fixed context." : "Independently translate the source again."} Verify every meaning unit, word order, agreement and token count. Return the corrected token sequence; it may equal the first sequence only after checking it completely.`,
    ollamaModel,
    wordBankSchema,
    "You are the final independent reviewer for a Duolingo word-bank translation. Reconstruct the exact translation using only available tokens. Accuracy is more important than speed.",
    { think: true }
  ) : result;
  const phraseActions = mapLearnedAnswer(reviewed.completedSentence, tokens);
  const actions = phraseActions || mapAnswerTokens(reviewed.answerTokens, tokens);
  if (!actions.length) throw new Error("ERRO 315 - O modelo não selecionou nenhuma palavra da resposta.");
  if (DuoSolverValidators.answerLikelyWrongLanguage(snapshot, actions.map((action) => tokens.find((token) => token.id === action.id)?.text || "").join(" "))) {
    throw new Error(`ERRO 316 - A resposta do banco não está no idioma solicitado (${requestedTargetLanguage(snapshot) || "idioma do exercício"}); tentativa bloqueada.`);
  }
  assertActionsNotRejected(actions, tokens, snapshot);
  const firstActions = needsReview && unavailableTokens.length === 0
    ? (mapLearnedAnswer(result.completedSentence, tokens) || safeMapAnswerTokens(result.answerTokens, tokens))
    : null;
  return {
    actions,
    reviewAgreed: Boolean(firstActions) &&
      JSON.stringify(firstActions.map((action) => action.id)) === JSON.stringify(actions.map((action) => action.id)),
    confidence: Math.min(Number(result.confidence) || 0, Number(reviewed.confidence) || 0),
    note: !needsReview
      ? "Tradução aprovada pela validação estrutural e pela composição da frase."
      : (JSON.stringify(result.answerTokens) === JSON.stringify(reviewed.answerTokens)
        ? "A revisão condicional confirmou a tradução."
        : "A revisão condicional corrigiu a primeira tradução.")
  };
}

function requestedTargetLanguage(snapshot) {
  return snapshot?.targetLanguage || DuoSolverShared.detectTargetLanguage([
    ...(snapshot?.challengePromptLines || []),
    ...(snapshot?.exercisePromptLines || [])
  ]) || DuoSolverShared.detectTextLanguage([
    snapshot?.writableElement?.context?.before || "",
    snapshot?.writableElement?.context?.after || ""
  ]);
}

function extractWordBankSourceText(promptLines) {
  const instructionPatterns = [
    "escreva em", "write in", "translate", "traduza", "traduzir", "escribe en",
    "complete a traducao", "complete the translation", "complete the next phrase", "complete the next sentence",
    "complete a proxima frase", "complete a frase seguinte", "forme a frase que voce ouvir",
    "form a sentence you hear", "build the sentence you hear"
  ];
  return (promptLines || [])
    .filter((line) => !instructionPatterns.some((pattern) =>
      normalizedPhrase(line).includes(normalizedPhrase(pattern))))
    .join(" ")
    .trim();
}

function normalizeAnswer(value) {
  return normalizeToken(value).replace(/[^\p{L}\p{N}']+/gu, " ").replace(/\s+/g, " ").trim();
}

function assertNotRejected(answer, snapshot) {
  if (isRejectedAnswerValue(answer, snapshot)) {
    throw new Error("ERRO 317 - O modelo repetiu uma resposta rejeitada pelo Duolingo. Uma nova análise é necessária.");
  }
}

function assertTextNotRejected(answer, snapshot) {
  const context = snapshot?.writableElement?.context || {};
  const completed = snapshot?.textEntryMode === "cloze"
    ? `${context.before || ""} ${answer || ""} ${context.after || ""}`.replace(/\s+([,.!?;:])/g, "$1")
    : answer;
  assertNotRejected(completed, snapshot);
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

function findUniqueCapitalizedToken(tokens) {
  const candidates = (tokens || []).filter((token) => {
    const firstLetter = String(token.text || "").match(/\p{L}/u)?.[0] || "";
    return firstLetter && firstLetter === firstLetter.toLocaleUpperCase() &&
      firstLetter !== firstLetter.toLocaleLowerCase();
  });
  return candidates.length === 1 ? candidates[0] : null;
}

function mapAnswerTokens(answerTokens, availableTokens) {
  if (!Array.isArray(answerTokens) || !answerTokens.length) {
    throw new Error("ERRO 318 - O modelo não formou uma resposta com o banco de palavras.");
  }
  const unused = [...availableTokens];
  return answerTokens.map((answer) => {
    const wanted = normalizeToken(answer);
    let index = unused.findIndex((item) => item.text === answer);
    if (index < 0) index = unused.findIndex((item) => normalizeToken(item.text) === wanted);
    if (index < 0) throw new Error(`ERRO 319 - O modelo usou uma palavra que não está disponível: ${answer}`);
    const [token] = unused.splice(index, 1);
    return { type: "click", id: token.id, value: "" };
  });
}

function safeMapAnswerTokens(answerTokens, availableTokens) {
  try { return mapAnswerTokens(answerTokens, availableTokens); } catch (_cause) { return null; }
}

function findUnavailableAnswerTokens(answerTokens, availableTokens) {
  const unused = [...(availableTokens || [])];
  return (Array.isArray(answerTokens) ? answerTokens : []).filter((answer) => {
    const wanted = normalizeToken(answer);
    const index = unused.findIndex((item) => item.text === answer || normalizeToken(item.text) === wanted);
    if (index < 0) return true;
    unused.splice(index, 1);
    return false;
  });
}

function mapLearnedAnswer(answer, availableTokens) {
  if (!normalizedWords(answer).length || !availableTokens?.length) return null;

  const candidates = [String(answer || "")];
  const compacted = normalizedWords(answer)
    .filter((word, index, words) => index === 0 || word !== words[index - 1])
    .join(" ");
  if (compacted && compacted !== DuoSolverShared.answerIdentity(answer)) candidates.push(compacted);

  for (const candidate of candidates) {
    const actions = mapLearnedWordSequence(candidate, availableTokens);
    if (actions) return actions;
  }
  return null;
}

function mapLearnedWordSequence(answer, availableTokens) {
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
  const learned = DuoSolverShared.answerIdentity(answer);
  if (!learned) return null;
  const exact = options.filter((option) => DuoSolverShared.answerIdentity(option.text) === learned);
  if (exact.length === 1) return exact[0];
  const answerWords = normalizedWords(answer);
  const matches = options.filter((option) => {
    const candidate = normalizedWords(option.text);
    return candidate.length && answerWords.some((_word, start) => candidate.every((word, offset) => answerWords[start + offset] === word));
  });
  return matches.length === 1 ? matches[0] : null;
}

function extractMissingText(answer, context = {}) {
  const answerTokens = originalWordTokens(answer);
  if (!answerTokens.length) return "";
  const answerWords = answerTokens.map((token) => DuoSolverShared.answerIdentity(token));
  const beforeWords = normalizedWords(context.before);
  const afterWords = normalizedWords(context.after);

  if (beforeWords.length && !beforeWords.every((word, index) => answerWords[index] === word)) return "";
  if (afterWords.length && !afterWords.every((word, offset) =>
    answerWords[answerWords.length - afterWords.length + offset] === word)) return "";

  const end = answerTokens.length - afterWords.length;
  if (end <= beforeWords.length) return "";
  const original = String(answer || '').replace(/[\u2018\u2019]/g, "'");
  const spans = [...original.matchAll(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu)];
  const first = spans[beforeWords.length];
  const last = spans[end - 1];
  return original.slice(first.index, last.index + last[0].length);
}

function originalWordTokens(value) {
  return String(value || "")
    .replace(/[\u2018\u2019]/g, "'")
    .match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) || [];
}

function normalizedWords(value) {
  const phrase = DuoSolverShared.answerIdentity(value);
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
  return decodeHtmlEntities(value).normalize("NFC").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/g, " ").trim().toLocaleLowerCase();
}

function decodeHtmlEntities(value) {
  let text = String(value || "");
  for (let pass = 0; pass < 2; pass += 1) {
    text = text.replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z][a-z0-9]+));/gi, (entity, hex, decimal, named) => {
      if (hex || decimal) {
        const codePoint = Number.parseInt(hex || decimal, hex ? 16 : 10);
        return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10FFFF
          ? String.fromCodePoint(codePoint) : entity;
      }
      return ({ amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"' })[named.toLowerCase()] || entity;
    });
  }
  return text;
}

const RETRYABLE_OUTPUT_ERRORS = new Set(["OllamaTruncatedError", "OllamaFormatError"]);

async function requestOllama(input, ollamaModel, schema, systemPrompt, runtime = {}) {
  let solution;
  try {
    solution = await DuoSolverOllama.request(input, ollamaModel, schema, systemPrompt, runtime);
  } catch (cause) {
    const brokenOutput = cause instanceof SyntaxError || RETRYABLE_OUTPUT_ERRORS.has(cause?.name);
    if (runtime.think && !runtime.didFallback &&
        (brokenOutput || /think|reason|nao devolveu|não devolveu/i.test(cause?.message || ""))) {
      return retryWithoutThinking(input, ollamaModel, schema, systemPrompt, runtime);
    }
    if (!runtime.think && !runtime.didRetry && cause?.name === "OllamaTruncatedError") {
      // A short output budget cut the JSON; retry once with twice the budget.
      return requestOllama(input, ollamaModel, schema, systemPrompt, {
        ...runtime, numPredict: Math.min((runtime.numPredict || 700) * 2, 2400), didRetry: true
      });
    }
    throw cause;
  }
  if (!solution || typeof solution !== "object") throw new Error("ERRO 320 - Formato de solução local inválido.");
  if (!Array.isArray(solution.actions) && !Array.isArray(solution.answerTokens) &&
      typeof solution.selectedText !== "string" && typeof solution.answerText !== "string" &&
      typeof solution.fullTranslation !== "string" && typeof solution.approved !== 'boolean') {
    if (runtime.think && !runtime.didFallback) {
      return retryWithoutThinking(input, ollamaModel, schema, systemPrompt, runtime);
    }
    throw new Error("ERRO 320 - Formato de solução local inválido.");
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
  if (/^ERRO \d{3} - /u.test(message)) return message;
  if (cause?.name === "AbortError") return "ERRO 202 - Análise local cancelada.";
  if (cause?.name === "OllamaTimeoutError") return "ERRO 201 - O Ollama demorou demais; a atividade será relida em uma nova tentativa.";
  if (/failed to fetch|networkerror|load failed/i.test(message)) {
    return "ERRO 210 - Não conectei ao Ollama. Instale/inicie o Ollama e execute configurar-ollama.ps1 para autorizar a origem da extensão.";
  }
  if (/403|bloqueou a extensao|bloqueou a extensão/i.test(message)) {
    return "ERRO 200 - Ollama bloqueou a extensão (403). Execute o configurador e depois feche e reabra completamente o Ollama.";
  }
  if (/not found|model.*missing/i.test(message)) return `ERRO 203 - Modelo local não encontrado. ${message}`;
  return DuoSolverShared.formatError(cause);
}

let diagnosticQueue = Promise.resolve();
let performanceQueue = Promise.resolve();

function emptyPerformanceTotals() {
  return {
    intervals: 0, solves: 0, solved: 0, failed: 0, cancelled: 0,
    feedback: 0, correct: 0, incorrect: 0, corrections: 0,
    calls: 0, thinkingCalls: 0, durationMs: 0
  };
}

function summarizePerformance(events, from, to) {
  const summary = {
    from, to, intervalMs: Math.max(0, to - from),
    solves: 0, solved: 0, failed: 0, cancelled: 0,
    feedback: 0, correct: 0, incorrect: 0, corrections: 0,
    calls: 0, thinkingCalls: 0, durationMs: 0, models: []
  };
  const models = new Set();
  for (const event of events || []) {
    if (event?.type === "solve") {
      summary.solves += 1;
      summary.solved += Number(event.outcome === "solved");
      summary.failed += Number(event.outcome === "error");
      summary.cancelled += Number(event.outcome === "cancelled");
      summary.calls += Number(event.calls) || 0;
      summary.thinkingCalls += Number(event.thinkingCalls) || 0;
      summary.durationMs += Number(event.durationMs) || 0;
      for (const model of event.models || []) if (model) models.add(model);
    }
    if (event?.type === "feedback") {
      summary.feedback += 1;
      summary.correct += Number(event.outcome === "correct");
      summary.incorrect += Number(event.outcome === "incorrect");
      summary.corrections += Number(Boolean(event.corrected));
    }
  }
  summary.models = [...models].sort();
  return summary;
}

function mergePerformanceTotals(previous, summary) {
  const totals = { ...emptyPerformanceTotals(), ...(previous || {}) };
  for (const key of Object.keys(emptyPerformanceTotals())) {
    totals[key] = (Number(totals[key]) || 0) + (Number(summary[key]) || 0);
  }
  return totals;
}

function recordPerformanceEvent(event) {
  performanceQueue = performanceQueue.then(async () => {
    const { solverPerformanceEvents = [] } = await chrome.storage.local.get({ solverPerformanceEvents: [] });
    await chrome.storage.local.set({
      solverPerformanceEvents: [...solverPerformanceEvents, event].slice(-PERFORMANCE_EVENT_LIMIT)
    });
  }).catch(() => {});
  return performanceQueue;
}

async function collectPerformanceSnapshot(now = Date.now()) {
  performanceQueue = performanceQueue.then(async () => {
    const saved = await chrome.storage.local.get({
      solverPerformanceEvents: [], solverPerformanceLogs: [], solverPerformanceTotals: emptyPerformanceTotals()
    });
    const logs = Array.isArray(saved.solverPerformanceLogs) ? saved.solverPerformanceLogs : [];
    const from = Number(logs.at(-1)?.to) || now - 60000;
    const events = (saved.solverPerformanceEvents || []).filter((event) => Number(event?.createdAt) > from && Number(event?.createdAt) <= now);
    const summary = summarizePerformance(events, from, now);
    const totals = mergePerformanceTotals(saved.solverPerformanceTotals, summary);
    totals.intervals += 1;
    await chrome.storage.local.set({
      solverPerformanceLogs: [...logs, summary].slice(-PERFORMANCE_LOG_LIMIT),
      solverPerformanceTotals: totals
    });
  }).catch(() => {});
  return performanceQueue;
}

function ensurePerformanceAlarm() {
  try {
    chrome.alarms?.create?.(PERFORMANCE_ALARM_NAME, { periodInMinutes: 1 });
  } catch (_cause) {
    // Browsers without alarms can still use the diagnostic records manually.
  }
}

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm?.name === PERFORMANCE_ALARM_NAME) collectPerformanceSnapshot();
});
ensurePerformanceAlarm();

function recordDiagnostic(record) {
  diagnosticQueue = diagnosticQueue.then(async () => {
    const { solverDiagnostics = [] } = await chrome.storage.local.get({ solverDiagnostics: [] });
    await chrome.storage.local.set({ solverDiagnostics: [...solverDiagnostics, record].slice(-100) });
    await recordPerformanceEvent({ type: "solve", ...record });
  }).catch(() => {});
}

chrome.runtime.onInstalled?.addListener(({ reason }) => {
  if (reason === 'install') {
    chrome.storage.local.set({ monitoringEnabled: true }).catch(() => {});
  }
  ensurePerformanceAlarm();
});

chrome.tabs?.onRemoved?.addListener((tabId) => DuoSolverOllama.cancel(tabId));
