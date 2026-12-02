(() => {
  if (globalThis.DuoSolverShared) return;

  const MESSAGES = Object.freeze({
    start: "DUOSOLVER_START",
    resume: "DUOSOLVER_RESUME",
    stop: "DUOSOLVER_STOP",
    getState: "DUOSOLVER_GET_STATE",
    stateUpdate: "DUOSOLVER_STATE_UPDATE",
    solve: "DUOSOLVER_SOLVE",
    cancelSolve: "DUOSOLVER_CANCEL_SOLVE",
    testOllama: "DUOSOLVER_TEST_OLLAMA",
    learn: "DUOSOLVER_LEARN",
    lookup: "DUOSOLVER_LOOKUP",
    clearMemory: "DUOSOLVER_CLEAR_MEMORY"
  });

  const MODELS = Object.freeze({
    accurate: "qwen3:14b",
    fast: "qwen3:4b"
  });

  const VERSION = "0.60.29";

  // Preserve codes across background/content/panel boundaries.
  function formatError(cause, fallbackCode = 900) {
    const message = typeof cause === 'string' ? cause : cause?.message;
    const text = String(message || 'Erro desconhecido.').trim();
    if (/^ERRO \d{3} - /u.test(text)) return text;
    return `ERRO ${fallbackCode} - ${text}`;
  }

  function normalizeWhitespace(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function normalizePhrase(value) {
    return normalizeWhitespace(value)
      .replace(/[\u2018\u2019]/g, "'")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}']+/gu, " ")
      .trim()
      .replace(/\s+/g, " ");
  }

  function words(value) {
    const normalized = normalizePhrase(value);
    return normalized ? normalized.split(" ") : [];
  }

  function detectTargetLanguage(value) {
    const text = normalizePhrase(Array.isArray(value) ? value.join(" | ") : value);
    const instruction = (pattern) => pattern.test(text);
    if (
      instruction(/\b(?:escreva|escreve|traduza|traduzir|complete|preencha|digite|responda)\b.{0,50}\b(?:em|para)\s+ingles\b/) ||
      instruction(/\b(?:write|translate|complete|fill|type|answer)\b.{0,50}\b(?:in|to)\s+english\b/)
    ) return "English";
    if (
      instruction(/\b(?:escreva|escreve|traduza|traduzir|complete|preencha|digite|responda)\b.{0,50}\b(?:em|para)\s+portugues\b/) ||
      instruction(/\b(?:write|translate|complete|fill|type|answer)\b.{0,50}\b(?:in|to)\s+portuguese\b/)
    ) return "Portuguese";
    if (
      instruction(/\b(?:escribe|traduce|completa|escribe)\b.{0,50}\ben\s+ingles\b/) ||
      instruction(/\b(?:escribe|traduce|complete|write|translate)\b.{0,50}\bin\s+english\b/)
    ) return "English";
    if (instruction(/\b(?:escribe|traduce|completa)\b.{0,50}\ben\s+portugues\b/)) return "Portuguese";
    return "";
  }

  // Some Duolingo prompts only say "Complete a frase" and omit the target
  // language. In those cases the fixed text around an inline blank is the
  // safest signal. Keep this heuristic deliberately conservative: it is only
  // used when there is no explicit language instruction.
  function detectTextLanguage(value) {
    const raw = String(Array.isArray(value) ? value.join(" | ") : value || "");
    const text = normalizePhrase(raw);
    if (!text) return "";
    const tokens = words(text);
    const englishMarkers = new Set([
      "im", "i'm", "you", "your", "he", "she", "shes", "she's", "it", "we", "they",
      "is", "are", "was", "were", "the", "this", "that", "these", "those", "with", "without",
      "not", "really", "very", "sad", "tonight", "since", "already", "please", "my", "our"
    ]);
    const portugueseMarkers = new Set([
      "eu", "voce", "você", "ele", "ela", "eles", "elas", "está", "esta", "sao", "são", "nao", "não",
      "uma", "umas", "uns", "para", "com", "que", "isso", "esse", "essa", "noite", "hoje", "realmente",
      "triste", "muito", "desde", "meu", "minha", "nosso", "nossa"
    ]);
    // Personal pronouns identify short fixed clauses such as "I left." or
    // "We need", even without another common language marker.
    const englishPronouns = new Set(['i', 'we', 'you', 'he', 'she', 'they']);
    const englishScore = tokens.reduce((score, token) => score + (englishPronouns.has(token) ? 2 : Number(englishMarkers.has(token))), 0);
    const portugueseScore = tokens.reduce((score, token) => score + Number(portugueseMarkers.has(token)), 0) +
      Number(/[ãõáéíóúç]/i.test(raw));
    if (englishScore >= 2 && englishScore >= portugueseScore + 1) return "English";
    if (portugueseScore >= 2 && portugueseScore >= englishScore + 1) return "Portuguese";
    if (englishScore >= 2 && portugueseScore === 0) return "English";
    if (portugueseScore >= 2 && englishScore === 0) return "Portuguese";
    return "";
  }

  function answerIdentity(value) {
    return normalizeWhitespace(value).normalize('NFC').replace(/[\u2018\u2019]/g, "'")
      .toLowerCase().replace(/[^\p{L}\p{N}']+/gu, ' ').trim();
  }

  function tokenSimilarity(left, right) {
    const leftTokens = new Set(words(left));
    const rightTokens = new Set(words(right));
    if (!leftTokens.size || !rightTokens.size) return 0;
    let intersection = 0;
    for (const token of leftTokens) if (rightTokens.has(token)) intersection += 1;
    return intersection / (leftTokens.size + rightTokens.size - intersection);
  }

  function findTransferableRecord(records, descriptor) {
    return (records || []).find((candidate) =>
      candidate?.answer && candidate.sourceSignature &&
      candidate.sourceSignature === descriptor?.sourceSignature &&
      candidate.exerciseType === descriptor?.exerciseType && candidate.direction === descriptor?.direction &&
      candidate.contextSignature === descriptor?.contextSignature) || null;
  }

  function rankLearningExamples(records, descriptor, excludedAnswer = "", limit = 4) {
    return (records || [])
      .filter((candidate) => candidate?.answer && candidate.sourceSignature)
      .filter((candidate) => candidate.exerciseType === descriptor?.exerciseType)
      .filter((candidate) => descriptor?.direction === "unknown" || candidate.direction === descriptor?.direction)
      .map((candidate) => ({
        score: tokenSimilarity(descriptor?.sourceSignature, candidate.sourceSignature),
        challenge: candidate.challenge || candidate.sourceSignature,
        answer: candidate.answer
      }))
      .filter((candidate) => candidate.score >= 0.35 && candidate.answer !== excludedAnswer)
      .sort((left, right) => right.score - left.score)
      .slice(0, limit)
      .map(({ challenge, answer }) => ({ challenge, answer }));
  }

  globalThis.DuoSolverShared = Object.freeze({
    VERSION,
    MESSAGES,
    MODELS,
    formatError,
    normalizeWhitespace,
    normalizePhrase,
    detectTargetLanguage,
    detectTextLanguage,
    answerIdentity,
    words,
    tokenSimilarity,
    findTransferableRecord,
    rankLearningExamples
  });
})();
