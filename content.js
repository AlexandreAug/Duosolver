(() => {
  const state = {
    running: false,
    paused: false,
    monitoringEnabled: false,
    target: 0,
    completed: 0,
    correct: 0,
    pendingSkip: false,
    status: "Parado",
    error: "",
    phase: "idle",
    runId: 0,
    currentChallengeKey: "",
    currentChallengeLabel: "",
    lastCorrectionSignature: "",
    repeatedCorrectionCount: 0,
    lastWordBankSwitchKey: "",
    lastAttemptAnswer: "",
    lastProcessedFeedbackSignature: "",
    consecutiveErrors: 0,
    automaticRecoveryCount: 0,
    storyContext: []
  };
  let monitorTimer = 0;
  let monitorBusy = false;
  let contextInvalidated = false;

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
  const TEXT_INPUT_SELECTOR = "input:not([type='hidden']):not([type='checkbox']):not([type='radio']):not([type='button']):not([type='submit']):not([type='reset']):not([type='file']):not([type='range']):not([type='color'])";
  const normalize = (value) => (value || "").replace(/\s+/g, " ").trim();
  const fold = (value) => normalize(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "DUOSOLVER_START") {
      if (state.running) {
        sendResponse({ ok: true, state: publicState() });
        return;
      }
      Object.assign(state, {
        running: true,
        paused: false,
        target: message.target,
        completed: 0,
        correct: 0,
        pendingSkip: false,
        status: "Procurando exercício",
        error: "",
        phase: "answer",
        currentChallengeKey: "",
        currentChallengeLabel: "",
        lastCorrectionSignature: "",
        repeatedCorrectionCount: 0,
        lastWordBankSwitchKey: "",
        lastAttemptAnswer: "",
        lastProcessedFeedbackSignature: "",
        consecutiveErrors: 0,
        automaticRecoveryCount: 0,
        storyContext: [],
        runId: state.runId + 1
      });
      publish();
      run(state.runId);
      sendResponse({ ok: true, state: publicState() });
    }

    if (message?.type === "DUOSOLVER_RESUME") {
      if (!state.paused) {
        sendResponse({ ok: true, state: publicState() });
        return;
      }
      resumeAfterIntervention();
      sendResponse({ ok: true, state: publicState() });
    }

    if (message?.type === "DUOSOLVER_STOP") {
      stop("Parado pelo usuário");
      sendResponse({ ok: true, state: publicState() });
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.monitoringEnabled) return;
    state.monitoringEnabled = Boolean(changes.monitoringEnabled.newValue);
    if (state.monitoringEnabled) {
      if (!state.running && !state.paused) state.status = "Monitorando atividade manual";
      schedulePassiveMonitoring(0);
    } else if (!state.running && !state.paused) {
      state.status = "Parado";
      state.error = "";
    }
    publish();
  });

  function resumeAfterIntervention() {
    state.running = true;
    state.paused = false;
    state.error = "";
    state.runId += 1;
    captureManualAnswer();
    const continueButton = findProgressButton("continue");
    const checkButton = continueButton ? null : findProgressButton("check");
    if (continueButton) {
      state.phase = "advance";
      state.status = "Retomando após intervenção";
    } else if (checkButton) {
      clickElement(checkButton);
      state.phase = "advance";
      state.status = "Verificando resposta manual";
    } else {
      state.phase = "answer";
      state.status = "Retomando exercício";
    }
    publish();
    run(state.runId);
  }

  async function run(runId) {
    while (isCurrent(runId) && (state.target === 0 || state.completed < state.target)) {
      try {
        if (state.phase === "advance") {
          await advance(runId);
        } else {
          await answerCurrent(runId);
        }
      } catch (cause) {
        if (!isCurrent(runId)) return;
        if (recoverVisibleFeedback()) continue;
        fail(cause?.message || "Erro inesperado.");
        return;
      }
    }
    if (isCurrent(runId) && state.target > 0 && state.completed >= state.target) stop("Meta concluída");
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

  function isEvaluatedFeedbackScreen() {
    const root = document.querySelector("main") || document.body;
    const text = fold(root.innerText || "");
    const feedbackPhrases = [
      "resposta correta", "correct answer", "respuesta correcta",
      "resposta certa", "answer accepted", "resposta incorreta", "incorrect answer",
      "excelente", "muito bem", "great job", "awesome", "perfect", "perfeito", "bien hecho"
    ];
    const feedbackMetadata = [...root.querySelectorAll("[data-test], [data-testid]")].some((element) => {
      const metadata = fold(`${element.getAttribute("data-test") || ""} ${element.getAttribute("data-testid") || ""}`);
      return ["blame", "correct", "incorrect", "feedback"].some((token) => metadata.includes(token));
    });
    return feedbackMetadata || feedbackPhrases.some((phrase) => text.includes(fold(phrase)));
  }

  async function answerCurrent(runId) {
    state.status = "Lendo exercício";
    publish();

    dismissWordTranslationHints();

    if (isCommercialScreen()) {
      throw new Error("Tela de assinatura ou pagamento detectada. Nenhuma opção foi selecionada; feche-a manualmente e pressione Continuar.");
    }

    if (await recoverExitDialog()) {
      state.status = "Retornando ao exercício";
      publish();
      await delay(TIMING.afterDialog);
      return;
    }

    if (finishSessionIfNeeded()) return;

    const transitionContinue = findProgressButton("continue");
    if (transitionContinue) {
      await passThroughContinue(transitionContinue, runId);
      return;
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
    if (await applyNonTextualHandling(earlyNonTextualHandled, earlyNonTextualScreen, runId)) return;
    if (earlyNonTextualMode) {
      throw new Error("Exercício de áudio/voz detectado, mas o controle para ignorá-lo não ficou disponível.");
    }

    const ready = await waitFor(() => {
      const continueButton = findProgressButton("continue");
      if (continueButton) return { kind: "continue", button: continueButton };
      const visiblePage = snapshot();
      if (!visiblePage.elements.length) return null;
      if (visiblePage.storyMode && visiblePage.exerciseType === "general") return null;
      return { kind: "exercise", page: visiblePage };
    }, 15000, runId, 80);
    if (!ready) {
      if (finishSessionIfNeeded()) return;
      throw new Error("Não encontrei uma atividade textual aberta.");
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
    const audioHandled = nonTextualMode ? await handleAudioOrSpeech(nonTextualMode) : null;
    if (await applyNonTextualHandling(audioHandled, previousAudioScreen, runId)) return;
    if (nonTextualMode) {
      throw new Error("Exercício de áudio/voz detectado, mas não encontrei 'não consigo ouvir/falar' nem o botão Pular.");
    }

    const page = ready.page || snapshot();
    const wordBankSwitchKey = makeChallengeKey(page);
    if (page.exerciseType === "text_input" && state.lastWordBankSwitchKey !== wordBankSwitchKey &&
        isEnglishToPortugueseChallenge(page) &&
        await switchToWordBankIfAvailable()) {
      state.lastWordBankSwitchKey = wordBankSwitchKey;
      state.status = "Mudando para banco de palavras";
      publish();
      await delay(TIMING.afterNavigation);
      return;
    }
    state.pendingSkip = false;
    rememberCurrentChallenge(page);
    const learning = await getLearningRecord(state.currentChallengeKey);
    const preferredAnswer = learning.answer;
    if (preferredAnswer) page.preferredAnswer = preferredAnswer;
    page.rejectedAnswers = learning.rejectedAnswers;
    page.mistakeCount = learning.mistakeCount;

    let activePage = page;
    let previousFingerprint = pageFingerprint(activePage);
    for (let round = 0; round < 6; round += 1) {
      activePage.retryLevel = round;
      state.status = round === 0 ? "Analisando cuidadosamente" : "Reanalisando cuidadosamente";
      publish();
      const writable = findWritableElement(activePage);
      let response;
      if (preferredAnswer && writable && activePage.textEntryMode !== "cloze") {
        state.status = "Usando resposta aprendida";
        publish();
        response = {
          ok: true,
          solution: { actions: [{ type: "fill", id: writable.id, value: preferredAnswer }] }
        };
      } else {
        response = await chrome.runtime.sendMessage({ type: "DUOSOLVER_SOLVE", snapshot: activePage });
      }
      if (!isCurrent(runId)) return;
      if (!response?.ok) throw new Error(response?.error || "Falha ao consultar a IA.");

      const livePageBeforeAction = snapshot();
      if (makeChallengeKey(livePageBeforeAction) !== makeChallengeKey(activePage)) {
        state.status = "A atividade mudou; relendo a tela atual";
        state.lastAttemptAnswer = "";
        publish();
        await delay(80);
        return;
      }

      const actions = response.solution?.actions || [];
      if (!actions.length) throw new Error("Não consegui resolver este tipo de exercício automaticamente.");
      const attemptedAnswer = summarizeActions(actions, activePage);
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
      if (!executed) {
        state.automaticRecoveryCount += 1;
        if (state.automaticRecoveryCount >= 8) {
          throw new Error("O Duolingo recriou o controle oito vezes seguidas. Não consegui estabilizar esta atividade automaticamente.");
        }
        state.status = `Controle atualizado; relendo automaticamente (${state.automaticRecoveryCount}/8)`;
        publish();
        await delay(100);
        return;
      }
      state.automaticRecoveryCount = 0;
      if (!isCurrent(runId)) return;

      const progressButton = await waitFor(() =>
        findProgressButton("continue") || findProgressButton("check"), 900, runId, TIMING.progressPoll);
      if (progressButton && findProgressButton("continue")) {
        state.phase = "advance";
        state.status = "Resposta enviada";
        publish();
        return;
      }
      const check = progressButton || findProgressButton("check");
      if (check) {
        clickElement(check);
        state.phase = "advance";
        state.status = "Verificando resposta";
        publish();
        await delay(80);
        return;
      }

      if (actions.some((action) => action.type === "fill")) {
        state.status = "Confirmando o campo com Enter";
        publish();
        confirmFilledField(actions);
        const submitted = await waitFor(() =>
          findProgressButton("continue") || findProgressButton("check"), 900, runId, TIMING.progressPoll);
        if (submitted) {
          if (findProgressButton("continue")) {
            state.phase = "advance";
            state.status = "Resposta enviada";
          } else {
            clickElement(submitted);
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
      activePage = nextPage;
      previousFingerprint = nextFingerprint;
    }
    throw new Error("A resposta exige outra interação, mas o botão Verificar ainda não foi habilitado.");
  }

  function confirmFilledField(actions) {
    const fillAction = [...actions].reverse().find((action) => action.type === "fill");
    const actionElement = fillAction
      ? [...document.querySelectorAll("[data-duosolver-id]")]
        .find((candidate) => candidate.dataset.duosolverId === fillAction.id)
      : null;
    const target = (actionElement && resolveWritableTarget(actionElement)) || document.activeElement;
    if (!target || target === document.body || target === document.documentElement) return false;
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
    const continueButton = await waitFor(() => findProgressButton("continue"), 30000, runId, TIMING.progressPoll);
    if (!continueButton) throw new Error("Não encontrei o botão para continuar após a resposta.");
    captureManualAnswer();
    const learnedSuccessfulAnswer = await learnFromSuccessfulFeedback();
    const learned = await learnFromFeedback();
    if (!state.pendingSkip) {
      state.completed += 1;
      if (!learned) {
        state.correct += 1;
        state.consecutiveErrors = 0;
      }
    }
    state.pendingSkip = false;
    stopRepeatedCorrectionLoop(learned);
    state.status = learned
      ? "Correção do Duolingo aprendida"
      : (learnedSuccessfulAnswer
        ? "Resposta correta aprendida; avançando"
        : (state.completed >= state.target ? "Meta concluída" : "Avançando"));
    publish();
    const previousScreen = screenSignature();
    clickElement(continueButton);
    state.lastProcessedFeedbackSignature = "";
    await waitForScreenChange(previousScreen, runId);
    state.phase = "answer";
    publish();
  }

  function snapshot() {
    let counter = 0;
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
      .filter(isVisible)
      .filter(isModelCandidate)
      .filter((el, index, all) => all.indexOf(el) === index)
      .slice(0, 100);

    const elements = candidates.map((el) => {
      let id = el.dataset.duosolverId;
      if (!id) {
        id = `ds-${Date.now().toString(36)}-${counter++}`;
        el.dataset.duosolverId = id;
      }
      const rect = el.getBoundingClientRect();
      return {
        id,
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute("role") || "",
        kind: isChoiceElement(el) ? "choice" : "control",
        dataTest: el.getAttribute("data-test") || el.getAttribute("data-testid") || "",
        text: accessibleElementText(el).slice(0, 220),
        ariaLabel: normalize(el.getAttribute("aria-label")).slice(0, 180),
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
    const translationPrompt = /translate|traduza|escreva em|write (this|in)|como se diz/i.test(fold(pageText));
    const writableElement = elements.find((item) => item.writable);
    const writable = Boolean(writableElement);
    const progressLabels = ["check", "verificar", "corrigir", "continue", "continuar", "proximo", "next"];
    const wordBankTokens = elements
      .filter((item) => item.tag === "button" || item.role === "button")
      .filter((item) => item.text && item.text.length <= 45 && !item.disabled)
      .filter((item) => !progressLabels.some((label) => fold(item.text) === fold(label)))
      .map(({ id, text, x, y }) => ({ id, text, x, y }));
    const inlineMeaningPrompt = /choose the (option|word) that means|escolha a (opcao|palavra) que significa|selecione a (opcao|palavra) que significa/i.test(fold(pageText));
    const storyQuestionPrompt = /what comes next|what happens next|o que vem depois|o que acontece depois/i.test(fold(pageText));
    const multipleChoicePrompt = inlineMeaningPrompt ||
      /selecione o significado correto|select the correct meaning|elige el significado correcto/i.test(fold(pageText));
    const clozeChoicePrompt = /complete a frase|complete o espaco vazio|complete the sentence|fill in the blank|escreva a palavra que falta|write the missing word|escribe la palabra que falta|completa la frase|completa el espacio/i.test(fold(pageText));
    const choicePrompt = multipleChoicePrompt || clozeChoicePrompt || storyQuestionPrompt;
    const storyMode = /\/stories?(\/|$)/i.test(location.pathname) ||
      Boolean(root.querySelector("[data-test*='stor'], [data-testid*='stor']")) ||
      elements.some((item) => /stories?|dialogue|conversation/.test(fold(item.dataTest)));
    const rawMultipleChoiceOptions = elements
      .filter((item) => !isAudioElementDescriptor(item))
      .filter((item) =>
        item.kind === "choice" ||
        /^\d+\s+\S/.test(item.text) ||
        ((choicePrompt || storyMode) && item.tabIndex === 0 &&
          item.width >= ((clozeChoicePrompt || inlineMeaningPrompt || storyQuestionPrompt || storyMode) ? 25 : 160) &&
          (!(clozeChoicePrompt || inlineMeaningPrompt || storyQuestionPrompt || storyMode) || item.width <= 320) &&
          item.text.length <= 150))
      .map(({ id, text, selected, disabled }) => ({
        id,
        text: text.replace(/^\d+\s+/, "").trim(),
        selected: Boolean(selected || (clozeChoicePrompt && disabled))
      }))
      .filter((item) => item.text);
    const multipleChoiceOptions = rawMultipleChoiceOptions.filter((item, index, all) =>
      all.findIndex((other) => fold(other.text) === fold(item.text)) === index);
    const hasExplicitChoices = multipleChoiceOptions.length >= 2 && multipleChoiceOptions.length <= 8;
    const exerciseType = writable && (translationPrompt || clozeChoicePrompt)
      ? "text_input"
      : ((choicePrompt || hasExplicitChoices) && multipleChoiceOptions.length >= 2
        ? "multiple_choice"
        : (translationPrompt && wordBankTokens.length >= 4 ? "word_bank" : "general"));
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
    const identityPromptLines = selectIdentityLines(challengePromptLines);

    return {
      pageText,
      elements,
      exerciseType,
      wordBankTokens: exerciseType === "word_bank" ? wordBankTokens : [],
      multipleChoiceOptions: exerciseType === "multiple_choice" ? multipleChoiceOptions : [],
      exercisePromptLines: exerciseType === "word_bank" || exerciseType === "text_input" ? exercisePromptLines : [],
      writableElement: exerciseType === "text_input" ? {
        id: writableElement.id,
        context: writableContextForId(writableElement.id)
      } : null,
      textEntryMode: exerciseType === "text_input" && clozeChoicePrompt ? "cloze" : "translation",
      storyMode,
      storyContext: state.storyContext.join("\n").slice(-7000),
      challengePromptLines: identityPromptLines,
      languageHint: document.documentElement.lang || "unknown"
    };
  }

  async function execute(actions, runId, actionPage) {
    if (actions.length > 40) throw new Error("A IA propôs ações demais; execução cancelada.");
    for (const action of actions) {
      if (!isCurrent(runId)) return false;
      const id = typeof action.id === "string" ? action.id : "";
      const element = resolveActionElement(id, actionPage);
      if (action.type === "click") {
        if (!element || !isVisible(element)) {
          return false;
        }
        if (isForbiddenControl(element)) throw new Error("A IA tentou usar um controle de navegação; o clique foi bloqueado.");
        clickElement(element);
      }
      else if (action.type === "fill") await fillElement(element || null, String(action.value || ""), runId);
      else throw new Error(`Ação desconhecida: ${action.type}`);
      await delay(action.type === "click" ? TIMING.actionClick : TIMING.actionFill);
    }
    return true;
  }

  function resolveActionElement(id, actionPage) {
    const exact = [...document.querySelectorAll("[data-duosolver-id]")]
      .find((element) => element.dataset.duosolverId === id && isVisible(element));
    if (exact) return exact;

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

    const expectedText = fold(descriptor.text);
    const expectedAria = fold(descriptor.ariaLabel);
    const expectedDataTest = fold(descriptor.dataTest);
    const ranked = candidates.map((candidate) => {
      const liveText = fold(accessibleElementText(candidate));
      const liveAria = fold(candidate.getAttribute("aria-label"));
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

  async function fillElement(element, value, runId) {
    const referenceRect = element?.getBoundingClientRect() || null;
    let target = element ? resolveDirectWritableTarget(element) : null;
    if (!target && element) {
      state.status = "Ativando a lacuna de escrita";
      publish();
      clickElement(element);
      target = await waitFor(() =>
        resolveDirectWritableTarget(element) ||
        resolveDirectWritableTarget(document.activeElement) ||
        resolveWritableTarget(element, referenceRect, true) ||
        findGlobalWritableTarget(referenceRect), 900, runId, 25);
    }
    if (!target) {
      state.status = "Procurando o campo com TAB";
      publish();
      target = await focusWritableByTab(element || document.querySelector("main") || document.body);
    }
    if (!target && element) target = resolveWritableTarget(element, referenceRect, true);
    if (!target) target = findGlobalWritableTarget(referenceRect);
    if (!target) {
      const active = document.activeElement;
      if (active && active !== document.body && active !== document.documentElement) {
        active.focus();
        if (writeBufferedValue(active, value)) return;
      }
      throw new Error("O Duolingo não expôs o receptor de texto depois que a lacuna recebeu foco.");
    }
    target.focus();
    let written = writeBufferedValue(target, value);
    await delay(70);
    if (!written || normalize(readWritableValue(target)) !== normalize(value)) {
      written = await writeIncrementally(target, value);
    }
    if (!written || normalize(readWritableValue(target)) !== normalize(value)) {
      throw new Error("Encontrei o campo, mas o Duolingo não aceitou o texto armazenado.");
    }
    target.dispatchEvent(new Event("change", { bubbles: true }));
    target.blur?.();
    await delay(25);
    target.focus({ preventScroll: true });
  }

  function writeBufferedValue(target, value) {
    if (!target || target === document.body || target === document.documentElement) return false;
    target.focus({ preventScroll: true });
    const beforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertFromPaste",
      data: value
    });
    target.dispatchEvent(beforeInput);

    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      target.select();
      const prototype = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      if (setter) setter.call(target, value);
      else target.value = value;
      target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: value }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
      return normalize(target.value) === normalize(value);
    }

    if (target.isContentEditable || isSafeAriaTextboxTarget(target)) {
      if (target.isContentEditable) selectElementContents(target);
      const inserted = target.isContentEditable && document.execCommand?.("insertText", false, value);
      if (!inserted) target.textContent = value;
      target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: value }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
      return normalize(target.textContent) === normalize(value);
    }

    if ("value" in target && typeof target.value === "string") {
      target.value = value;
      target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: value }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
      return normalize(target.value) === normalize(value);
    }
    return false;
  }

  async function writeIncrementally(target, value) {
    if (!target) return false;
    target.focus({ preventScroll: true });
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      const prototype = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
      const setValue = (nextValue) => setter ? setter.call(target, nextValue) : (target.value = nextValue);
      setValue("");
      target.dispatchEvent(new InputEvent("input", {
        bubbles: true, inputType: "deleteContentBackward", data: null
      }));
      let buffer = "";
      for (const character of value) {
        const keyboard = {
          key: character, code: "", keyCode: character.charCodeAt(0), which: character.charCodeAt(0),
          bubbles: true, cancelable: true
        };
        target.dispatchEvent(new KeyboardEvent("keydown", keyboard));
        target.dispatchEvent(new InputEvent("beforeinput", {
          bubbles: true, cancelable: true, inputType: "insertText", data: character
        }));
        buffer += character;
        setValue(buffer);
        target.dispatchEvent(new InputEvent("input", {
          bubbles: true, inputType: "insertText", data: character
        }));
        target.dispatchEvent(new KeyboardEvent("keyup", keyboard));
      }
      target.dispatchEvent(new Event("change", { bubbles: true }));
      await delay(70);
      return normalize(target.value) === normalize(value);
    }
    if (target.isContentEditable) {
      selectElementContents(target);
      const inserted = document.execCommand?.("insertText", false, value);
      if (!inserted) target.textContent = value;
      target.dispatchEvent(new InputEvent("input", {
        bubbles: true, inputType: "insertText", data: value
      }));
      await delay(70);
      return normalize(target.textContent) === normalize(value);
    }
    return false;
  }

  function readWritableValue(target) {
    if (!target) return "";
    if (typeof target.value === "string") return target.value;
    if (target.isContentEditable || isSafeAriaTextboxTarget(target)) return target.textContent || "";
    return "";
  }

  function selectElementContents(element) {
    const selection = window.getSelection?.();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function isSafeAriaTextboxTarget(element) {
    if (fold(element?.getAttribute?.("role")) !== "textbox") return false;
    if (element.isContentEditable || ("value" in element && typeof element.value === "string")) return true;
    return !normalize(element.textContent) && element.childElementCount === 0;
  }

  function findGlobalWritableTarget(referenceRect = null) {
    const root = document.querySelector("main") || document.body;
    const selector = [
      TEXT_INPUT_SELECTOR,
      "textarea",
      "[role='textbox']",
      "[contenteditable]:not([contenteditable='false'])",
      "[data-test*='challenge'][data-test*='input'] input",
      "[data-testid*='challenge'][data-testid*='input'] input"
    ].join(", ");
    const candidates = [...root.querySelectorAll(selector)]
      .filter((candidate) => !candidate.disabled && candidate.getAttribute("aria-disabled") !== "true")
      .filter((candidate) => getComputedStyle(candidate).display !== "none" && getComputedStyle(candidate).visibility !== "hidden")
      .map((candidate) => resolveDirectWritableTarget(candidate))
      .filter(Boolean)
      .filter((candidate, index, all) => all.indexOf(candidate) === index);
    if (!candidates.length) return null;
    if (!referenceRect) return candidates.find((candidate) => candidate.tabIndex >= 0) || candidates[0];
    return candidates.sort((left, right) =>
      distanceFromRect(referenceRect, left) - distanceFromRect(referenceRect, right))[0];
  }

  async function focusWritableByTab(referenceElement) {
    const focusableSelector = [
      TEXT_INPUT_SELECTOR,
      "textarea",
      "button",
      "select",
      "[href]",
      "[tabindex]:not([tabindex='-1'])",
      "[role='textbox']",
      "[contenteditable]:not([contenteditable='false'])"
    ].join(", ");
    const focusable = [...document.querySelectorAll(focusableSelector)]
      .filter((candidate, index, all) => all.indexOf(candidate) === index)
      .filter((candidate) => !candidate.disabled && candidate.getAttribute("aria-disabled") !== "true")
      .filter((candidate) => getComputedStyle(candidate).display !== "none" && getComputedStyle(candidate).visibility !== "hidden")
      .filter((candidate) => candidate.tabIndex >= 0);
    if (!focusable.length) return null;

    let start = focusable.indexOf(document.activeElement);
    if (start < 0) {
      start = focusable.findIndex((candidate) =>
        Boolean(referenceElement?.compareDocumentPosition?.(candidate) & Node.DOCUMENT_POSITION_FOLLOWING)) - 1;
    }
    const attempts = Math.min(focusable.length, 18);
    for (let offset = 1; offset <= attempts; offset += 1) {
      const candidate = focusable[(start + offset + focusable.length) % focusable.length];
      candidate.focus({ preventScroll: true });
      await delay(TIMING.focusStep);
      const active = document.activeElement;
      if (!active) continue;
      const direct = resolveDirectWritableTarget(active);
      if (direct) return direct;
    }
    return null;
  }

  function findWritableElement(page) {
    return page.elements.find((item) => item.writable && (item.tag === "input" || item.tag === "textarea"))
      || page.elements.find((item) => item.writable)
      || null;
  }

  function isWritableElement(element) {
    if (element.matches(`${TEXT_INPUT_SELECTOR}, textarea`)) return true;
    if (element.isContentEditable || fold(element.getAttribute("role")) === "textbox") return true;
    const dataTest = fold(`${element.getAttribute("data-test") || ""} ${element.getAttribute("data-testid") || ""}`);
    if (dataTest.includes("challenge") && dataTest.includes("input")) return true;
    return Boolean(element.querySelector?.(`${TEXT_INPUT_SELECTOR}, textarea, [role='textbox'], [contenteditable]:not([contenteditable='false'])`));
  }

  function resolveWritableTarget(element, referenceRect = null, allowGlobal = false) {
    const direct = resolveDirectWritableTarget(element);
    if (direct) return direct;
    const nestedEditable = [...(element.querySelectorAll?.([
      TEXT_INPUT_SELECTOR,
      "textarea",
      "[role='textbox']",
      "[contenteditable]:not([contenteditable='false'])"
    ].join(", ")) || [])]
      .map((candidate) => resolveDirectWritableTarget(candidate))
      .find(Boolean);
    if (nestedEditable) return nestedEditable;

    const nearbySelector = [
      TEXT_INPUT_SELECTOR,
      "textarea",
      "[role='textbox']",
      "[contenteditable]:not([contenteditable='false'])"
    ].join(", ");
    let ancestor = element.parentElement;
    for (let level = 0; ancestor && ancestor !== document.body && level < 6; level += 1) {
      const nearby = [...ancestor.querySelectorAll(nearbySelector)]
        .filter((candidate) => !candidate.disabled && candidate.getAttribute("aria-disabled") !== "true")
        .map((candidate) => resolveDirectWritableTarget(candidate))
        .filter(Boolean)
        .filter((candidate, index, all) => all.indexOf(candidate) === index)
        .sort((left, right) => distanceBetweenElements(element, left) - distanceBetweenElements(element, right));
      if (nearby.length) return nearby[0];
      ancestor = ancestor.parentElement;
    }
    if (allowGlobal) {
      const active = document.activeElement;
      const activeWritable = active?.getAttribute?.("aria-disabled") !== "true"
        ? resolveDirectWritableTarget(active)
        : null;
      if (activeWritable) return activeWritable;

      const origin = referenceRect || element.getBoundingClientRect();
      const globalCandidates = [...(document.querySelector("main") || document.body).querySelectorAll(nearbySelector)]
        .filter((candidate) => !candidate.disabled && candidate.getAttribute("aria-disabled") !== "true")
        .map((candidate) => resolveDirectWritableTarget(candidate))
        .filter(Boolean)
        .filter((candidate, index, all) => all.indexOf(candidate) === index)
        .sort((left, right) => distanceFromRect(origin, left) - distanceFromRect(origin, right));
      if (globalCandidates.length && distanceFromRect(origin, globalCandidates[0]) < 500) return globalCandidates[0];
    }
    return null;
  }

  function resolveDirectWritableTarget(element) {
    if (!element?.matches) return null;
    if (element.matches(`${TEXT_INPUT_SELECTOR}, textarea`)) {
      return element;
    }
    if ("value" in element && typeof element.value === "string") return element;
    const nestedNative = element.querySelector?.(`${TEXT_INPUT_SELECTOR}, textarea`);
    if (nestedNative) return nestedNative;
    if (element.matches("[contenteditable]:not([contenteditable='false'])") || isSafeAriaTextboxTarget(element)) return element;
    return null;
  }

  function distanceBetweenElements(left, right) {
    const leftRect = left.getBoundingClientRect();
    return distanceFromRect(leftRect, right);
  }

  function distanceFromRect(leftRect, right) {
    const rightRect = right.getBoundingClientRect();
    const leftX = leftRect.left + leftRect.width / 2;
    const leftY = leftRect.top + leftRect.height / 2;
    const rightX = rightRect.left + rightRect.width / 2;
    const rightY = rightRect.top + rightRect.height / 2;
    return Math.hypot(leftX - rightX, leftY - rightY);
  }

  function writableContextForId(id) {
    const element = [...document.querySelectorAll("[data-duosolver-id]")]
      .find((candidate) => candidate.dataset.duosolverId === id);
    const target = element ? (resolveWritableTarget(element) || element) : null;
    if (!target) return { before: "", after: "" };

    let parent = target.parentElement;
    while (parent && parent !== document.body) {
      try {
        const beforeRange = document.createRange();
        beforeRange.selectNodeContents(parent);
        beforeRange.setEndBefore(target);
        const afterRange = document.createRange();
        afterRange.selectNodeContents(parent);
        afterRange.setStartAfter(target);
        const before = normalize(beforeRange.cloneContents().textContent);
        const after = normalize(afterRange.cloneContents().textContent);
        const contextLength = before.length + after.length;
        if (/[\p{L}\p{N}]/u.test(`${before}${after}`) && contextLength <= 500) {
          return { before, after };
        }
      } catch (_cause) {
        // Continue procurando um ancestral que contenha a frase parcial.
      }
      parent = parent.parentElement;
    }
    return { before: "", after: "" };
  }

  function pageFingerprint(page) {
    return page.elements
      .map((item) => `${item.id}:${item.text}:${item.value || ""}:${item.pressed}:${item.selected}:${item.disabled}`)
      .sort()
      .join("|");
  }

  function makeChallengeKey(page) {
    const optionSignature = page?.exerciseType === "multiple_choice"
      ? (page.multipleChoiceOptions || []).map((item) => fold(item.text)).sort()
      : [];
    const context = page?.writableElement?.context || {};
    const value = fold(JSON.stringify({
      type: page?.exerciseType || "unknown",
      prompt: page?.challengePromptLines || [],
      before: context.before || "",
      after: context.after || "",
      options: optionSignature
    }));
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return `v2-${(hash >>> 0).toString(16)}`;
  }

  function rememberCurrentChallenge(page) {
    const nextKey = makeChallengeKey(page);
    if (nextKey !== state.currentChallengeKey) state.lastAttemptAnswer = "";
    state.currentChallengeKey = nextKey;
    state.currentChallengeLabel = page.challengePromptLines.join(" | ").slice(0, 500);
  }

  function selectIdentityLines(lines) {
    const instructionPatterns = [
      "escreva em", "translate", "traduza", "write in", "complete a traducao",
      "complete the translation", "complete a frase", "complete o espaco vazio",
      "escreva a palavra que falta", "write the missing word", "escribe la palabra que falta",
      "selecione", "select the", "choose the option", "choose the word",
      "escolha a opcao", "escolha a palavra", "what comes next", "what happens next",
      "o que vem depois", "o que acontece depois"
    ];
    const instructionIndex = lines.findIndex((line) =>
      instructionPatterns.some((pattern) => fold(line).includes(fold(pattern))));
    if (instructionIndex >= 0) {
      return lines.slice(instructionIndex, Math.min(instructionIndex + 2, lines.length));
    }
    return lines.slice(0, 6);
  }

  async function getLearningRecord(key) {
    if (!key) return { answer: "", rejectedAnswers: [], mistakeCount: 0 };
    const { duolingoCorrections = {} } = await chrome.storage.local.get({ duolingoCorrections: {} });
    const record = duolingoCorrections[key] || {};
    return {
      answer: record.answer || "",
      rejectedAnswers: Array.isArray(record.rejectedAnswers) ? record.rejectedAnswers : [],
      mistakeCount: Number(record.mistakeCount) || 0
    };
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
    const candidate = fold(answer).replace(/[^\p{L}\p{N}']+/gu, " ").trim();
    return Boolean(candidate) && (rejectedAnswers || []).some((rejected) =>
      fold(rejected).replace(/[^\p{L}\p{N}']+/gu, " ").trim() === candidate);
  }

  async function learnFromFeedback() {
    if (!state.currentChallengeKey) return false;
    const root = document.querySelector("main") || document.body;
    const lines = (root.innerText || "").split(/\n+/).map(normalize).filter(Boolean);
    const markers = ["resposta correta", "correct answer", "respuesta correcta"];
    const markerIndex = lines.findIndex((line) => markers.some((marker) => fold(line).startsWith(marker)));
    if (markerIndex < 0) return false;

    const markerLine = lines[markerIndex];
    const inlineAnswer = markerLine.includes(":") ? normalize(markerLine.slice(markerLine.indexOf(":") + 1)) : "";
    const ignored = ["like", "dislike", "reportar", "report", "continuar", "continue"];
    const followingAnswer = lines.slice(markerIndex + 1)
      .find((line) => !ignored.some((item) => fold(line) === item));
    const answer = inlineAnswer || followingAnswer || "";
    if (!answer || answer.length > 500) return false;

    const signature = `${state.currentChallengeKey}|${fold(answer)}`;
    if (state.lastProcessedFeedbackSignature === signature) return true;
    state.lastProcessedFeedbackSignature = signature;

    const { duolingoCorrections = {} } = await chrome.storage.local.get({ duolingoCorrections: {} });
    const previous = duolingoCorrections[state.currentChallengeKey] || {};
    const rejectedAnswers = Array.isArray(previous.rejectedAnswers) ? [...previous.rejectedAnswers] : [];
    if (state.lastAttemptAnswer && fold(state.lastAttemptAnswer) !== fold(answer) &&
        !isRejectedAnswer(state.lastAttemptAnswer, rejectedAnswers)) {
      rejectedAnswers.push(state.lastAttemptAnswer);
    }
    duolingoCorrections[state.currentChallengeKey] = {
      answer,
      challenge: state.currentChallengeLabel,
      rejectedAnswers: rejectedAnswers.slice(-12),
      mistakeCount: (Number(previous.mistakeCount) || 0) + 1,
      updatedAt: Date.now()
    };
    const entries = Object.entries(duolingoCorrections)
      .sort((left, right) => right[1].updatedAt - left[1].updatedAt)
      .slice(0, 300);
    await chrome.storage.local.set({ duolingoCorrections: Object.fromEntries(entries) });
    if (state.lastCorrectionSignature === signature) state.repeatedCorrectionCount += 1;
    else {
      state.lastCorrectionSignature = signature;
      state.repeatedCorrectionCount = 1;
    }
    state.consecutiveErrors += 1;
    return true;
  }

  async function learnFromSuccessfulFeedback() {
    if (!state.currentChallengeKey || !state.lastAttemptAnswer) return false;
    const root = document.querySelector("main") || document.body;
    const text = fold(root.innerText || "");
    const lines = (root.innerText || "").split(/\n+/).map((line) =>
      fold(line).replace(/[^\p{L}\p{N} ]+/gu, "").trim()).filter(Boolean);
    const wrongMarkers = [
      "resposta correta", "correct answer", "respuesta correcta",
      "resposta incorreta", "incorrect answer"
    ];
    if (wrongMarkers.some((marker) => text.includes(fold(marker)))) return false;
    const exactSuccessMarkers = new Set([
      "excelente", "correct", "correto", "correta", "muito bem", "great job",
      "awesome", "perfect", "perfeito", "bien hecho", "excelente trabajo"
    ].map(fold));
    const successMetadata = [...root.querySelectorAll("[data-test], [data-testid]")].some((element) => {
      const metadata = fold(`${element.getAttribute("data-test") || ""} ${element.getAttribute("data-testid") || ""}`);
      return ["correct", "success", "positive-feedback"].some((token) => metadata.includes(token));
    });
    if (!successMetadata && !lines.some((line) => exactSuccessMarkers.has(line))) return false;

    const answer = normalize(state.lastAttemptAnswer);
    if (!answer || answer.length > 500) return false;
    const signature = `success|${state.currentChallengeKey}|${fold(answer)}`;
    if (state.lastProcessedFeedbackSignature === signature) return true;
    state.lastProcessedFeedbackSignature = signature;

    const { duolingoCorrections = {} } = await chrome.storage.local.get({ duolingoCorrections: {} });
    const previous = duolingoCorrections[state.currentChallengeKey] || {};
    const rejectedAnswers = (Array.isArray(previous.rejectedAnswers) ? previous.rejectedAnswers : [])
      .filter((rejected) => !isRejectedAnswer(answer, [rejected]));
    duolingoCorrections[state.currentChallengeKey] = {
      answer,
      challenge: state.currentChallengeLabel,
      rejectedAnswers: rejectedAnswers.slice(-12),
      mistakeCount: Number(previous.mistakeCount) || 0,
      updatedAt: Date.now()
    };
    const entries = Object.entries(duolingoCorrections)
      .sort((left, right) => right[1].updatedAt - left[1].updatedAt)
      .slice(0, 300);
    await chrome.storage.local.set({ duolingoCorrections: Object.fromEntries(entries) });
    return true;
  }

  function captureManualAnswer() {
    const page = snapshot();
    if (!state.currentChallengeKey && page.exerciseType !== "general") rememberCurrentChallenge(page);
    const rawTextAnswer = captureWritableAnswer();
    const textAnswer = rawTextAnswer ? completeCapturedTextAnswer(page, rawTextAnswer) : "";
    const wordBankAnswer = textAnswer ? "" : captureSelectedWordBankAnswer();
    const choiceAnswer = textAnswer || wordBankAnswer
      ? ""
      : (page.multipleChoiceOptions || []).filter((option) => option.selected).map((option) => option.text).join(" ");
    const answer = textAnswer || wordBankAnswer || choiceAnswer;
    if (answer) state.lastAttemptAnswer = answer;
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
    return normalize(`${before} ${fieldValue} ${after}`)
      .replace(/\s+([,.!?;:])/g, "$1");
  }

  function captureWritableAnswer() {
    const root = document.querySelector("main") || document.body;
    const candidates = [...root.querySelectorAll([
      TEXT_INPUT_SELECTOR,
      "textarea",
      "[role='textbox']",
      "[contenteditable]:not([contenteditable='false'])"
    ].join(", "))]
      .filter((element, index, all) => all.indexOf(element) === index)
      .filter((element) => getComputedStyle(element).display !== "none" && getComputedStyle(element).visibility !== "hidden");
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
            fold(`${element.getAttribute("aria-selected") || ""} ${element.getAttribute("aria-checked") || ""} ${element.getAttribute("aria-pressed") || ""} ${element.getAttribute("data-state") || ""}`)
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
    const selected = splitIndex > 0 ? rows.slice(0, splitIndex) : rows;
    return orderVisualTokens(selected).map((item) => item.text).join(" ");
  }

  function orderVisualTokens(items) {
    return [...items].sort((left, right) => {
      const rowDifference = left.y - right.y;
      return Math.abs(rowDifference) <= 18 ? left.x - right.x : rowDifference;
    });
  }

  function stopRepeatedCorrectionLoop(learned) {
    if (!learned) return;
    if (state.repeatedCorrectionCount >= 12) {
      state.repeatedCorrectionCount = 0;
      state.consecutiveErrors = 0;
      throw new Error("A mesma correção oficial falhou doze vezes neste exercício. Há uma incompatibilidade técnica na interação; revise a resposta e pressione Continuar.");
    }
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
    captureManualAnswer();
    const learnedSuccessfulAnswer = await learnFromSuccessfulFeedback();
    const learned = await learnFromFeedback();
    stopRepeatedCorrectionLoop(learned);
    captureStoryNarrative();
    state.status = learned
      ? "Correção do Duolingo aprendida"
      : (learnedSuccessfulAnswer ? "Resposta correta aprendida; avançando" : "Avançando pela narrativa");
    publish();
    const previousScreen = screenSignature();
    clickElement(button);
    state.lastProcessedFeedbackSignature = "";
    await waitForScreenChange(previousScreen, runId);
  }

  function clickElement(element) {
    element.scrollIntoView({ block: "center", inline: "center" });
    element.focus({ preventScroll: true });
    element.click();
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
      "[data-test*='check']", "[data-testid*='check']"
    ].join(", "))]
      .filter((candidate, index, all) => all.indexOf(candidate) === index)
      .filter(isVisible);
    return candidates.find((button) => {
      if (button.disabled || button.getAttribute("aria-disabled") === "true") return false;
      const label = fold(`${button.innerText || button.textContent} ${button.getAttribute("aria-label") || ""}`);
      const metadata = fold(`${button.getAttribute("data-test") || ""} ${button.getAttribute("data-testid") || ""}`);
      const labelMatch = words.some((word) => label === fold(word) || label.startsWith(`${fold(word)} `));
      const metadataMatch = kind === "check"
        ? ["check", "submit", "verify"].some((token) => metadata.includes(token))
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
      "listen and tap", "listen and select", "tap what you hear", "select the correct sound",
      "what do you hear", "type what you hear"
    ];
    const speechPhrases = [
      "fale esta frase", "pronuncie esta frase", "leia em voz alta", "vamos falar",
      "speak this sentence", "say this sentence", "read aloud", "lets speak", "let's speak"
    ];
    if (audioPhrases.some((phrase) => instruction.includes(fold(phrase)))) return "audio";
    if (speechPhrases.some((phrase) => instruction.includes(fold(phrase)))) return "speech";
    return "";
  }

  async function handleAudioOrSpeech(detectedMode = "", runId = null, waitForCapability = false) {
    const roots = [
      "cant listen", "can't listen", "cannot listen", "nao consigo ouvir", "sem audio",
      "nao posso ouvir", "nao quero ouvir",
      "cant speak", "can't speak", "cannot speak", "nao consigo falar", "sem microfone",
      "nao posso falar", "nao quero falar"
    ];
    const findCapabilityButton = (requireEnabled = true) => visibleButtons().find((candidate) => {
      if (requireEnabled && (candidate.disabled || candidate.getAttribute("aria-disabled") === "true")) return false;
      const label = fold(`${candidate.innerText} ${candidate.getAttribute("aria-label") || ""}`);
      return roots.some((text) => label.includes(fold(text)));
    });
    let button = findCapabilityButton(true);
    if (!button && waitForCapability && findCapabilityButton(false)) {
      state.status = detectedMode === "speech"
        ? "Aguardando liberação do botão de voz"
        : "Aguardando liberação do botão de áudio";
      publish();
      button = await waitFor(() => findCapabilityButton(true), 1800, runId, 40);
    }
    if (button) {
      clickElement(button);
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
    clickElement(skipButton);
    return { kind: "skip" };
  }

  async function applyNonTextualHandling(handled, previousScreen, runId) {
    if (!handled) return false;
    state.pendingSkip = true;
    if (handled.kind === "skip") {
      state.status = "Pulando exercício de áudio/voz";
      publish();
      await waitForScreenChange(previousScreen, runId);
      state.phase = "answer";
      return true;
    }
    if (handled.kind === "disable") {
      state.status = "Desativando áudio/voz";
      publish();
      await delay(TIMING.afterDialog);
      await confirmDialogIfNeeded();
      const outcome = await waitFor(() => {
        if (findProgressButton("continue")) return "continue";
        if (screenSignature() !== previousScreen) return "changed";
        return null;
      }, 1800, runId, TIMING.progressPoll);
      state.phase = outcome === "continue" ? "advance" : "answer";
      state.status = outcome === "continue" ? "Aguardando continuar" : "Áudio/voz desativado; relendo a tela";
      publish();
      if (!outcome) await delay(TIMING.afterToggle);
      return true;
    }
    return false;
  }

  function isEnglishToPortugueseChallenge(page) {
    const text = fold(`${page.challengePromptLines?.join(" ") || ""} ${page.pageText || ""}`);
    return [
      "escreva em portugues", "traduza para portugues", "traduzir para portugues",
      "write in portuguese", "translate to portuguese"
    ].some((phrase) => text.includes(fold(phrase)));
  }

  async function switchToWordBankIfAvailable() {
    const labels = [
      "usar banco de palavras", "use word bank", "mudar para o banco de palavras",
      "alternar para banco de palavras", "switch to word bank", "use word tiles",
      "usar palavras", "usar blocos de palavras"
    ];
    const toggle = visibleButtons().find((button) => {
      if (button.disabled || button.getAttribute("aria-disabled") === "true") return false;
      const label = fold(`${button.innerText || button.textContent} ${button.getAttribute("aria-label") || ""} ${button.getAttribute("title") || ""}`);
      return labels.some((candidate) => label.includes(fold(candidate)));
    });
    if (!toggle) return false;
    clickElement(toggle);
    await delay(TIMING.afterToggle);
    return true;
  }

  async function confirmDialogIfNeeded() {
    const words = ["turn off", "desativar", "disable", "confirmar", "ok"];
    const dialog = document.querySelector("[role='dialog']");
    if (!dialog) return;
    const button = [...dialog.querySelectorAll("button, [role='button']")].find((candidate) => {
      if (!isVisible(candidate)) return false;
      const label = fold(`${candidate.innerText} ${candidate.getAttribute("aria-label") || ""}`);
      return words.some((word) => label.includes(fold(word)));
    });
    if (button) clickElement(button);
  }

  function visibleButtons() {
    return [...document.querySelectorAll("button, [role='button']")].filter(isVisible);
  }

  function accessibleElementText(element) {
    if (!element) return "";
    const direct = normalize(element.innerText || element.textContent);
    if (direct) return direct;
    const aria = normalize(element.getAttribute?.("aria-label"));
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
    if (element.matches?.(TEXT_INPUT_SELECTOR)) return normalize(element.value);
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
    if (isWritableElement(element)) return true;
    const label = accessibleElementText(element);
    if (!label || isForbiddenControl(element)) return false;
    const progress = ["check", "verificar", "corrigir", "continue", "continuar", "next", "proximo"];
    return !progress.some((word) => fold(label) === fold(word));
  }

  function isChoiceElement(element) {
    const role = fold(element.getAttribute("role"));
    const type = fold(element.getAttribute("type"));
    const dataTest = fold(`${element.getAttribute("data-test") || ""} ${element.getAttribute("data-testid") || ""}`);
    const label = normalize(element.innerText || element.textContent);
    return role === "radio" || role === "checkbox" || role === "option" ||
      type === "radio" || type === "checkbox" || dataTest.includes("challenge-choice") ||
      dataTest.includes("stories-choice") || dataTest.includes("story-choice") ||
      /^\d+\s+\S/.test(label) || Boolean(nearbyChoiceLabel(element));
  }

  function isAudioElementDescriptor(item) {
    if (item.kind === "choice") return false;
    const metadata = fold(`${item.dataTest || ""} ${item.ariaLabel || ""}`);
    return ["audio", "sound", "speaker", "listen", "play audio", "play sound"]
      .some((token) => metadata.includes(token)) || metadata === "play";
  }

  function isForbiddenControl(element) {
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

  async function recoverExitDialog() {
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
    if (!safeButton) throw new Error("Encontrei o aviso de saída, mas não o botão seguro para voltar à lição.");
    clickElement(safeButton);
    return true;
  }

  function finishSessionIfNeeded() {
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
    if (finalContinue) clickElement(finalContinue);
    stop("Sessão concluída");
    return true;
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
  }

  function stop(status) {
    state.running = false;
    state.paused = false;
    state.status = state.monitoringEnabled ? "Monitorando atividade manual" : status;
    state.error = "";
    state.phase = "idle";
    state.runId += 1;
    publish();
  }

  function fail(message) {
    if (!extensionContextAvailable()) {
      invalidateOldContext();
      return;
    }
    state.running = false;
    state.paused = true;
    state.status = "Intervenção necessária";
    state.error = message;
    state.runId += 1;
    publish();
  }

  function publicState() {
    return {
      running: state.running,
      paused: state.paused,
      monitoringEnabled: state.monitoringEnabled,
      target: state.target,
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
      const pending = chrome.storage.local.set({ runnerState: publicState() });
      pending?.catch?.(() => invalidateOldContext());
    } catch (_cause) {
      invalidateOldContext();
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

  async function runPassiveMonitoring() {
    if (!extensionContextAvailable()) {
      invalidateOldContext();
      return;
    }
    if (!state.monitoringEnabled || state.running || monitorBusy) return;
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
        if (learnedSuccessfulAnswer || learnedCorrection) {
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
    }
  }

  document.addEventListener("click", (event) => {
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

  const monitorObserver = new MutationObserver(() => schedulePassiveMonitoring(140));
  monitorObserver.observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  try {
    chrome.storage.local.get({ monitoringEnabled: false }).then(({ monitoringEnabled }) => {
      if (!extensionContextAvailable()) {
        invalidateOldContext();
        return;
      }
      state.monitoringEnabled = Boolean(monitoringEnabled);
      if (state.monitoringEnabled && !state.running && !state.paused) {
        state.status = "Monitorando atividade manual";
        publish();
        schedulePassiveMonitoring(0);
      }
    }).catch(() => invalidateOldContext());
  } catch (_cause) {
    invalidateOldContext();
  }
})();
