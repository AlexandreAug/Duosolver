(() => {
  const previousInstance = window.__duosolverContentInstance;
  if (previousInstance?.isAlive?.()) return;

  const { MESSAGES } = DuoSolverShared;
  const DOM = DuoSolverDom;
  const CLASSIFIER = DuoSolverClassifier;
  const state = {
    running: false,
    paused: false,
    monitoringEnabled: false,
    completed: 0,
    correct: 0,
    pendingSkip: false,
    status: "Parado",
    error: "",
    phase: "idle",
    runId: 0,
    currentChallengeKey: "",
    currentChallengeLabel: "",
    currentTargetLanguage: "",
    lastAttemptAnswer: "",
    lastProcessedFeedbackSignature: "",
    automaticRecoveryCount: 0,
    storyContext: [],
    currentChallengeDescriptor: null,
    activeSolveRequestId: "",
    solveRequestSerial: 0,
    solveFailureCount: 0,
    textAttemptCounts: new Map(),
    currentChallengePage: null,
    countedFeedback: ""
  };
  const instanceId = `${Date.now()}:${Math.random().toString(36).slice(2)}`;
  let feedbackSerial = 0;
  let feedbackEvent = null;
  let solveObserver = null;
  let solveTimer = 0;
  let monitorTimer = 0;
  let monitorBusy = false;
  let monitorPending = false;
  let contextInvalidated = false;
  let monitorObserver = null;
  let elementSerial = 0;
  const elementIds = new WeakMap();
  let currentElementsById = new Map();

  window.__duosolverContentInstance = {
    isAlive: () => extensionContextAvailable()
  };

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const TIMING = Object.freeze({
    afterNavigation: 220,
    afterDialog: 250,
    afterToggle: 180,
    actionClick: 85,
    actionFill: 35,
    focusStep: 15,
    progressPoll: 40
  });
  const TEXT_INPUT_SELECTOR = DOM.NATIVE_TEXT_SELECTOR;
  const normalize = (value) => (value || "").replace(/\s+/g, " ").trim();
  const fold = (value) => normalize(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const decodeHtmlEntities = (value) => String(value || "").replace(
    /&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z][a-z0-9]+));/gi,
    (entity, hex, decimal, named) => {
      if (hex || decimal) {
        const codePoint = Number.parseInt(hex || decimal, hex ? 16 : 10);
        return Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10FFFF
          ? String.fromCodePoint(codePoint) : entity;
      }
      return ({ amp: "&", apos: "'", gt: ">", lt: "<", nbsp: " ", quot: '"' })[named.toLowerCase()] || entity;
    }
  );
  const extensionVersion = () => {
    try {
      const manifestVersion = chrome.runtime?.getManifest?.().version;
      if (manifestVersion) return String(manifestVersion);
    } catch (_cause) {
      // Fall back to the bundled protocol version in restricted contexts.
    }
    return DuoSolverShared.VERSION;
  };

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === MESSAGES.getState) {
      sendResponse({ ok: true, state: publicState() });
      return;
    }

    if (message?.type === MESSAGES.start) {
      if (state.running) {
        sendResponse({ ok: true, state: publicState() });
        return;
      }
      feedbackEvent = null;
      Object.assign(state, {
        currentChallengePage: null,
        countedFeedback: "",
        running: true,
        paused: false,
        completed: 0,
        correct: 0,
        pendingSkip: false,
        status: "Procurando exercício",
        error: "",
        phase: "answer",
        currentChallengeKey: "",
        currentChallengeLabel: "",
        currentTargetLanguage: "",
        lastAttemptAnswer: "",
        lastProcessedFeedbackSignature: "",
        automaticRecoveryCount: 0,
        storyContext: [],
        currentChallengeDescriptor: null,
        activeSolveRequestId: "",
        solveRequestSerial: 0,
        solveFailureCount: 0,
        textAttemptCounts: new Map(),
        runId: state.runId + 1
      });
      publish();
      run(state.runId);
      sendResponse({ ok: true, state: publicState() });
    }

    if (message?.type === MESSAGES.resume) {
      if (!state.paused) {
        sendResponse({ ok: true, state: publicState() });
        return;
      }
      resumeAfterIntervention();
      sendResponse({ ok: true, state: publicState() });
    }

    if (message?.type === MESSAGES.stop) {
      stop("Parado pelo usuário");
      sendResponse({ ok: true, state: publicState() });
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.monitoringEnabled) return;
    state.monitoringEnabled = Boolean(changes.monitoringEnabled.newValue);
    if (state.monitoringEnabled) {
      startMonitorObserver();
      if (!state.running && !state.paused) state.status = "Monitorando atividade manual";
      schedulePassiveMonitoring(0);
    } else {
      stopMonitorObserver();
      if (!state.running && !state.paused) {
        state.status = "Parado";
        state.error = "";
      }
    }
    publish();
  });

  function resumeAfterIntervention() {
    state.solveFailureCount = 0;
    state.textAttemptCounts.clear();
    state.running = true;
    state.paused = false;
    state.error = "";
    state.runId += 1;
    const runId = state.runId;
    const filledAnswer = captureManualAnswer();
    const continueButton = findProgressButton("continue");
    const checkButton = continueButton ? null : findProgressButton("check");
    if (continueButton) {
      state.phase = "advance";
      state.status = "Retomando após intervenção";
    } else if (checkButton && filledAnswer && clickProgressButton(checkButton, runId)) {
      state.phase = "advance";
      state.status = "Verificando resposta já preenchida";
    } else {
      state.phase = "answer";
      state.status = "Retomando exercício";
    }
    publish();
    run(state.runId);
  }

  async function run(runId) {
    while (isCurrent(runId)) {
      try {
        if (state.phase === "advance") {
          await advance(runId);
        } else {
          await answerCurrent(runId);
        }
      } catch (cause) {
        if (!isCurrent(runId)) return;
        if (/^ERRO 321 - /u.test(cause?.message || '')) {
          fail(cause.message);
          return;
        }
        try {
          if (recoverVisibleFeedback()) continue;
        } catch (_recoveryCause) {
          // A second DOM-read failure must not leave running=true with the
          // last "Lendo exercício" status and an unhandled run promise.
        }
        if (state.solveFailureCount < 4) {
          state.solveFailureCount += 1;
          cancelActiveSolveRequest();
          state.phase = "answer";
          state.status = `Relendo exercício e tentando novamente (${state.solveFailureCount}/4)`;
          state.error = "";
          publish();
          await delay(500 * state.solveFailureCount);
          continue;
        }
        fail(cause?.message || "Erro inesperado.");
        return;
      }
    }
  }

  function recoverVisibleFeedback() {
    const continueButton = findProgressButton("continue");
    if (!continueButton || !isEvaluatedFeedbackScreen()) return false;
    captureManualAnswer();
    state.phase = "advance";
    state.error = "";
    state.status = "Resultado detectado; aprendendo e continuando";
    publish();
    return true;
  }

  function readFeedback() {
    return DuoSolverFeedback.read(document.body, isVisible);
  }

  function isEvaluatedFeedbackScreen() {
    return readFeedback().outcome !== 'unknown';
  }

  async function answerCurrent(runId) {
    state.status = "Lendo exercício";
    publish();

    dismissWordTranslationHints();

    if (isCommercialScreen()) {
      throw new Error("ERRO 400 - Tela de assinatura ou pagamento detectada. Nenhuma opção foi selecionada; feche-a manualmente e pressione Continuar.");
    }

    if (await recoverExitDialog(runId)) {
      state.status = "Retornando ao exercício";
      publish();
      await delay(TIMING.afterDialog);
      return;
    }

    if (!isCurrent(runId)) return;
    if (finishSessionIfNeeded(runId)) return;

    const transitionContinue = findProgressButton("continue");
    if (transitionContinue) {
      await passThroughContinue(transitionContinue, runId);
      return;
    }

    // A late-enabled Check must submit the answer already filled, instead of
    // asking the model to overwrite it during automatic recovery.
    if (state.solveFailureCount > 0 && state.lastAttemptAnswer &&
        makeChallengeKey(snapshot()) === state.currentChallengeKey) {
      const lateCheck = findProgressButton("check");
      if (lateCheck && clickProgressButton(lateCheck, runId)) {
        state.phase = "advance";
        state.status = "Verificando resposta já preenchida";
        publish();
        return;
      }
    }

    // Duolingo exposes the explicit "can't listen/speak now" control only on
    // challenges that require that unavailable capability. Handle it before
    // waiting for a textual snapshot: audio-only matching exercises do not
    // expose readable answer elements and would otherwise consume the full
    // textual-discovery timeout first.
    const earlyNonTextualMode = detectNonTextualMode();
    const earlyNonTextualScreen = screenSignature();
    const earlyNonTextualHandled = await handleAudioOrSpeech(
      earlyNonTextualMode,
      runId,
      Boolean(earlyNonTextualMode)
    );
    if (!isCurrent(runId)) return;
    if (await applyNonTextualHandling(earlyNonTextualHandled, earlyNonTextualScreen, runId)) return;
    if (!isCurrent(runId)) return;
    if (earlyNonTextualMode) {
      throw new Error("ERRO 401 - Exercício de áudio/voz detectado, mas o controle para ignorá-lo não ficou disponível.");
    }

    let readinessSignature = "";
    let readinessStableSince = 0;
    const ready = await waitFor(() => {
      const continueButton = findProgressButton("continue");
      if (continueButton) return { kind: "continue", button: continueButton };
      const quickSignature = quickExerciseSignature();
      if (!quickSignature) return null;
      if (quickSignature !== readinessSignature) {
        readinessSignature = quickSignature;
        readinessStableSince = Date.now();
        return null;
      }
      if (Date.now() - readinessStableSince < 100) return null;
      const visiblePage = snapshot();
      if (!visiblePage.elements.length) return null;
      if (visiblePage.exerciseType === "general") return null;
      if (visiblePage.exerciseType === "word_bank" &&
          !visiblePage.wordBankTokens?.length &&
          !findProgressButton("check")) return null;
      return { kind: "exercise", page: visiblePage };
    }, 15000, runId, 120);
    if (!isCurrent(runId)) return;
    if (!ready) {
      if (finishSessionIfNeeded(runId)) return;
      const unreadable = snapshot();
      if (/complete a frase|complete a traducao|complete the sentence|fill in the blank/i.test(fold(unreadable.pageText))) {
        throw new Error('ERRO 402 - Este exercício exige uma lacuna de escrita, mas não encontrei um campo editável inequívoco. As dicas de tradução foram ignoradas.');
      }
      throw new Error("ERRO 403 - Não encontrei uma atividade textual aberta.");
    }
    if (ready.kind === "continue") {
      await passThroughContinue(ready.button, runId);
      return;
    }

    const lateContinue = findProgressButton("continue");
    if (lateContinue) {
      await passThroughContinue(lateContinue, runId);
      return;
    }

    const nonTextualMode = detectNonTextualMode();
    const previousAudioScreen = nonTextualMode ? screenSignature() : "";
    const audioHandled = nonTextualMode ? await handleAudioOrSpeech(nonTextualMode, runId) : null;
    if (!isCurrent(runId)) return;
    if (await applyNonTextualHandling(audioHandled, previousAudioScreen, runId)) return;
    if (!isCurrent(runId)) return;
    if (nonTextualMode) {
      throw new Error("ERRO 404 - Exercício de áudio/voz detectado, mas não encontrei 'não consigo ouvir/falar' nem o botão Pular.");
    }

    const page = ready.page || snapshot();
    if (page.exerciseType === "word_bank" && !page.wordBankTokens?.length) {
      const check = findProgressButton("check");
      if (check) {
        clickProgressButton(check, runId);
        state.phase = "advance";
        state.status = "Verificando resposta já montada";
        publish();
        await delay(80);
        return;
      }
      state.status = "Aguardando cartões do banco";
      publish();
      await delay(180);
      return;
    }
    state.pendingSkip = false;
    rememberCurrentChallenge(page);
    const learning = await getLearningRecord(state.currentChallengeKey, page);
    if (!isCurrent(runId)) return;
    const preferredAnswer = learning.answer;
    if (preferredAnswer) page.preferredAnswer = preferredAnswer;
    page.rejectedAnswers = learning.rejectedAnswers;
    page.mistakeCount = learning.mistakeCount;
    page.learningExamples = learning.examples;

    let activePage = page;
    let previousFingerprint = pageFingerprint(activePage);
    for (let round = 0; round < 6; round += 1) {
      if (!isCurrent(runId)) return;
      if (activePage.exerciseType === "text_input") {
        const source = normalize((activePage.challengePromptLines || []).join(" | "));
        const attempts = (state.textAttemptCounts.get(source) || 0) + 1;
        state.textAttemptCounts.set(source, attempts);
        if (attempts > 12) {
          fail("Esta frase atingiu 12 tentativas sem resolução estável. A repetição foi interrompida.");
          return;
        }
      }
      activePage.retryLevel = round + state.solveFailureCount;
      activePage.previousAttempt = state.lastAttemptAnswer;
      state.status = round === 0 ? "Analisando cuidadosamente" : "Reanalisando cuidadosamente";
      publish();
      let response;
      {
        const requestId = `${runId}:${++state.solveRequestSerial}`;
        state.activeSolveRequestId = requestId;
        const watch = watchSolvePage(activePage, runId);
        try {
          response = await chrome.runtime.sendMessage({
            type: MESSAGES.solve,
            requestId,
            snapshot: activePage
          });
        } finally {
          watch.stop();
          if (state.activeSolveRequestId === requestId) state.activeSolveRequestId = "";
        }
        if (watch.changed()) return;
      }
      if (!isCurrent(runId)) return;
      if (!response?.ok) {
        if (/Não reconheci os controles deste exercício \(word_bank\)/i.test(response?.error || "")) {
          state.status = "Aguardando cartões do banco";
          state.error = "";
          publish();
          await delay(180);
          return;
        }
        throw new Error(response?.error || "Falha ao consultar a IA.");
      }

      const livePageBeforeAction = snapshot();
      if (makeChallengeKey(livePageBeforeAction) !== makeChallengeKey(activePage)) {
        state.status = "A atividade mudou; relendo a tela atual";
        state.lastAttemptAnswer = "";
        publish();
        await delay(80);
        return;
      }

      const actions = response.solution?.actions || [];
      if (!actions.length) throw new Error("ERRO 405 - Não consegui resolver este tipo de exercício automaticamente.");
      const rawAttemptedAnswer = summarizeActions(actions, activePage);
      const attemptedAnswer = activePage.exerciseType === "text_input"
        ? completeCapturedTextAnswer(activePage, rawAttemptedAnswer)
        : rawAttemptedAnswer;
      if (attemptedAnswer && isRejectedAnswer(attemptedAnswer, activePage.rejectedAnswers)) {
        activePage.rejectedAnswers = [...new Set([...(activePage.rejectedAnswers || []), attemptedAnswer])];
        state.status = "Refazendo resposta rejeitada";
        publish();
        continue;
      }
      state.lastAttemptAnswer = attemptedAnswer;
      state.status = "Preenchendo resposta";
      publish();
      const executed = await execute(actions, runId, activePage);
      if (!isCurrent(runId)) return;
      if (!executed) {
        state.automaticRecoveryCount += 1;
        if (state.automaticRecoveryCount >= 8) {
          throw new Error("ERRO 406 - O Duolingo recriou o controle oito vezes seguidas. Não consegui estabilizar esta atividade automaticamente.");
        }
        state.status = `Controle atualizado; relendo automaticamente (${state.automaticRecoveryCount}/8)`;
        publish();
        await delay(100);
        return;
      }
      state.automaticRecoveryCount = 0;
      if (!isCurrent(runId)) return;

      const progressButton = await waitFor(() =>
        findProgressButton("continue") || findProgressButton("check"), 2500, runId, TIMING.progressPoll);
      if (!isCurrent(runId)) return;
      if (progressButton && findProgressButton("continue")) {
        state.phase = "advance";
        state.status = "Resposta enviada";
        publish();
        return;
      }
      const check = progressButton || findProgressButton("check");
      if (check) {
        if (!clickProgressButton(check, runId)) {
          throw new Error("ERRO 407 - O botão Verificar apareceu, mas não aceitou o clique automático.");
        }
        state.phase = "advance";
        state.status = "Verificando resposta";
        publish();
        await delay(80);
        return;
      }

      if (actions.some((action) => action.type === "fill")) {
        state.status = "Confirmando o campo com Enter";
        publish();
        confirmFilledField(actions, runId);
        const submitted = await waitFor(() =>
          findProgressButton("continue") || findProgressButton("check"), 2500, runId, TIMING.progressPoll);
        if (!isCurrent(runId)) return;
        if (submitted) {
          if (findProgressButton("continue")) {
            state.phase = "advance";
            state.status = "Resposta enviada";
          } else {
            if (!clickProgressButton(submitted, runId)) {
              throw new Error("ERRO 408 - O botão Verificar apareceu após Enter, mas não aceitou o clique automático.");
            }
            state.phase = "advance";
            state.status = "Verificando resposta";
          }
          publish();
          await delay(80);
          return;
        }
      }

      const nextPage = snapshot();
      const nextFingerprint = pageFingerprint(nextPage);
      if (nextFingerprint === previousFingerprint) break;
      if (preferredAnswer) nextPage.preferredAnswer = preferredAnswer;
      nextPage.rejectedAnswers = learning.rejectedAnswers;
      nextPage.mistakeCount = learning.mistakeCount;
      nextPage.learningExamples = learning.examples;
      activePage = nextPage;
      previousFingerprint = nextFingerprint;
    }
    throw new Error("ERRO 409 - A resposta exige outra interação, mas o botão Verificar ainda não foi habilitado.");
  }

  function confirmFilledField(actions, runId) {
    if (!isCurrent(runId)) return false;
    const fillAction = [...actions].reverse().find((action) => action.type === "fill");
    const actionElement = fillAction ? currentElementsById.get(fillAction.id) : null;
    const target = (actionElement && resolveWritableTarget(actionElement)) || document.activeElement;
    if (!target?.isConnected || !DOM.isStrictWritableTarget(target)) return false;
    target.focus();
    const keyboardOptions = {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true
    };
    target.dispatchEvent(new KeyboardEvent("keydown", keyboardOptions));
    target.dispatchEvent(new KeyboardEvent("keypress", keyboardOptions));
    target.dispatchEvent(new KeyboardEvent("keyup", keyboardOptions));
    return true;
  }

  async function advance(runId) {
    const result = await waitFor(() => {
      const button = findProgressButton('continue');
      if (button) return { button };
      const page = snapshot();
      if (page.exerciseType !== 'general' &&
          (makeChallengeKey(page) !== state.currentChallengeKey ||
           (page.exerciseType === 'text_input' && !captureWritableAnswer()))) return { reread: true };
      return null;
    }, 30000, runId, TIMING.progressPoll);
    if (!isCurrent(runId)) return;
    if (!result) throw new Error('ERRO 410 - Não encontrei o botão para continuar após a resposta.');
    if (result.reread) {
      state.phase = 'answer';
      state.lastAttemptAnswer = '';
      state.status = 'Relendo exercício atual';
      publish();
      return;
    }
    await passThroughContinue(result.button, runId);
    if (!isCurrent(runId)) return;
    state.phase = 'answer';
    publish();
  }

  function snapshot() {
    currentElementsById = new Map();
    const root = document.querySelector("main") || document.body;
    const candidates = [...root.querySelectorAll([
      "button",
      "[role='button']",
      "[role='radio']",
      "[role='checkbox']",
      "[role='option']",
      "[tabindex='0']",
      "[data-test*='challenge-choice']",
      "[data-test*='stories-choice']",
      "[data-test*='story-choice']",
      "[data-test*='challenge-tap-token']",
      "[data-test*='challenge-text-input']",
      "[data-testid*='challenge-text-input']",
      "[data-test*='challenge'][data-test*='input']",
      "[data-testid*='challenge'][data-testid*='input']",
      "input",
      "textarea",
      "[role='textbox']",
      "[contenteditable]:not([contenteditable='false'])"
    ].join(", "))]
      .filter(isAnswerCandidateVisible)
      .filter(isModelCandidate)
      .filter((el, index, all) => all.indexOf(el) === index)
      .slice(0, 100);

    const elements = candidates.map((el) => {
      let id = elementIds.get(el);
      if (!id) {
        id = `ds-${(++elementSerial).toString(36)}`;
        elementIds.set(el, id);
      }
      currentElementsById.set(id, el);
      const rect = el.getBoundingClientRect();
      return {
        id,
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute("role") || "",
        kind: isChoiceElement(el) ? "choice" : "control",
        dataTest: el.getAttribute("data-test") || el.getAttribute("data-testid") || "",
        text: decodeHtmlEntities(numberedChoice(el) || accessibleElementText(el)).slice(0, 220),
        ariaLabel: decodeHtmlEntities(normalize(el.getAttribute("aria-label"))).slice(0, 180),
        placeholder: normalize(el.getAttribute("placeholder")).slice(0, 150),
        type: el.getAttribute("type") || "",
        writable: isWritableElement(el),
        pressed: el.getAttribute("aria-pressed") || "",
        selected: Boolean(el.checked ||
          ["true", "checked", "selected", "on"].includes(fold(el.getAttribute("aria-checked"))) ||
          ["true", "selected"].includes(fold(el.getAttribute("aria-selected"))) ||
          ["true", "pressed"].includes(fold(el.getAttribute("aria-pressed"))) ||
          ["checked", "selected", "active"].includes(fold(el.getAttribute("data-state")))),
        disabled: Boolean(el.disabled || el.getAttribute("aria-disabled") === "true"),
        tabIndex: el.tabIndex,
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width)
      };
    });

    const pageText = normalize(root.innerText).slice(0, 7000);
    const audioWordBankPrompt = /forme a frase que voce ouvir|form a sentence you hear|build the sentence you hear/i.test(fold(pageText));
    const translationPrompt = /translate|traduza|escreva em|write (this|in)|como se diz/i.test(fold(pageText)) || audioWordBankPrompt;
    const phraseBankPrompt = /complete the next phrase|complete the next sentence|complete a proxima frase|complete a próxima frase|complete a frase seguinte|complete a proxima sentenca|complete a próxima sentença/i.test(pageText) ||
      /complete the next phrase|complete the next sentence|complete a proxima frase|complete a frase seguinte|complete a proxima sentenca/i.test(fold(pageText));
    const clozeChoicePrompt = phraseBankPrompt || /complete a traducao|complete the translation|complete a frase|complete o espaco vazio|complete the sentence|fill in the blank|escreva a palavra que falta|write the missing word|escribe la palabra que falta|completa la frase|completa el espacio/i.test(fold(pageText));
    const matchingPrompt = /combine os pares|combina os pares|combine os cartoes|combina os cartoes|match the pairs|match the cards|pair the cards|match each pair/i.test(fold(pageText));
    const exerciseContext = translationPrompt || clozeChoicePrompt || matchingPrompt || Boolean(root.querySelector('[data-test*="challenge"], [data-testid*="challenge"]'));
    const writableCandidates = exerciseContext ? elements.filter((item) => item.writable) : [];
    const explicitWritable = writableCandidates.filter((item) => /challenge.*(?:input|text)|answer.*input/.test(item.dataTest));
    const writableElement = explicitWritable.length === 1 ? explicitWritable[0]
      : writableCandidates.length === 1 ? writableCandidates[0] : null;
    const writable = Boolean(writableElement);
    const progressLabels = ["check", "verificar", "corrigir", "continue", "continuar", "proximo", "next"];
    const allWordBankTokens = elements
      .filter((item) => item.tag === "button" || item.role === "button")
      .filter((item) => !isAudioElementDescriptor(item) && item.kind !== "choice")
      .filter((item) => item.text && item.text.length <= 45)
      .filter((item) => !progressLabels.some((label) => fold(item.text) === fold(label)));
    const wordBankTokens = allWordBankTokens.filter((item) => !item.disabled && !item.selected)
      .map(({ id, text, x, y }) => ({ id, text, x, y }));
    const inlineMeaningPrompt = /choose the (option|word) that means|escolha a (opcao|palavra) que significa|selecione a (opcao|palavra) que significa/i.test(fold(pageText));
    const storyQuestionPrompt = /what comes next|what happens next|what does [^\n]{1,80}\b(?:want|wants|would like) to (?:look at|see)|\b(?:want|wants|would like) to look at\b|what is [^\n]{1,80}\blooking at\b|who does [^\n]{1,80}\b(?:want|wants) to see|o que vem depois|o que acontece depois|quer(?:ia|em)? ver|quer(?:ia|em)? olhar para/i.test(fold(pageText));
    const multipleChoicePrompt = inlineMeaningPrompt ||
      /selecione o significado correto|select the correct meaning|elige el significado correcto/i.test(fold(pageText));
    const choicePrompt = multipleChoicePrompt || clozeChoicePrompt || storyQuestionPrompt;
    const storyMode = /\/stories?(\/|$)/i.test(location.pathname) ||
      Boolean(root.querySelector("[data-test*='stor'], [data-testid*='stor']")) ||
      elements.some((item) => /stories?|dialogue|conversation/.test(fold(item.dataTest)));
    const rawMultipleChoiceOptions = elements
      .filter((item) => !item.writable && !isAudioElementDescriptor(item))
      .filter((item) => item.kind === 'choice' ||
        (clozeChoicePrompt && (item.tag === 'button' || item.role === 'button') && item.text.length <= 100))
      .map(({ id, text, selected, disabled }) => ({
        id,
        text: text.replace(/^\d+\s+/, "").trim(),
        selected: Boolean(selected || (clozeChoicePrompt && disabled))
      }))
      .filter((item) => item.text);
    const multipleChoiceOptions = rawMultipleChoiceOptions.filter((item, index, all) =>
      all.findIndex((other) => DuoSolverShared.answerIdentity(other.text) === DuoSolverShared.answerIdentity(item.text)) === index);
    const matchingCards = matchingPrompt
      ? elements
        .filter((item) => (item.kind === "choice" || item.tag === "button" || item.role === "button") && item.text)
        .filter((item) => !item.disabled)
        .map(({ id, text, x, y }) => ({ id, text, x, y }))
        .filter((item, index, all) => all.findIndex((other) => other.id === item.id) === index)
        .slice(0, 20)
      : [];
    const hasExplicitChoices = multipleChoiceOptions.length >= 2 && multipleChoiceOptions.length <= 8;
    const exerciseType = CLASSIFIER.classifyExercise({
      writable,
      translationPrompt,
      clozePrompt: clozeChoicePrompt,
      phraseBankPrompt,
      audioWordBankPrompt,
      choicePrompt: choicePrompt || hasExplicitChoices,
      matchingPrompt,
      optionCount: multipleChoiceOptions.length,
      wordBankCount: allWordBankTokens.length,
      matchingCardCount: matchingCards.length
    });
    const tokenLabels = new Set(wordBankTokens.map((item) => fold(item.text)));
    const allTextLines = [...new Set((root.innerText || "")
      .split(/\n+/)
      .map(normalize)
      .filter((line) => line.length >= 2 && line.length <= 350))];
    const exercisePromptLines = allTextLines
      .filter((line) => !tokenLabels.has(fold(line)))
      .filter((line) => !progressLabels.some((label) => fold(line) === fold(label)))
      .slice(0, 20);
    const challengePromptLines = (exerciseType === "word_bank" ? exercisePromptLines : allTextLines)
      .filter((line) => !progressLabels.some((label) => fold(line) === fold(label)))
      .slice(0, 20);
    const phraseBankPromptLines = phraseBankPrompt
      ? selectPhraseBankLines(exercisePromptLines)
      : [];
    const optionLabels = new Set(multipleChoiceOptions.map((item) => normalize(item.text)));
    let identityPromptLines = selectIdentityLines(challengePromptLines.filter((line) =>
      !optionLabels.has(normalize(line.replace(/^\d+\s+/, ''))) &&
      !(writableElement && normalize(readWritableValue(currentElementsById.get(writableElement.id))) === normalize(line))));
    const promptNodes = [...root.querySelectorAll('[data-test="challenge-header"], [data-test="challenge-prompt"], [data-testid="challenge-prompt"], [data-test="hint-sentence"]')].filter(isVisible);
    if (promptNodes.length) {
      const explicitLines = promptNodes.map((node) => normalize(node.innerText || node.textContent)).filter(Boolean);
      if (explicitLines.length >= 2) identityPromptLines = [...new Set(explicitLines)];
    }
    const writableContext = writableElement ? writableContextForId(writableElement.id) : { before: "", after: "", inline: false };
    const explicitTargetLanguage = DuoSolverShared.detectTargetLanguage([
      ...exercisePromptLines,
      ...identityPromptLines
    ]);
    const contextualTargetLanguage = DuoSolverShared.detectTextLanguage([
      writableContext.before,
      writableContext.after
    ]);
    const targetLanguage = explicitTargetLanguage || contextualTargetLanguage;

    return {
      clientVersion: extensionVersion(),
      pageText,
      elements,
      exerciseType,
      matchingPrompt,
      phraseBankPrompt,
      audioWordBankPrompt,
      phraseBankPromptLines,
      wordBankTokens: exerciseType === "word_bank" ? wordBankTokens : [],
      multipleChoiceOptions: exerciseType === "multiple_choice" ? multipleChoiceOptions : [],
      matchingCards: exerciseType === "matching" ? matchingCards : [],
      exercisePromptLines: exerciseType === "word_bank" || exerciseType === "text_input" ? exercisePromptLines : [],
      writableElement: exerciseType === "text_input" ? {
        id: writableElement.id,
        context: writableContext
      } : null,
      textEntryMode: exerciseType === "text_input" && (clozeChoicePrompt || Boolean(writableContext.inline))
        ? "cloze" : "translation",
      storyMode,
      storyContext: state.storyContext.join("\n").slice(-7000),
      challengePromptLines: identityPromptLines,
      targetLanguage,
      languageHint: document.documentElement.lang || "unknown"
    };
  }

  function quickExerciseSignature() {
    const root = document.querySelector("main") || document.body;
    if (!root) return "";
    const candidate = root.querySelector([
      DOM.STRICT_WRITABLE_SELECTOR,
      "[role='radio']", "[role='checkbox']", "[role='option']",
      "[data-test*='challenge-choice']", "[data-testid*='challenge-choice']",
      "[data-test*='challenge-tap-token']", "[data-testid*='challenge-tap-token']",
      "button"
    ].join(", "));
    if (!candidate) return "";
    // Hidden buffers may update every animation frame. They must not reset
    // the readiness timer for an otherwise unchanged visible exercise.
    const promptNodes = [...root.querySelectorAll('[data-test="challenge-header"], [data-test="challenge-prompt"], [data-testid="challenge-prompt"], [data-test="hint-sentence"]')].filter(isVisible);
    const prompt = promptNodes.length
      ? promptNodes.map((node) => node.innerText || '').join(' | ')
      : root.innerText || '';
    return `${normalize(prompt).slice(0, 1400)}|${candidate.tagName}`;
  }

  async function execute(actions, runId, actionPage) {
    if (actions.length > 40) throw new Error("ERRO 411 - A IA propôs ações demais; execução cancelada.");
    for (const action of actions) {
      if (!isCurrent(runId) || isEvaluatedFeedbackScreen() || makeChallengeKey(snapshot()) !== makeChallengeKey(actionPage)) return false;
      const id = typeof action.id === "string" ? action.id : "";
      const element = resolveActionElement(id, actionPage);
      if (action.type === "click") {
        if (!element || !isVisible(element)) {
          return false;
        }
        if (isForbiddenControl(element)) throw new Error("ERRO 412 - A IA tentou usar um controle de navegação; o clique foi bloqueado.");
        if (!clickElement(element, runId)) return false;
      }
      else if (action.type === "fill") {
        if (!await fillElement(element || null, String(action.value || ""), runId, actionPage)) return false;
      }
      else throw new Error(`ERRO 413 - Ação desconhecida: ${action.type}`);
      await delay(action.type === "click" ? TIMING.actionClick : TIMING.actionFill);
    }
    return true;
  }

  function resolveActionElement(id, actionPage) {
    const exact = currentElementsById.get(id);
    if (exact?.isConnected && isVisible(exact)) return exact;

    const descriptor = actionPage?.elements?.find((item) => item.id === id);
    if (!descriptor) return null;
    const root = document.querySelector("main") || document.body;
    const candidates = [...root.querySelectorAll([
      "button", "[role='button']", "[role='radio']", "[role='option']",
      "[role='checkbox']", "input[type='radio']", "input[type='checkbox']",
      "[data-test*='challenge-choice']", "[data-testid*='challenge-choice']",
      "[data-test*='challenge-tap-token']", "[data-testid*='challenge-tap-token']"
    ].join(", "))]
      .filter(isVisible)
      .filter((candidate) => !candidate.disabled && candidate.getAttribute("aria-disabled") !== "true")
      .filter((candidate) => !isForbiddenControl(candidate));

    const expectedText = DuoSolverShared.answerIdentity(descriptor.text);
    const expectedAria = DuoSolverShared.answerIdentity(descriptor.ariaLabel);
    const expectedDataTest = fold(descriptor.dataTest);
    const ranked = candidates.map((candidate) => {
      const liveText = DuoSolverShared.answerIdentity(accessibleElementText(candidate));
      const liveAria = DuoSolverShared.answerIdentity(candidate.getAttribute("aria-label"));
      const liveDataTest = fold(`${candidate.getAttribute("data-test") || ""} ${candidate.getAttribute("data-testid") || ""}`);
      const textMatch = Boolean(expectedText) && liveText === expectedText;
      const ariaMatch = Boolean(expectedAria) && liveAria === expectedAria;
      if (!textMatch && !ariaMatch) return null;
      const rect = candidate.getBoundingClientRect();
      const distance = Math.hypot(rect.left - descriptor.x, rect.top - descriptor.y);
      let score = textMatch ? 100 : 0;
      if (ariaMatch) score += 80;
      if (expectedDataTest && liveDataTest.includes(expectedDataTest)) score += 20;
      if (candidate.tagName.toLowerCase() === descriptor.tag) score += 8;
      if (fold(candidate.getAttribute("role")) === fold(descriptor.role)) score += 6;
      if ((isChoiceElement(candidate) ? "choice" : "control") === descriptor.kind) score += 6;
      score -= Math.min(distance / 40, 25);
      return { candidate, score, distance };
    }).filter(Boolean).sort((left, right) => right.score - left.score || left.distance - right.distance);

    return ranked[0]?.candidate || null;
  }

  async function fillElement(element, value, runId, actionPage) {
    const expectedKey = makeChallengeKey(actionPage);
    const current = () => isCurrent(runId) && !isEvaluatedFeedbackScreen() && makeChallengeKey(snapshot()) === expectedKey;
    return DuoSolverWriting.fill(value, {
      current, delay,
      resolve: () => {
        if (element?.isConnected && isAnswerCandidateVisible(element) && DOM.isStrictWritableTarget(element)) return element;
        const live = snapshot();
        if (makeChallengeKey(live) !== expectedKey) return null;
        const descriptor = live.writableElement;
        return descriptor ? currentElementsById.get(descriptor.id) : null;
      }
    });
  }

  function readWritableValue(target) { return DuoSolverWriting.read(target); }

  function isWritableElement(element) {
    return DOM.isStrictWritableTarget(element);
  }

  function resolveWritableTarget(element) {
    return DOM.resolveDirectWritableTarget(element);
  }

  function resolveDirectWritableTarget(element) {
    return DOM.resolveDirectWritableTarget(element);
  }

  function writableContextForId(id) {
    const element = currentElementsById.get(id);
    const target = element ? (resolveWritableTarget(element) || element) : null;
    if (!target) return { before: "", after: "" };

    // Only text that shares the field's editing row is fixed context. Stop at
    // the exercise root: text in main usually contains the instruction and
    // source sentence, and treating it as a prefix would make a full
    // translation look like a cloze and duplicate the answer on the page.
    const root = document.querySelector("main") || document.body;
    const visibilityCache = new WeakMap();
    let parent = target.parentElement;
    while (parent && parent !== root && parent !== document.body) {
      const context = renderedInlineContext(parent, target, visibilityCache);
      if (context) return context;
      parent = parent.parentElement;
    }
    const siblingContext = inlineContextFromRootSiblings(target, root, visibilityCache);
    if (siblingContext) return siblingContext;
    return { before: "", after: "", inline: false };
  }

  function inlineContextFromRootSiblings(target, root, visibilityCache) {
    return renderedInlineContext(root, target, visibilityCache);
  }

  function renderedInlineContext(container, target, visibilityCache = new WeakMap()) {
    if (!container || !target) return null;
    const field = target.getBoundingClientRect();
    const bounds = container.getBoundingClientRect();
    const sides = { before: [], after: [] };
    const excluded = 'input, textarea, button, script, style, noscript, [role="button"], [role="tooltip"], h1, h2, h3, [data-test="challenge-prompt"], [data-testid="challenge-prompt"]';
    const visible = (element) => {
      if (!element) return true;
      if (visibilityCache.has(element)) return visibilityCache.get(element);
      const style = getComputedStyle(element);
      let hidden = element.hidden || style.display === 'none' || style.visibility === 'hidden' ||
        style.visibility === 'collapse' || Number(style.opacity) === 0 || style.contentVisibility === 'hidden';
      // A non-empty CSS clip is a normal visible viewport, not a hidden
      // measurement node. Only zero-area clipping hides the whole subtree.
      if (!hidden && style.clip && style.clip !== 'auto') {
        const edges = style.clip.replace(/^rect\(|\)$/g, '').split(/[\s,]+/).map(Number.parseFloat);
        hidden = edges.length === 4 && edges.every(Number.isFinite) &&
          (edges[2] <= edges[0] || edges[1] <= edges[3]);
      }
      if (!hidden && style.clipPath && style.clipPath !== 'none') {
        hidden = /^inset\(50%(?:\s+50%){0,3}(?:\s+round\s+[^)]+)?\)$/i.test(style.clipPath) || /^circle\(0(?:px|%)?(?:\s|\))/i.test(style.clipPath);
      }
      if (!hidden && (style.overflow === 'hidden' || style.overflow === 'clip')) {
        const size = element.getBoundingClientRect();
        hidden = size.width <= 1 || size.height <= 1;
      }
      const result = !hidden && visible(element.parentElement);
      visibilityCache.set(element, result);
      return result;
    };
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          return node === target || node.matches(excluded) || isTranslationHint(node) || !visible(node)
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const owner = node.parentElement;
      if (!owner || target.contains(node) || owner.closest(excluded) || !visible(owner) || !normalize(node.textContent)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || rect.bottom < field.top - 12 || rect.top > field.bottom + 12) continue;
      if (bounds.width > 0 && (rect.right < bounds.left || rect.left > bounds.right)) continue;
      // Read rendered coordinates instead of DOM order: mirrors and flex
      // layouts may put the visible prefix after the editable span in DOM.
      const side = rect.right <= field.left + 2 ? 'before'
        : rect.left >= field.right - 2 ? 'after' : '';
      if (side) sides[side].push({ text: node.textContent, rect });
    }
    const join = (parts) => {
      parts.sort((left, right) => Math.abs(left.rect.top - right.rect.top) > 8
        ? left.rect.top - right.rect.top : left.rect.left - right.rect.left);
      return normalize(parts.reduce((text, part, index) => {
        const previous = parts[index - 1];
        const gap = previous && part.rect.left - previous.rect.right > 1;
        return text + (gap && !/\s$/.test(text) && !/^\s/.test(part.text) ? ' ' : '') + part.text;
      }, ''));
    };
    const before = join(sides.before);
    const after = join(sides.after);
    if (!/[\p{L}\p{N}]/u.test(before + after) || before.length + after.length > 500) return null;
    return { before, after, inline: true };
  }

  function pageFingerprint(page) {
    return page.elements
      .map((item) => `${item.kind}:${item.tag}:${item.role}:${item.text}:${item.pressed}:${item.selected}:${item.disabled}:${item.x}:${item.y}`)
      .sort()
      .join("|");
  }

  function makeChallengeKey(page) {
    const optionSignature = page?.exerciseType === "multiple_choice"
      ? (page.multipleChoiceOptions || []).map((item) => item.text.normalize("NFC")).sort()
      : [];
    const context = page?.writableElement?.context || {};
    const promptSignature = page?.matchingPrompt
      ? (page.challengePromptLines || []).filter((line) =>
        /combine os pares|combina os pares|combine os cartoes|combina os cartoes|match the pairs|match the cards|pair the cards|match each pair/i.test(fold(line))
      ).slice(0, 1)
      : page?.challengePromptLines || [];
    const value = JSON.stringify({
      type: page?.matchingPrompt ? "matching" : page?.exerciseType || "unknown",
      prompt: promptSignature,
      before: context.before || "",
      after: context.after || "",
      options: optionSignature,
      matching: page?.matchingPrompt ? "matching" : [],
      storyContext: page?.storyMode ? page.storyContext || "" : ""
    });
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return `v4-${(hash >>> 0).toString(16)}`;
  }

  function rememberCurrentChallenge(page) {
    const nextKey = makeChallengeKey(page);
    if (nextKey !== state.currentChallengeKey) {
      state.solveFailureCount = 0;
      state.automaticRecoveryCount = 0;
      state.lastAttemptAnswer = "";
      state.currentTargetLanguage = page.targetLanguage || "";
    } else if (!state.currentTargetLanguage && page.targetLanguage) {
      state.currentTargetLanguage = page.targetLanguage;
    }
    const stablePage = state.currentTargetLanguage && page.targetLanguage !== state.currentTargetLanguage
      ? { ...page, targetLanguage: state.currentTargetLanguage }
      : page;
    state.currentChallengeKey = nextKey;
    state.currentChallengeLabel = stablePage.challengePromptLines.join(" | ").slice(0, 500);
    state.currentChallengeDescriptor = createLearningDescriptor(stablePage);
    state.currentChallengePage = stablePage;
    if (!isEvaluatedFeedbackScreen()) feedbackEvent = null;
  }

  function createLearningDescriptor(page) {
    const context = page?.writableElement?.context || {};
    const instruction = fold((page?.challengePromptLines || [])[0] || "");
    const targetLanguage = page?.targetLanguage || DuoSolverShared.detectTargetLanguage(page?.challengePromptLines || page?.exercisePromptLines || []);
    let direction = "unknown";
    if (targetLanguage === "Portuguese" || /portugues|portuguese/.test(instruction)) direction = "to-pt";
    else if (targetLanguage === "English" || /ingles|english/.test(instruction)) direction = "to-en";
    return {
      schemaVersion: 4,
      exerciseType: page?.exerciseType || "general",
      sourceSignature: normalize((page?.challengePromptLines || []).join(" | ")).normalize("NFC").slice(0, 1200),
      contextSignature: normalize(`${context.before || ""} | ${context.after || ""} | ${page?.storyMode ? page.storyContext || "" : ""}`).normalize("NFC").slice(0, 7600),
      direction
    };
  }

  function selectIdentityLines(lines) {
    const instructionPatterns = [
      "escreva em", "translate", "traduza", "write in", "complete a traducao",
      "complete the translation", "complete a frase", "complete o espaco vazio",
      "complete the next phrase", "complete the next sentence", "complete a proxima frase", "complete a frase seguinte",
      "escreva a palavra que falta", "write the missing word", "escribe la palabra que falta",
      "selecione", "select the", "choose the option", "choose the word",
      "escolha a opcao", "escolha a palavra", "what comes next", "what happens next",
      "o que vem depois", "o que acontece depois", "wants to look at", "would like to look at",
      "what is looking at", "want to see", "wants to see", "quer ver", "quer olhar para"
    ];
    const instructionIndex = lines.findIndex((line) =>
      instructionPatterns.some((pattern) => fold(line).includes(fold(pattern))));
    if (instructionIndex >= 0) {
      const instruction = lines[instructionIndex];
      const storyQuestion = [
        "what comes next", "what happens next", "wants to look at", "would like to look at",
        "what is looking at", "wants to see", "want to see", "quer ver", "quer olhar para"
      ].some((pattern) => fold(instruction).includes(fold(pattern)));
      return storyQuestion ? [instruction] : lines.slice(instructionIndex, instructionIndex + 2);
    }
    return lines.slice(0, 6);
  }

  function selectPhraseBankLines(lines) {
    const instructionPatterns = [
      "complete the next phrase", "complete the next sentence", "complete a proxima frase",
      "complete a frase seguinte", "complete a proxima sentenca"
    ];
    const index = (lines || []).findIndex((line) =>
      instructionPatterns.some((pattern) => fold(line).includes(fold(pattern))));
    if (index < 0) return (lines || []).slice(0, 6);
    // A phrase-bank prompt may wrap across two or three visual text rows.
    // Keep the rows after the instruction; token labels were already removed
    // from exercisePromptLines.
    return lines.slice(index, index + 5);
  }

  async function getLearningRecord(key, page = null) {
    const response = await chrome.runtime.sendMessage({ type: MESSAGES.lookup, key, descriptor: createLearningDescriptor(page || {}) });
    if (!response?.ok) throw new Error(response?.error || 'Não foi possível consultar a memória local.');
    return response.result;
  }

  function summarizeActions(actions, page) {
    const values = actions.map((action) => {
      if (action.type === "fill") return normalize(action.value);
      const item = page.elements.find((candidate) => candidate.id === action.id);
      return normalize(item?.text || item?.ariaLabel || "");
    }).filter(Boolean);
    return normalize(values.join(" "));
  }

  function isRejectedAnswer(answer, rejectedAnswers) {
    const candidate = DuoSolverShared.answerIdentity(answer);
    return Boolean(candidate) && (rejectedAnswers || []).some((value) => DuoSolverShared.answerIdentity(value) === candidate);
  }

  async function learnVisibleFeedback() {
    const feedback = readFeedback();
    if (!state.currentChallengeKey || feedback.outcome === 'unknown') return null;
    if (!feedbackEvent) {
      feedbackEvent = {
        key: state.currentChallengeKey, descriptor: state.currentChallengeDescriptor,
        challenge: state.currentChallengeLabel, attempted: state.lastAttemptAnswer,
        ...feedback, eventId: instanceId + ':' + (++feedbackSerial)
      };
    }
    const event = feedbackEvent;
    if (state.lastProcessedFeedbackSignature === event.eventId) return event;
    const response = await chrome.runtime.sendMessage({ type: MESSAGES.learn, event });
    if (!response?.ok) throw new Error(response?.error || 'Não foi possível guardar o resultado local.');
    state.lastProcessedFeedbackSignature = event.eventId;
    return event;
  }

  async function learnFromFeedback() {
    if (readFeedback().outcome !== 'incorrect') return false;
    return Boolean(await learnVisibleFeedback());
  }

  async function learnFromSuccessfulFeedback() {
    if (readFeedback().outcome !== 'correct') return false;
    return Boolean(await learnVisibleFeedback());
  }

  function captureManualAnswer() {
    if (isEvaluatedFeedbackScreen() && state.lastAttemptAnswer) return state.lastAttemptAnswer;
    const page = snapshot();
    if (!state.currentChallengeKey && page.exerciseType !== "general") rememberCurrentChallenge(page);
    const rawTextAnswer = captureWritableAnswer();
    const textAnswer = rawTextAnswer ? completeCapturedTextAnswer(state.currentChallengePage || page, rawTextAnswer) : "";
    const wordBankAnswer = textAnswer ? "" : captureSelectedWordBankAnswer();
    const choiceAnswer = textAnswer || wordBankAnswer
      ? ""
      : (page.multipleChoiceOptions || []).filter((option) => option.selected).map((option) => option.text).join(" ");
    const answer = textAnswer || wordBankAnswer || choiceAnswer;
    state.lastAttemptAnswer = answer;
    return answer;
  }

  function completeCapturedTextAnswer(page, fieldValue) {
    if (page.textEntryMode !== "cloze") return fieldValue;
    const context = page.writableElement?.context || {};
    const before = normalize(context.before);
    const after = normalize(context.after);
    const normalizedField = fold(fieldValue);
    if ((!before || normalizedField.startsWith(fold(before))) &&
        (!after || normalizedField.endsWith(fold(after)))) return fieldValue;
    return normalize(`${before && !normalizedField.startsWith(fold(before)) ? before : ""} ${fieldValue} ${after && !normalizedField.endsWith(fold(after)) ? after : ""}`)
      .replace(/\s+([,.!?;:])/g, "$1");
  }

  function captureWritableAnswer() {
    const root = document.querySelector("main") || document.body;
    const candidates = [...root.querySelectorAll([
      TEXT_INPUT_SELECTOR,
      "textarea",
      "[contenteditable]:not([contenteditable='false'])"
    ].join(", "))]
      .filter((element, index, all) => all.indexOf(element) === index)
      .filter((element) => DOM.isStrictWritableTarget(element) && isAnswerCandidateVisible(element));
    const values = candidates.map((element) => normalize(
      typeof element.value === "string" ? element.value : element.textContent
    )).filter((value) => value && value.length <= 500);
    return values.sort((left, right) => right.length - left.length)[0] || "";
  }

  function captureSelectedWordBankAnswer() {
    const root = document.querySelector("main") || document.body;
    const selectors = [
      "[data-test*='challenge-tap-token']", "[data-testid*='challenge-tap-token']",
      "[data-test*='word-bank-token']", "[data-testid*='word-bank-token']"
    ].join(", ");
    const items = [...root.querySelectorAll(selectors)]
      .filter((element, index, all) => all.indexOf(element) === index)
      .filter(isVisible)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          text: normalize(element.innerText || element.textContent),
          x: rect.left,
          y: rect.top,
          explicitlySelected: ["true", "selected", "checked", "pressed", "active"].includes(
            ["aria-selected", "aria-checked", "aria-pressed", "data-state"].map((name) => fold(element.getAttribute(name))).find((value) => ["true", "selected", "checked", "pressed", "active"].includes(value))
          )
        };
      })
      .filter((item) => item.text && item.text.length <= 80)
      .filter((item, index, all) => all.findIndex((candidate) =>
        fold(candidate.text) === fold(item.text) &&
        Math.abs(candidate.x - item.x) <= 2 && Math.abs(candidate.y - item.y) <= 2) === index);
    if (!items.length) return "";
    const explicit = items.filter((item) => item.explicitlySelected);
    if (explicit.length) return orderVisualTokens(explicit).map((item) => item.text).join(" ");

    const rows = [...items].sort((left, right) => left.y - right.y || left.x - right.x);
    let splitIndex = -1;
    let largestGap = 0;
    for (let index = 1; index < rows.length; index += 1) {
      const gap = rows[index].y - rows[index - 1].y;
      if (gap > largestGap && gap >= 45) {
        largestGap = gap;
        splitIndex = index;
      }
    }
    const selected = splitIndex > 0 ? rows.slice(0, splitIndex) : [];
    return orderVisualTokens(selected).map((item) => item.text).join(" ");
  }

  function orderVisualTokens(items) {
    return [...items].sort((left, right) => {
      const rowDifference = left.y - right.y;
      return Math.abs(rowDifference) <= 18 ? left.x - right.x : rowDifference;
    });
  }

  function screenSignature() {
    const root = document.querySelector("main") || document.body;
    return fold(root.innerText || "").slice(0, 4000);
  }

  async function waitForScreenChange(previousScreen, runId) {
    const changed = await waitFor(() => screenSignature() !== previousScreen, 2500, runId, TIMING.progressPoll);
    if (!changed) await delay(TIMING.afterNavigation);
  }

  async function passThroughContinue(button, runId) {
    if (!isCurrent(runId)) return;
    if (isCommercialScreen()) throw new Error('ERRO 414 - Feche a tela de assinatura manualmente.');
    captureManualAnswer();
    const event = await learnVisibleFeedback();
    if (!isCurrent(runId)) return;
    if (event && event.eventId !== state.countedFeedback) {
      if (!state.pendingSkip) {
        state.completed += 1;
        if (event.outcome === 'correct') state.correct += 1;
      }
      state.countedFeedback = event.eventId;
      if (event.outcome === 'incorrect' && !state.pendingSkip) {
        state.pendingSkip = false;
        fail('ERRO 417 - O Duolingo rejeitou a resposta. A automação pausou para preservar suas vidas; confira a correção antes de continuar.');
        return;
      }
    }
    state.pendingSkip = false;
    captureStoryNarrative();
    state.status = event ? 'Resultado aprendido; avançando' : 'Avançando pela narrativa';
    publish();
    const previousScreen = screenSignature();
    if (!clickProgressButton(button, runId)) {
      throw new Error('ERRO 415 - O botão Continuar apareceu, mas não aceitou o clique automático.');
    }
    await waitForScreenChange(previousScreen, runId);
  }

  function clickElement(element, runId) {
    if (!isCurrent(runId) || !element?.isConnected || !isVisible(element) || element.disabled || element.getAttribute("aria-disabled") === "true") return false;
    element.scrollIntoView({ block: "center", inline: "center" });
    element.focus({ preventScroll: true });
    element.click();
    return true;
  }

  function clickCapabilityButton(element, runId) {
    if (!isCurrent(runId) || !element?.isConnected || !isVisible(element) || element.disabled) return false;
    element.scrollIntoView({ block: "center", inline: "center" });
    element.focus({ preventScroll: true });
    element.click();
    return true;
  }

  function clickProgressButton(element, runId) {
    if (!isCurrent(runId) || !element?.isConnected || !isVisible(element) || element.disabled || element.matches(':disabled')) return false;
    element.scrollIntoView({ block: "center", inline: "center" });
    element.focus({ preventScroll: true });
    element.click();
    return true;
  }

  function findProgressButton(kind) {
    const checkWords = ["check", "verificar", "comprobar", "corrigir"];
    const continueWords = [
      "continue", "continuar", "got it", "entendi", "next", "proximo",
      "done", "concluir", "finalizar", "finish"
    ];
    const words = kind === "check" ? checkWords : continueWords;
    const candidates = [...document.querySelectorAll([
      "button", "[role='button']", "[tabindex='0']",
      "[data-test*='continue']", "[data-testid*='continue']",
      "[data-test*='check']", "[data-testid*='check']",
      "[data-test*='player-next']", "[data-testid*='player-next']"
    ].join(", "))]
      .filter((candidate, index, all) => all.indexOf(candidate) === index)
      .filter(isVisible)
      .filter((candidate) => !candidate.closest([
        "[data-test*='tap-token']", "[data-testid*='tap-token']",
        "[data-test*='word-bank']", "[data-testid*='word-bank']",
        "[data-test*='challenge-choice']", "[data-testid*='challenge-choice']",
        "[data-test*='match-card']", "[data-testid*='match-card']",
        "[role='radio']", "[role='option']", "[role='checkbox']"
      ].join(', ')))
      .sort((left, right) => {
        const priority = (element) => /player-next|player-check|player-continue/.test(
          `${element.getAttribute('data-test') || ''} ${element.getAttribute('data-testid') || ''}`) ? 1 : 0;
        return priority(right) - priority(left);
      });
    return candidates.find((button) => {
      // Duolingo sometimes leaves aria-disabled="true" on a live progress
      // button while it is transitioning between answer and feedback. The
      // native disabled property is the reliable click gate here.
      if (button.disabled || button.matches(':disabled') || isForbiddenControl(button)) return false;
      const labels = [button.innerText, button.textContent, button.getAttribute("aria-label"), button.getAttribute("title")]
        .filter(Boolean).map((value) => fold(value.replace(/[\u200B-\u200D\uFEFF]/g, '')));
      const metadata = fold(`${button.getAttribute("data-test") || ""} ${button.getAttribute("data-testid") || ""}`);
      const matchesLabel = (list) => labels.some((label) => list.some((word) => label === fold(word) || label.startsWith(fold(word) + ' ')));
      const checkLabel = matchesLabel(checkWords);
      const continueLabel = matchesLabel(continueWords);
      if (checkLabel || continueLabel) return kind === 'check' ? checkLabel : continueLabel;
      const labelMatch = matchesLabel(words);
      const metadataMatch = kind === "check"
        ? ["check", "submit", "verify", "player-next"].some((token) => metadata.includes(token))
        : ["continue", "next", "done"].some((token) => metadata.includes(token));
      return labelMatch || metadataMatch;
    });
  }

  function detectNonTextualMode() {
    const root = document.querySelector("main") || document.body;
    const lines = (root.innerText || "").split(/\n+/).map(normalize).filter(Boolean);
    const instruction = fold(lines.slice(0, 10).join(" | "));
    const textualInstructions = [
      "escreva em", "traduza", "translate", "write in", "complete a frase",
      "complete o espaco", "complete the sentence", "selecione o significado",
      "select the correct meaning", "escreva a palavra", "write the missing word"
    ];
    if (textualInstructions.some((phrase) => instruction.includes(fold(phrase)))) return "";

    const audioPhrases = [
      "ouca e toque", "ouca e selecione", "toque no que ouvir", "selecione o som correto",
      "qual som voce ouviu", "digite o que voce ouve", "escreva o que voce ouve",
      "forme a frase que voce ouvir", "form a sentence you hear", "build the sentence you hear",
      "listen and tap", "listen and select", "tap what you hear", "select the correct sound",
      "what do you hear", "type what you hear"
    ];
    const speechPhrases = [
      "fale esta frase", "pronuncie esta frase", "leia em voz alta", "vamos falar",
      "speak this sentence", "say this sentence", "read aloud", "lets speak", "let's speak"
    ];
    if (audioPhrases.some((phrase) => instruction.includes(fold(phrase)))) {
      const page = snapshot();
      if (page.audioWordBankPrompt && page.exerciseType === 'word_bank' &&
          (page.wordBankTokens.length || findProgressButton('check'))) return "";
      return "audio";
    }
    if (speechPhrases.some((phrase) => instruction.includes(fold(phrase)))) return "speech";
    if (isAudioMatchingExercise(root, instruction)) return "audio";
    return "";
  }

  function isAudioMatchingExercise(root, instruction) {
    const matchingPrompt = /combine os pares|combina os pares|combine os cartoes|combina os cartoes|match the pairs|match the cards|pair the cards|match each pair/i.test(instruction);
    if (!matchingPrompt) return false;

    const capabilityButton = visibleButtons().some((candidate) => {
      const label = fold(`${candidate.innerText || candidate.textContent} ${candidate.getAttribute("aria-label") || ""}`);
      return ["nao posso ouvir", "nao consigo ouvir", "cant listen", "can't listen", "cannot listen"]
        .some((phrase) => label.includes(fold(phrase)));
    });
    if (!capabilityButton) return false;

    const cards = [...root.querySelectorAll("button, [role='button']")]
      .filter(isVisible)
      .filter((candidate) => {
        const text = normalize(candidate.innerText || candidate.textContent);
        const metadata = fold(`${candidate.getAttribute("data-test") || ""} ${candidate.getAttribute("data-testid") || ""}`);
        return /match|pair|card/.test(metadata) || /^\d/.test(text);
      });
    const audioCards = cards.filter((candidate) => {
      const text = normalize(candidate.innerText || candidate.textContent).replace(/^\d+\s*/, "");
      const metadata = fold(`${candidate.getAttribute("data-test") || ""} ${candidate.getAttribute("data-testid") || ""} ${candidate.getAttribute("aria-label") || ""}`);
      return !/[\p{L}\p{N}]/u.test(text) || /audio|sound|listen|ouvir|play/.test(metadata) || Boolean(candidate.querySelector("audio, [data-test*='audio'], [data-testid*='audio']"));
    });
    const textCards = cards.filter((candidate) => /[\p{L}]/u.test(normalize(candidate.innerText || candidate.textContent).replace(/^\d+\s*/, "")));
    return audioCards.length >= 2 && textCards.length >= 2;
  }

  async function handleAudioOrSpeech(detectedMode = "", runId = null, waitForCapability = false) {
    // A readable bank is solved from text even if the page also offers a
    // can't-listen button. The heading alone does not require skipping it.
    if (!detectedMode && snapshot().exerciseType === 'word_bank') return null;
    const roots = [
      "cant listen", "can't listen", "cannot listen", "nao consigo ouvir", "sem audio",
      "nao posso ouvir", "nao quero ouvir",
      "cant speak", "can't speak", "cannot speak", "nao consigo falar", "sem microfone",
      "nao posso falar", "nao quero falar"
    ];
    const findCapabilityButton = (requireEnabled = true) => visibleButtons().find((candidate) => {
      if (requireEnabled && candidate.disabled) return false;
      const label = fold(`${candidate.innerText || candidate.textContent || ""} ${candidate.getAttribute("aria-label") || ""} ${candidate.getAttribute("title") || ""}`);
      return roots.some((text) => label.includes(fold(text)));
    });
    let button = findCapabilityButton(true);
    if (!button && waitForCapability && findCapabilityButton(false)) {
      state.status = detectedMode === "speech"
        ? "Aguardando liberação do botão de voz"
        : "Aguardando liberação do botão de áudio";
      publish();
      button = await waitFor(() => findCapabilityButton(true), 5000, runId, 40);
    }
    if (!isCurrent(runId)) return null;
    if (button && clickCapabilityButton(button, runId)) {
      return { kind: "disable" };
    }
    if (!detectedMode) return null;

    const skipWords = ["pular", "skip", "pular exercicio", "skip exercise", "agora nao", "not now"];
    const skipButton = visibleButtons().find((candidate) => {
      if (candidate.disabled || candidate.getAttribute("aria-disabled") === "true") return false;
      const label = fold(`${candidate.innerText || candidate.textContent} ${candidate.getAttribute("aria-label") || ""} ${candidate.getAttribute("title") || ""}`);
      const metadata = fold(`${candidate.getAttribute("data-test") || ""} ${candidate.getAttribute("data-testid") || ""}`);
      return skipWords.some((word) => label === fold(word) || label.startsWith(`${fold(word)} `)) ||
        ["challenge-skip", "skip-challenge", "player-skip"].some((token) => metadata.includes(token));
    });
    if (!skipButton) return null;
    clickElement(skipButton, runId);
    return { kind: "skip" };
  }

  async function applyNonTextualHandling(handled, previousScreen, runId) {
    if (!isCurrent(runId) || !handled) return false;
    state.pendingSkip = true;
    if (handled.kind === "skip") {
      state.status = "Pulando exercício de áudio/voz";
      publish();
      await waitForScreenChange(previousScreen, runId);
      if (!isCurrent(runId)) return false;
      state.phase = "answer";
      return true;
    }
    if (handled.kind === "disable") {
      state.status = "Desativando áudio/voz";
      publish();
      await delay(TIMING.afterDialog);
      if (!isCurrent(runId)) return false;
      await confirmDialogIfNeeded(runId);
      if (!isCurrent(runId)) return false;
      const outcome = await waitFor(() => {
        if (findProgressButton("continue")) return "continue";
        if (screenSignature() !== previousScreen) return "changed";
        return null;
      }, 1800, runId, TIMING.progressPoll);
      if (!isCurrent(runId)) return false;
      state.phase = outcome === "continue" ? "advance" : "answer";
      state.status = outcome === "continue" ? "Aguardando continuar" : "Áudio/voz desativado; relendo a tela";
      publish();
      if (!outcome) await delay(TIMING.afterToggle);
      return true;
    }
    return false;
  }

  async function confirmDialogIfNeeded(runId) {
    const words = ["turn off", "desativar", "disable", "confirmar", "ok"];
    const dialog = document.querySelector("[role='dialog']");
    if (!dialog) return;
    const button = [...dialog.querySelectorAll("button, [role='button']")].find((candidate) => {
      if (!isVisible(candidate)) return false;
      const label = fold(`${candidate.innerText} ${candidate.getAttribute("aria-label") || ""}`);
      return words.some((word) => label.includes(fold(word)));
    });
    if (button) clickElement(button, runId);
  }

  function visibleButtons() {
    return [...document.querySelectorAll("button, [role='button']")].filter(isVisible);
  }

  function accessibleElementText(element) {
    if (!element) return "";
    const numbered = numberedChoice(element);
    if (numbered) return numbered;
    const direct = decodeHtmlEntities(normalize(element.innerText || element.textContent));
    if (direct) return direct;
    const aria = decodeHtmlEntities(normalize(element.getAttribute?.("aria-label")));
    if (aria) return aria;

    const labelledBy = normalize(element.getAttribute?.("aria-labelledby"));
    if (labelledBy) {
      const labelledText = labelledBy.split(/\s+/)
        .map((id) => normalize(document.getElementById(id)?.innerText || document.getElementById(id)?.textContent))
        .filter(Boolean)
        .join(" ");
      if (labelledText) return normalize(labelledText);
    }

    const labels = element.labels ? [...element.labels] : [];
    const labelText = normalize(labels.map((label) => label.innerText || label.textContent).join(" "));
    if (labelText) return labelText;

    const nearbyChoice = nearbyChoiceLabel(element);
    if (nearbyChoice) return nearbyChoice;

    const role = fold(element.getAttribute?.("role"));
    const type = fold(element.getAttribute?.("type"));
    if (["radio", "checkbox"].includes(role) || ["radio", "checkbox"].includes(type)) {
      let parent = element.parentElement;
      for (let level = 0; parent && level < 4; level += 1, parent = parent.parentElement) {
        const nearby = normalize(parent.innerText || parent.textContent);
        if (nearby && nearby.length <= 180) return nearby;
      }
    }
    return "";
  }

  function nearbyChoiceLabel(element) {
    if (!element?.getBoundingClientRect) return "";
    const metadata = fold(`${element.getAttribute?.("aria-label") || ""} ${element.getAttribute?.("title") || ""} ${element.getAttribute?.("data-test") || ""} ${element.getAttribute?.("data-testid") || ""}`);
    if (["audio", "sound", "speaker", "listen", "play"].some((token) => metadata.includes(token))) return "";

    const enclosingLabel = element.closest?.("label");
    const enclosingText = normalize(enclosingLabel?.innerText || enclosingLabel?.textContent);
    if (enclosingText && enclosingText.length <= 180) return enclosingText;

    const rect = element.getBoundingClientRect();
    const squareControl = rect.width >= 24 && rect.width <= 90 && rect.height >= 24 && rect.height <= 90 &&
      rect.width / rect.height >= 0.6 && rect.width / rect.height <= 1.65;
    if (!squareControl || element.querySelector?.("audio, svg[data-test*='audio'], svg[data-testid*='audio']")) return "";

    let parent = element.parentElement;
    for (let level = 0; parent && level < 3; level += 1, parent = parent.parentElement) {
      const nearby = normalize(parent.innerText || parent.textContent);
      if (nearby && nearby.length >= 2 && nearby.length <= 180) return nearby;
    }
    return "";
  }

  function captureStoryNarrative() {
    const root = document.querySelector("main") || document.body;
    const storyPage = /\/stories?(\/|$)/i.test(location.pathname) ||
      Boolean(root.querySelector("[data-test*='stor'], [data-testid*='stor']"));
    if (!storyPage) return;
    const ignored = new Set(["continue", "continuar", "check", "verificar", "like", "dislike", "report", "reportar"]);
    const lines = (root.innerText || "").split(/\n+/)
      .map(normalize)
      .filter((line) => line.length >= 2 && line.length <= 500)
      .filter((line) => !ignored.has(fold(line)));
    const combined = [...state.storyContext, ...lines]
      .filter((line, index, all) => all.findIndex((candidate) => fold(candidate) === fold(line)) === index)
      .slice(-60);
    state.storyContext = combined;
  }

  function isModelCandidate(element) {
    if (DOM.isSensitiveInput(element) || isTranslationHint(element)) return false;
    if (isWritableElement(element)) return true;
    const label = accessibleElementText(element);
    if (!label || isForbiddenControl(element)) return false;
    const progress = ["check", "verificar", "corrigir", "continue", "continuar", "next", "proximo"];
    return !progress.some((word) => fold(label) === fold(word));
  }

  function numberedChoice(element) {
    if (isTranslationHint(element) || DOM.isStrictWritableTarget(element)) return null;
    if (!element.matches?.('button, [role="button"], [role="radio"], [role="option"], [tabindex]')) return null;
    const badge = [...element.querySelectorAll('span, div, kbd')].find((node) =>
      node.children.length === 0 && /^[1-8]$/.test(normalize(node.textContent)));
    if (!badge) return null;
    const text = normalize(element.textContent);
    const number = normalize(badge.textContent);
    if (!text.startsWith(number)) return null;
    const answer = normalize(text.slice(number.length));
    return answer && answer.length <= 200 ? answer : null;
  }

  function isChoiceElement(element) {
    if (DOM.isStrictWritableTarget(element)) return false;
    const tokenMetadata = `${element.getAttribute("data-test") || ""} ${element.getAttribute("data-testid") || ""}`;
    if (/tap-token|word-bank-token/.test(tokenMetadata)) return false;
    const role = fold(element.getAttribute("role"));
    const type = fold(element.getAttribute("type"));
    const dataTest = fold(`${element.getAttribute("data-test") || ""} ${element.getAttribute("data-testid") || ""}`);
    const label = normalize(element.innerText || element.textContent);
    const nearbyLabel = nearbyChoiceLabel(element);
    return role === "radio" || role === "checkbox" || role === "option" ||
      type === "radio" || type === "checkbox" || dataTest.includes("challenge-choice") ||
      dataTest.includes("stories-choice") || dataTest.includes("story-choice") ||
      /^\d+\s+\S/.test(label) || Boolean(numberedChoice(element)) || Boolean(nearbyLabel);
  }

  function isAudioElementDescriptor(item) {
    if (item.kind === "choice") return false;
    const metadata = fold(`${item.dataTest || ""} ${item.ariaLabel || ""}`);
    return ["audio", "sound", "speaker", "listen", "play audio", "play sound"]
      .some((token) => metadata.includes(token)) || metadata === "play";
  }

  function isForbiddenControl(element) {
    if (isTranslationHint(element)) return true;
    const visibleLabel = fold(element.innerText || element.textContent);
    const metadata = fold(`${element.getAttribute("aria-label") || ""} ${element.getAttribute("title") || ""} ${element.getAttribute("data-test") || ""} ${element.getAttribute("data-testid") || ""}`);
    const navigationPhrases = [
      "sair da licao", "exit lesson", "quit lesson", "close lesson", "fechar licao",
      "perder progresso", "lose progress", "learn more", "saiba mais", "aprenda mais"
    ];
    if (navigationPhrases.some((phrase) => visibleLabel.includes(fold(phrase)) || metadata.includes(fold(phrase)))) return true;
    const commercialPhrases = [
      "obter super duolingo", "get super duolingo", "ver todos os planos", "see all plans",
      "plano familia", "family plan", "google pay", "apple pay", "assinar", "subscribe",
      "iniciar teste gratis", "start free trial", "upgrade", "comprar", "purchase"
    ];
    if (commercialPhrases.some((phrase) => visibleLabel.includes(fold(phrase)) || metadata.includes(fold(phrase)))) return true;
    const translationHintMetadata = [
      "word-tooltip", "translation-tooltip", "translate-prompt", "tap-to-translate",
      "word-translation", "dictionary-popup", "vocabulary-tooltip"
    ];
    if (translationHintMetadata.some((token) => metadata.includes(token))) return true;
    const unsafeMetadata = [
      "close", "exit", "quit", "skip", "report", "purchase", "subscription",
      "checkout", "paywall", "payment", "pricing", "upgrade"
    ];
    if (unsafeMetadata.some((word) => metadata.includes(word))) return true;
    const reactionLabels = ["like", "dislike", "report", "reportar"];
    if (reactionLabels.includes(visibleLabel)) return true;
    const link = element.closest("a[href]");
    return Boolean(link && !link.getAttribute("href")?.startsWith("#"));
  }

  function dismissWordTranslationHints() {
    const root = document.querySelector("main") || document.body;
    const selectors = [
      "[role='tooltip']",
      "[data-test*='word-tooltip']", "[data-testid*='word-tooltip']",
      "[data-test*='translation-tooltip']", "[data-testid*='translation-tooltip']",
      "[data-test*='dictionary-popup']", "[data-testid*='dictionary-popup']"
    ].join(", ");
    const openHint = [...root.querySelectorAll(selectors)].find(isVisible);
    if (!openHint) return false;
    const keyboardOptions = {
      key: "Escape", code: "Escape", keyCode: 27, which: 27,
      bubbles: true, cancelable: true
    };
    const active = document.activeElement;
    active?.dispatchEvent?.(new KeyboardEvent("keydown", keyboardOptions));
    active?.dispatchEvent?.(new KeyboardEvent("keyup", keyboardOptions));
    document.dispatchEvent(new KeyboardEvent("keydown", keyboardOptions));
    document.dispatchEvent(new KeyboardEvent("keyup", keyboardOptions));
    active?.blur?.();
    return true;
  }

  function isCommercialScreen() {
    const root = document.querySelector("main") || document.body;
    const text = fold(root.innerText || "");
    const phrases = [
      "super duolingo", "plano familia", "family plan", "ver todos os planos",
      "see all plans", "google pay", "apple pay", "por mes", "per month",
      "economize ate", "save up to", "teste gratis", "free trial"
    ];
    const phraseHits = phrases.filter((phrase) => text.includes(fold(phrase))).length;
    const commercialMetadata = [...root.querySelectorAll("[data-test], [data-testid]")].some((element) => {
      const metadata = fold(`${element.getAttribute("data-test") || ""} ${element.getAttribute("data-testid") || ""}`);
      return ["purchase", "subscription", "checkout", "paywall", "payment", "pricing"]
        .some((token) => metadata.includes(token));
    });
    return commercialMetadata || phraseHits >= 2;
  }

  async function recoverExitDialog(runId) {
    const dialog = document.querySelector("[role='dialog']") || document.body;
    const text = fold(dialog.innerText || "");
    const isExitWarning = text.includes("perder o seu progresso") || text.includes("lose your progress") || text.includes("perderas tu progreso");
    if (!isExitWarning) return false;
    const safeButton = [...dialog.querySelectorAll("button, [role='button']")]
      .filter(isVisible)
      .find((button) => {
        const label = fold(`${button.innerText || button.textContent} ${button.getAttribute("aria-label") || ""}`);
        const safeLabels = ["aprenda mais", "continuar aprendendo", "keep learning", "stay", "cancelar", "cancel"];
        return safeLabels.some((safe) => label.includes(fold(safe)));
      });
    if (!safeButton) throw new Error("ERRO 416 - Encontrei o aviso de saída, mas não o botão seguro para voltar à lição.");
    clickElement(safeButton, runId);
    return true;
  }

  function finishSessionIfNeeded(runId) {
    const root = document.querySelector("main") || document.body;
    const pageText = fold(root.innerText || "");
    const completionPhrases = [
      "licao concluida", "sessao concluida", "pratica concluida", "historia concluida",
      "lesson complete", "session complete", "practice complete", "story complete",
      "lesson summary", "resumo da licao", "you completed this lesson"
    ];
    const completionMetadata = [...root.querySelectorAll("[data-test], [data-testid]")].some((element) => {
      const metadata = fold(`${element.getAttribute("data-test") || ""} ${element.getAttribute("data-testid") || ""}`);
      return ["lesson-complete", "session-complete", "practice-complete", "story-complete", "end-screen"]
        .some((token) => metadata.includes(token));
    });
    if (!completionMetadata && !completionPhrases.some((phrase) => pageText.includes(fold(phrase)))) return false;

    const finalContinue = findProgressButton("continue");
    if (finalContinue) clickProgressButton(finalContinue, runId);
    stop("Sessão concluída");
    return true;
  }

  function isTranslationHint(element) {
    return Boolean(element.closest?.([
      '[role="tooltip"]', '[data-test*="hint-token"]', '[data-testid*="hint-token"]',
      '[data-test="hint-sentence"]', '[data-testid="hint-sentence"]',
      '[data-test*="word-tooltip"]', '[data-testid*="word-tooltip"]',
      '[data-test*="translation-tooltip"]', '[data-testid*="translation-tooltip"]',
      '[data-test*="dictionary"]', '[data-testid*="dictionary"]',
      '[data-test*="translate-prompt"]', '[data-testid*="translate-prompt"]'
    ].join(', ')));
  }

  function isAnswerCandidateVisible(element) {
    if (isVisible(element)) return true;
    if (!DOM.isStrictWritableTarget(element)) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (rect.height <= 2 || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    if (rect.width > 0) return true;
    // An empty inline editing host has a rendered line box but zero width.
    // Do not confuse it with hidden 0x0 textarea buffers used by the page.
    if (rect.width !== 0 || !DOM.isContentEditableControl(element) || !element.hasAttribute('contenteditable') || !element.getClientRects().length) return false;
    let visibleParent = false;
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const parentStyle = getComputedStyle(parent);
      if (parentStyle.display === 'none' || parentStyle.visibility === 'hidden' || Number(parentStyle.opacity) === 0) return false;
      const parentRect = parent.getBoundingClientRect();
      if (parentRect.width > 2 && parentRect.height > 2) visibleParent = true;
    }
    return visibleParent;
  }

  function isVisible(element) {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 2 && rect.height > 2 && style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) !== 0;
  }

  async function waitFor(test, timeout, runId, interval = 250) {
    const started = Date.now();
    while (Date.now() - started < timeout && isCurrent(runId)) {
      const result = test();
      if (result) return result;
      await delay(interval);
    }
    return null;
  }

  function isCurrent(runId) {
    if (!extensionContextAvailable()) {
      invalidateOldContext();
      return false;
    }
    return state.running && state.runId === runId;
  }

  function extensionContextAvailable() {
    if (contextInvalidated) return false;
    try {
      return Boolean(chrome?.runtime?.id);
    } catch (_cause) {
      return false;
    }
  }

  function invalidateOldContext() {
    if (contextInvalidated) return;
    contextInvalidated = true;
    state.running = false;
    state.paused = false;
    state.monitoringEnabled = false;
    state.phase = "idle";
    state.runId += 1;
    clearTimeout(monitorTimer);
    monitorObserver?.disconnect();
    monitorObserver = null;
    solveObserver?.disconnect();
    clearTimeout(solveTimer);
  }

  function stop(status) {
    cancelActiveSolveRequest();
    state.running = false;
    state.paused = false;
    state.status = state.monitoringEnabled ? "Monitorando atividade manual" : status;
    state.error = "";
    state.phase = "idle";
    state.runId += 1;
    publish();
  }

  function fail(message) {
    message = DuoSolverShared.formatError(message);
    saveFieldDiagnostic(message);
    if (!extensionContextAvailable()) {
      invalidateOldContext();
      return;
    }
    cancelActiveSolveRequest();
    state.running = false;
    state.paused = true;
    state.status = "Intervenção necessária";
    state.error = message;
    state.runId += 1;
    publish();
  }

  function saveFieldDiagnostic(message) {
    if (!extensionContextAvailable()) return;
    try {
      const root = document.querySelector('main') || document.body;
      const fields = [...root.querySelectorAll('input, textarea, [contenteditable], [role="textbox"]')]
        .filter((element) => !DOM.isSensitiveInput(element)).slice(0, 20).map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            tag: element.tagName.toLowerCase(), type: element.getAttribute('type') || '',
            role: element.getAttribute('role') || '', dataTest: element.getAttribute('data-test') || element.getAttribute('data-testid') || '',
            contenteditable: element.getAttribute('contenteditable'), inheritedEditable: Boolean(element.isContentEditable),
            disabled: Boolean(element.disabled), readOnly: Boolean(element.readOnly),
            width: rect.width, height: rect.height, visible: isAnswerCandidateVisible(element),
            writable: DOM.isStrictWritableTarget(element), inTranslationHint: isTranslationHint(element)
          };
        });
      chrome.storage.local.set({ lastExerciseDiagnostic: { version: extensionVersion(), message, fields, exerciseType: snapshot().exerciseType, choices: snapshot().multipleChoiceOptions, createdAt: Date.now() } }).catch(() => {});
    } catch (_cause) { /* Diagnostic capture must never interfere with the user. */ }
  }

  function publicState() {
    return {
      running: state.running,
      paused: state.paused,
      monitoringEnabled: state.monitoringEnabled,
      completed: state.completed,
      correct: state.correct,
      status: state.status,
      error: state.error
    };
  }

  function publish() {
    if (!extensionContextAvailable()) {
      invalidateOldContext();
      return;
    }
    try {
      const pending = chrome.runtime.sendMessage({
        type: MESSAGES.stateUpdate,
        state: publicState()
      });
      pending?.catch?.((cause) => {
        if (/extension context invalidated/i.test(cause?.message || "")) invalidateOldContext();
      });
    } catch (_cause) {
      invalidateOldContext();
    }
  }

  function watchSolvePage(page, runId) {
    const key = makeChallengeKey(page);
    let changed = false;
    const observer = new MutationObserver(() => {
      clearTimeout(solveTimer);
      solveTimer = setTimeout(() => {
        if (!isCurrent(runId)) return;
        if (isEvaluatedFeedbackScreen() || makeChallengeKey(snapshot()) !== key) {
          changed = true;
          cancelActiveSolveRequest();
        }
      }, 60);
    });
    solveObserver = observer;
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'aria-selected', 'aria-checked', 'aria-pressed', 'data-state'] });
    return { changed: () => changed, stop() { observer.disconnect(); clearTimeout(solveTimer); if (solveObserver === observer) solveObserver = null; } };
  }

  function cancelActiveSolveRequest() {
    solveObserver?.disconnect();
    solveObserver = null;
    clearTimeout(solveTimer);
    const requestId = state.activeSolveRequestId;
    if (!requestId || !extensionContextAvailable()) return;
    state.activeSolveRequestId = "";
    try {
      chrome.runtime.sendMessage({ type: MESSAGES.cancelSolve, requestId }).catch?.(() => {});
    } catch (_cause) {
      // O contexto pode ter sido recarregado enquanto a solicitação era cancelada.
    }
  }

  function schedulePassiveMonitoring(delayMs = 160) {
    if (!extensionContextAvailable()) {
      invalidateOldContext();
      return;
    }
    if (!state.monitoringEnabled || state.running) return;
    clearTimeout(monitorTimer);
    monitorTimer = setTimeout(runPassiveMonitoring, delayMs);
  }

  function startMonitorObserver() {
    if (monitorObserver || !state.monitoringEnabled) return;
    const root = document.body;
    if (!root) return;
    monitorObserver = new MutationObserver(() => schedulePassiveMonitoring(40));
    monitorObserver.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["disabled", "aria-selected", "aria-checked", "aria-pressed", "data-state"] });
  }

  function stopMonitorObserver() {
    monitorObserver?.disconnect();
    monitorObserver = null;
    clearTimeout(monitorTimer);
  }

  async function runPassiveMonitoring() {
    if (!extensionContextAvailable()) {
      invalidateOldContext();
      return;
    }
    if (!state.monitoringEnabled || state.running) return;
    if (monitorBusy) { monitorPending = true; return; }
    monitorBusy = true;
    try {
      const feedbackVisible = isEvaluatedFeedbackScreen();
      const page = snapshot();
      if (!feedbackVisible && page.exerciseType !== "general") {
        rememberCurrentChallenge(page);
        if (findProgressButton("check")) captureManualAnswer();
        if (!state.paused && state.status !== "Monitorando atividade manual") {
          state.status = "Monitorando atividade manual";
          state.error = "";
          publish();
        }
        return;
      }

      if (feedbackVisible) {
        captureManualAnswer();
        const learnedSuccessfulAnswer = await learnFromSuccessfulFeedback();
        const learnedCorrection = await learnFromFeedback();
        if (!state.running && (learnedSuccessfulAnswer || learnedCorrection)) {
          state.status = learnedCorrection
            ? "Correção manual aprendida"
            : "Resposta manual correta aprendida";
          state.error = "";
          publish();
        }
      }
    } catch (_cause) {
      // O monitor é passivo: uma tela transitória nunca deve interromper o usuário.
    } finally {
      monitorBusy = false;
      if (monitorPending) { monitorPending = false; schedulePassiveMonitoring(0); }
    }
  }

  function onManualInteraction(event) {
    if (!event.isTrusted || !extensionContextAvailable() || DuoSolverWriting.isWriting()) return;
    if (state.running) {
      cancelActiveSolveRequest();
      state.running = false;
      state.paused = true;
      state.runId += 1;
      state.monitoringEnabled = true;
      chrome.storage.local.set({ monitoringEnabled: true }).catch(() => {});
      state.status = 'Você assumiu o exercício; aprendizado manual ativo';
      state.error = '';
      startMonitorObserver();
      publish();
    }
    if (!state.monitoringEnabled) return;
    if (!isEvaluatedFeedbackScreen()) {
      const page = snapshot();
      if (page.exerciseType !== 'general') rememberCurrentChallenge(page);
      captureManualAnswer();
    } else {
      // Read synchronously before the user's Continue/Enter removes the feedback.
      learnVisibleFeedback().catch(() => {});
    }
    schedulePassiveMonitoring(40);
  }
  for (const type of ['pointerdown', 'keydown', 'input', 'change']) {
    document.addEventListener(type, onManualInteraction, true);
  }
  window.addEventListener('pagehide', () => { cancelActiveSolveRequest(); state.running = false; state.runId += 1; });

  document.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    if (!state.monitoringEnabled || state.running) return;
    const control = event.target?.closest?.("button, [role='button']");
    const check = findProgressButton("check");
    if (control && check && (control === check || check.contains(control))) captureManualAnswer();
    else if (control && !isForbiddenControl(control) && isChoiceElement(control)) {
      const page = snapshot();
      if (page.exerciseType !== "general") rememberCurrentChallenge(page);
      const clickedAnswer = normalize(accessibleElementText(control)).replace(/^\d+\s+/, "");
      if (clickedAnswer && clickedAnswer.length <= 500) state.lastAttemptAnswer = clickedAnswer;
    }
    schedulePassiveMonitoring(60);
  }, true);
  document.addEventListener("input", () => schedulePassiveMonitoring(80), true);
  document.addEventListener("change", () => schedulePassiveMonitoring(80), true);

  try {
    chrome.storage.local.get({ monitoringEnabled: true }).then(({ monitoringEnabled }) => {
      if (!extensionContextAvailable()) {
        invalidateOldContext();
        return;
      }
      state.monitoringEnabled = Boolean(monitoringEnabled);
      if (state.monitoringEnabled && !state.running && !state.paused) {
        startMonitorObserver();
        state.status = "Monitorando atividade manual";
        publish();
        schedulePassiveMonitoring(0);
      }
    }).catch((cause) => {
      if (/extension context invalidated/i.test(cause?.message || "")) invalidateOldContext();
    });
  } catch (_cause) {
    invalidateOldContext();
  }
})();
