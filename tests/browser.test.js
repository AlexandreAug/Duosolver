const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.join(__dirname, '..');
const extensionVersion = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')).version;
const files = ['shared.js', 'content-dom.js', 'content-classifier.js', 'content-feedback.js', 'content-writing.js', 'background-validators.js', 'background-ollama.js', 'background-learning.js', 'background.js', 'content.js'];
const fixture = (cloze = false) => `<main><h2 data-test="challenge-header">${cloze ? 'Complete a tradução:' : 'Escreva isto em inglês:'}</h2><p data-test="challenge-prompt">O cachorro é pequeno.</p><div>${cloze ? '<span>The dog </span>' : ''}<textarea data-test="challenge-text-input" placeholder="Digite em inglês"></textarea>${cloze ? '<span> small.</span>' : ''}</div><button data-test="player-next" disabled>Verificar</button><div id="feedback"></div></main>`;
(async () => {
  const browser = await chromium.launch({ channel: process.env.DUOSOLVER_BROWSER || 'chrome', headless: true });
  let count = 0;
  async function setup(options = {}) {
    const page = await browser.newPage();
    const matching = '<main><h2 data-test="challenge-header">Combine os pares:</h2><section>' +
      ['parede', 'câmera', 'luva', 'casei', 'ai não', 'glove', 'camera', 'wall', 'oh no', 'married']
        .map((word, index) => '<button data-test="challenge-match-card"><span>' + [1, 2, 3, 4, 5, 6, 7, 8, 9, 0][index] + '</span><span>' + word + '</span></button>').join('') +
      '</section><button data-test="player-next" disabled>Continuar</button><div id="feedback"></div></main>';
    const audioMatching = '<main><h2 data-test="challenge-header">Combine os pares:</h2><section>' +
      [1, 2, 3, 4].map(number => '<button data-test="challenge-match-card"><span>' + number + '</span><svg data-test="audio-waveform" aria-hidden="true"></svg></button>').join('') +
      ['parceiro', 'servir', 'tesoura', 'roubar'].map((word, index) => '<button data-test="challenge-match-card"><span>' + (index + 5) + '</span><span>' + word + '</span></button>').join('') +
      '</section><button data-test="player-next" disabled>Verificar</button><button data-test="audio-skip">NÃO POSSO OUVIR AGORA</button><div id="feedback"></div></main>';
    const speech = '<main><h2 data-test="challenge-header">Fale esta frase:</h2><p>Look, it\'s raining!</p><button data-test="player-speech">CLIQUE PARA FALAR</button><button data-test="speech-skip" aria-disabled="true">NÃO POSSO FALAR AGORA</button><button data-test="player-next" disabled>Verificar</button><div id="feedback"></div></main>';
    const choice = '<main><h2 data-test="challenge-header">Selecione o significado correto:</h2><p data-test="challenge-prompt">pequeno</p><button role="radio" data-test="challenge-choice">small</button><button role="radio" data-test="challenge-choice">large</button><button data-test="player-next" disabled>Verificar</button><div id="feedback"></div></main>';
    const bank = '<main><h2 data-test="challenge-header">Escreva em inglês:</h2><p data-test="challenge-prompt">Isto é pequeno.</p><div>' + ['This', 'is', 'small', 'large'].map(word => '<button data-test="challenge-tap-token">' + word + '</button>').join('') + '</div><button data-test="player-next" disabled>Verificar</button><div id="feedback"></div></main>';
    const clozeChoice = '<main><h2 data-test="challenge-header">Complete o espaço vazio:</h2><p data-test="challenge-prompt">I\'m ____ a card for my girlfriend.</p><div>' + ['drinking', 'washing', 'surfing', 'writing'].map(word => '<button data-test="challenge-tap-token">' + word + '</button>').join('') + '</div><button data-test="player-next" disabled>Verificar</button><div id="feedback"></div></main>';
    const correction = '<main><div data-test="correction-label">CORRIJA O ERRO DE ANTES</div><h2 data-test="challenge-header">Complete a frase:</h2><p data-test="challenge-prompt">O Duo não é a vítima aqui!</p><div style="display:inline-block"><textarea data-test="challenge-text-input"></textarea></div><span style="display:inline-block">the victim here!</span><button data-test="player-next" disabled>Verificar</button><div id="feedback"></div></main>';
    await page.setContent(options.kind === 'matching' ? matching : options.audioMatching ? audioMatching : options.speech ? speech : options.kind === 'choice' ? choice : options.kind === 'bank' ? bank : options.audio
      ? '<main><h2 data-test="challenge-header">Forme a frase que você ouvir:</h2><p data-test="challenge-prompt">Áudio indisponível nesta simulação.</p><button data-test="player-skip">Pular</button><button data-test="player-next" disabled>Verificar</button><div id="feedback"></div></main>'
      : options.inline
      ? '<main><h2 data-test="challenge-header">Traduza esta frase:</h2><p data-test="challenge-prompt">Eu realmente amo gatos todos os dias.</p><div><span>I love </span><textarea data-test="challenge-text-input"></textarea><span>.</span></div><button data-test="player-next" disabled>Verificar</button><div id="feedback"></div></main>'
      : options.kind === 'clozeChoice' ? clozeChoice
      : options.kind === 'correction' ? correction
      : fixture(options.cloze));
    await page.evaluate((opts) => {
      if (opts.zeroWidth) {
        document.querySelector('h2').textContent = 'Complete a frase:';
        document.querySelector('p').textContent = 'Eu não estou ocupado.';
        document.querySelector('textarea').parentElement.innerHTML = '<div style="width:300px;line-height:21.6px"><span>I am </span><span contenteditable="true"></span><span>.</span></div>';
        const buffer = document.createElement('textarea'); buffer.style.display = 'none';
        document.querySelector('main').append(buffer);
      }
      if (opts.numbered) {
        document.querySelector('main').innerHTML = '<h2 data-test="challenge-header">Complete o espaço vazio:</h2><p data-test="challenge-prompt">If you get scared, open the window and breathe some fresh ____.</p><section>' + ['ghosts', 'monsters', 'air'].map((word, index) => '<button data-answer="true"><span>' + (index + 1) + '</span><span>' + word + '</span></button>').join('') + '</section><button data-test="player-next" disabled>Verificar</button><div id="feedback"></div>';
      }
      if (opts.screenshot) {
        document.querySelector('h2').textContent = 'Complete a frase:';
        document.querySelector('p').innerHTML = 'É essencial <span tabindex="0" data-test="hint-token">entender</span> opiniões diferentes.';
        document.querySelector('textarea').parentElement.innerHTML = '<textarea data-test="challenge-text-input"></textarea><span> understand different opinions.</span>';
        const tooltip = document.createElement('div'); tooltip.setAttribute('role', 'tooltip');
        tooltip.innerHTML = ['understand', 'understanding', 'understood'].map(word => '<div role="option" tabindex="0" style="width:150px">' + word + '</div>').join('');
        document.querySelector('main').append(tooltip);
      }
      if (opts.editable) {
        const host = document.createElement('div'); host.contentEditable = 'true'; host.setAttribute('role', 'textbox');
        host.dataset.test = 'challenge-text-input'; host.style.cssText = 'width:160px;min-height:30px;display:inline-block';
        host.innerHTML = '<span tabindex="0"><br></span>';
        document.querySelector('textarea').replaceWith(host);
      }
      if (opts.narrow) document.querySelector('textarea').style.cssText = 'width:1px;height:30px;padding:0;border:0;';
      if (opts.noField) document.querySelector('textarea').remove();
      if (opts.audioCompletion) {
        document.querySelector('h2').textContent = 'Forme a frase que você ouvir:';
        document.querySelector('p').innerHTML = '<button data-test="audio-button" aria-label="Play audio"><svg width="20" height="20"></svg></button>Oscar walks confidently';
        document.querySelector('textarea').parentElement.innerHTML = ['the', 'door', 'to'].map(word => '<button data-test="challenge-tap-token">' + word + '</button>').join('');
        if (opts.capability) {
          const button = document.createElement('button'); button.dataset.test = 'audio-skip';
          button.textContent = 'NÃO POSSO OUVIR AGORA'; document.querySelector('main').append(button);
        }
      }
      if (opts.noisyHidden) {
        const mirror = document.createElement('span'); mirror.style.display = 'none';
        document.querySelector('main').prepend(mirror);
        let revision = 0;
        setInterval(() => { mirror.textContent = 'buffer auxiliar ' + (++revision); }, 30);
      }
      if (opts.kingContext) {
        document.querySelector('h2').textContent = 'Complete a frase:';
        document.querySelector('p').textContent = 'O rei amava muito a esposa dele.';
        const box = document.querySelector('textarea').parentElement;
        box.style.cssText = 'display:flex;align-items:baseline;width:740px;height:200px';
        box.innerHTML = '<span contenteditable="true" style="order:2"></span>' +
          '<span style="position:absolute;visibility:hidden">l</span>' +
          '<span style="order:3"> his wife very much.</span>' +
          '<span style="display:none">The king loved</span>' +
          '<span style="display:none">The king loved</span>' +
          '<span style="position:absolute;opacity:0">The king loved</span>' +
          '<span style="position:absolute;clip:rect(0px,0px,0px,0px)">The king loved</span>' +
          '<span style="position:absolute;width:1px;height:1px;overflow:hidden">lThe king loved</span>' +
          '<textarea style="display:none">The king loved</textarea>';
      }
      if (opts.windowsCloze) {
        document.querySelector('h2').textContent = 'Complete a frase:';
        document.querySelector('p').textContent = 'Eu fechei as janelas antes de eu sair.';
        const field = document.querySelector('textarea, [contenteditable=true]');
        field.style.cssText = 'display:inline-block;width:250px;height:30px';
        field.parentElement.style.cssText = 'height:200px;width:740px';
        const suffix = document.createElement('span');
        suffix.textContent = ' I left.';
        field.after(suffix);
      }
      if (opts.applesCloze) {
        document.querySelector('h2').textContent = 'Complete a frase:';
        document.querySelector('p').textContent = 'Nós precisamos de seis maçãs.';
        const field = document.querySelector('textarea, [contenteditable=true]');
        field.style.cssText = 'display:inline-block;width:100px;height:30px';
        field.parentElement.style.cssText = 'height:200px;width:740px';
        const prefix = document.createElement('span'); prefix.textContent = 'We need ';
        const suffix = document.createElement('span'); suffix.textContent = '.';
        field.before(prefix); field.after(suffix);
      }
      if (opts.fullTranslationLayout) {
        const main = document.querySelector('main');
        const layout = document.createElement('section');
        main.insertBefore(layout, main.firstChild);
        for (const node of [...main.children]) if (node !== layout) layout.append(node);
        layout.querySelector('h2').textContent = 'Escreva em inglês:';
        layout.querySelector('p').textContent = 'Amor, está na hora de ir para casa.';
        layout.querySelector('textarea, [contenteditable=true]').style.cssText = 'display:block;width:740px;height:200px';
      }
      const listeners = [], storageListeners = [];
      window.test = { calls: 0, clicks: 0, audioSkipped: 0, speechSkipped: 0, matchingOrder: [], cancelled: 0, saved: { monitoringEnabled: true }, delayMs: opts.delayMs || 0, outcome: opts.outcome || 'correct', correction: opts.correction || '', recreate: opts.recreate, hintClicks: 0, response: opts.kind === 'correction' ? 'Duo is not the victim here!' : opts.inline ? 'I love cat.' : opts.screenshot ? 'It is essential to understand different opinions.' : opts.zeroWidth ? 'I am not busy.' : opts.cloze ? 'is' : 'The dog is small.' };
      window.importScripts = () => {};
      test.selectedBank = [];
      window.chrome = {
        runtime: { id: 'test', getManifest: () => ({ version: opts.extensionVersion }), onMessage: { addListener: fn => listeners.push(fn) },
          sendMessage: message => new Promise((resolve, reject) => {
            if (message.type === "DUOSOLVER_STATE_UPDATE") test.state = message.state;
            let pending = false, replied = false;
            const reply = value => { replied = true; resolve(value); };
            try { for (const listener of listeners) { if (listener(message, { tab: { id: 7 } }, reply) === true) pending = true; } }
            catch (cause) { reject(cause); }
            if (!pending && !replied) resolve({});
          })
        },
        storage: { onChanged: { addListener: fn => storageListeners.push(fn) }, local: {
          get: async defaults => structuredClone({ ...defaults, ...test.saved }),
          set: async values => { if (test.holdLearning && values.duolingoCorrections) await new Promise(resolve => { test.releaseLearning = resolve; }); const changes = {}; for (const [key, value] of Object.entries(values)) { changes[key] = { oldValue: test.saved[key], newValue: value }; } Object.assign(test.saved, structuredClone(values)); for (const listener of storageListeners) listener(changes, 'local'); },
          remove: async () => {}
        } }
      };
      window.fetch = async (_url, init) => {
        test.calls += 1;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, test.delayMs);
          const abort = () => { clearTimeout(timer); test.cancelled += 1; reject(new DOMException('cancelled', 'AbortError')); };
          if (init.signal.aborted) abort(); else init.signal.addEventListener('abort', abort, { once: true });
        });
        const request = JSON.parse(init.body);
        const answer = request.format.properties.approved ? { approved: !opts.reviewDenied, confidence: opts.lowReview ? .6 : .99, note: '' } : request.format.properties.actions ? { actions: [
          ['ds-2', 'ds-7'], ['ds-1', 'ds-8'], ['ds-3', 'ds-6'], ['ds-4', 'ds-a'], ['ds-5', 'ds-9']
        ].flat().map(id => ({ type: 'click', id, value: '' })), confidence: .99, note: '' } : request.format.properties.answerTokens ? { answerTokens: ['This', 'is', 'small'], confidence: .99, note: '' } : request.format.properties.selectedText ? { selectedText: opts.kind === 'clozeChoice' ? 'writing' : opts.numbered ? 'air' : 'small', completedSentence: opts.kind === 'clozeChoice' ? "I'm writing a card for my girlfriend." : opts.numbered ? 'breathe some fresh air' : 'small', confidence: .99, note: '' } : request.format.properties.fullTranslation ? { fullTranslation: opts.kind === 'correction' ? test.response : opts.inline ? 'I love cat.' : opts.zeroWidth ? 'I am not busy.' : opts.screenshot ? 'It is essential to understand different opinions.' : 'The dog is small.', confidence: .99, note: '' }
          : { answerText: test.response, confidence: .99, note: '' };
        if (opts.windowsCloze && request.format.properties.fullTranslation) {
          answer.fullTranslation = 'I closed the windows before leaving.';
        }
        if (opts.applesCloze && request.format.properties.fullTranslation) {
          answer.fullTranslation = 'six apples';
        }
        if (opts.kingContext && request.format.properties.fullTranslation) {
          answer.fullTranslation = 'The king loved his wife very much.';
        }
        if (opts.audioCompletion && request.format.properties.answerTokens) {
          answer.answerTokens = ['to', 'the', 'door'];
          answer.completedSentence = 'to the door';
        }
        if ((opts.windowsCloze || opts.applesCloze) && request.format.properties.completedSentence && request.format.properties.answerText) {
          answer.answerText = opts.applesCloze ? 'six apples' : 'I closed the windows before';
          answer.completedSentence = opts.applesCloze ? 'We need six apples.' : 'I closed the windows before I left.';
        }
        return { ok: true, status: 200, json: async () => ({ message: { content: JSON.stringify(answer) } }) };
      };
      const main = document.querySelector('main');
      main.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target.tagName === 'TEXTAREA') document.querySelector('button').click(); });
      main.addEventListener('input', event => {
        if (test.recreate) {
          test.recreate = false;
          const next = event.target.cloneNode();
          event.target.replaceWith(next);
          return;
        }
        document.querySelector('button').disabled = !(event.target.value ?? event.target.textContent);
      });
      main.addEventListener('click', event => {
        if (event.target.closest('[data-test=hint-token], [role=tooltip]')) test.hintClicks++;
        test.submitted = document.querySelector('[contenteditable=true]')?.textContent ?? document.querySelector('textarea')?.value;
        if (event.target.tagName !== 'BUTTON') return;
        test.clicks += 1;
        if (event.target.getAttribute('data-test') === 'player-skip') {
          main.innerHTML = '<h2 data-test="lesson-complete">Lição concluída</h2>';
          return;
        }
        if (event.target.textContent.includes('NÃO POSSO OUVIR AGORA') || event.target.textContent.includes('NÃO POSSO FALAR AGORA')) {
          if (event.target.textContent.includes('NÃO POSSO FALAR AGORA')) test.speechSkipped += 1;
          else test.audioSkipped += 1;
          main.innerHTML = '<h2 data-test="lesson-complete">Lição concluída</h2>';
          return;
        }
        if (event.target.hasAttribute('data-answer') || /challenge-choice|challenge-tap-token/.test(event.target.getAttribute('data-test') || '')) {
          test.selectedBank.push(event.target.textContent);
          event.target.setAttribute('aria-pressed', 'true');
          const selectedCount = document.querySelectorAll('[aria-pressed="true"]').length;
          document.querySelector('[data-test="player-next"]').disabled = opts.kind === 'bank' ? selectedCount < 3 : false;
          return;
        }
        if (event.target.getAttribute('data-test') === 'challenge-match-card') {
          test.matchingOrder.push(event.target.textContent.replace(/\s+/g, ' ').trim());
          event.target.setAttribute('aria-pressed', 'true');
          if (test.matchingOrder.length === 10) main.innerHTML = '<h2 data-test="lesson-complete">Lição concluída</h2>';
          return;
        }
        if (event.target.textContent === 'Continuar') {
          main.innerHTML = '<h2 data-test="lesson-complete">Lição concluída</h2>';
          return;
        }
        const feedback = document.querySelector('#feedback');
        feedback.dataset.test = 'answer-' + test.outcome;
        feedback.textContent = test.outcome === 'correct' ? 'Correto!' : test.correction ? 'Resposta correta: ' + test.correction : 'Tente novamente';
        event.target.textContent = 'Continuar';
        event.target.setAttribute('aria-disabled', 'true');
      });
    }, { ...options, extensionVersion });
    for (const file of files) {
      let source = fs.readFileSync(path.join(root, file), 'utf8');
      if (file === 'content.js') source = source.replace(/\}\)\(\);\s*$/, 'globalThis.testSnapshot = snapshot; globalThis.testProgress = findProgressButton; })();');
      await page.addScriptTag({ content: source });
    }
    await page.waitForFunction(() => test.saved.monitoringEnabled);
    return page;
  }
  async function start(page) { await page.evaluate(() => chrome.runtime.sendMessage({ type: 'DUOSOLVER_START' })); }
  async function state(page) { return page.evaluate(async () => (await chrome.runtime.sendMessage({ type: 'DUOSOLVER_GET_STATE' })).state); }
  async function done(page, label) { await page.close(); console.log('browser: ' + label + ' ok'); count++; }
  try {
    for (const blocked of [{ reviewDenied: true }, { lowReview: true }]) {
      const cautiousPage = await setup(blocked);
      await start(cautiousPage);
      await cautiousPage.waitForFunction(() => test.state?.paused === true, null, { timeout: 10000 });
      assert.match((await state(cautiousPage)).error, /^ERRO 321/);
      assert.equal(await cautiousPage.locator('textarea').inputValue(), '');
      assert.equal(await cautiousPage.evaluate(() => test.clicks), 0);
      assert.equal(await cautiousPage.evaluate(() => test.calls), 2, 'não repete uma revisão recusada até conseguir aprovação');
      await done(cautiousPage, 'uncertain review pauses before writing or clicking');
    }
    const rejectedPage = await setup({ outcome: 'incorrect', correction: 'The dog is small.' });
    await start(rejectedPage);
    await rejectedPage.waitForFunction(() => test.state?.paused === true, null, { timeout: 10000 });
    assert.match((await state(rejectedPage)).error, /^ERRO 417/);
    assert.equal(await rejectedPage.locator('button').textContent(), 'Continuar');
    assert.equal(await rejectedPage.evaluate(() => test.clicks), 1, 'uma rejeição não avança para outro exercício automaticamente');
    await rejectedPage.evaluate(() => chrome.runtime.sendMessage({ type: 'DUOSOLVER_RESUME' }));
    await rejectedPage.waitForFunction(() => document.querySelector('[data-test="lesson-complete"]'));
    await done(rejectedPage, 'incorrect feedback pauses until explicit resume');
    for (const capability of [false, true]) {
      const textualAudioPage = await setup({ audioCompletion: true, capability });
      const captured = await textualAudioPage.evaluate(() => testSnapshot());
      assert.equal(captured.exerciseType, 'word_bank');
      assert.equal(captured.audioWordBankPrompt, true);
      assert.equal(captured.wordBankTokens.length, 3);
      await start(textualAudioPage);
      await textualAudioPage.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
      assert.deepEqual(await textualAudioPage.evaluate(() => test.selectedBank), ['to', 'the', 'door']);
      assert.equal(await textualAudioPage.evaluate(() => test.audioSkipped), 0);
      assert.equal(await textualAudioPage.evaluate(() => test.calls), 2);
      await done(textualAudioPage, 'audio heading with visible fragment and three tokens is solved textually ' + (capability ? 'with skip control' : 'without skip control'));
    }
    const readingPage = await setup({ noisyHidden: true });
    await start(readingPage);
    await readingPage.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
    assert.equal(await readingPage.evaluate(() => test.submitted), 'The dog is small.');
    await done(readingPage, 'reading proceeds despite continuously changing hidden buffers');
    for (const clipping of ['inset(0px)', 'inset(0px round 12px)', 'rect(0px, 740px, 200px, 0px)']) {
      const clippedPage = await setup({ cloze: true });
      await clippedPage.evaluate((value) => {
        const row = document.querySelector('textarea').parentElement;
        row.style.cssText = 'position:relative;width:740px;height:200px';
        if (value.startsWith('rect')) row.style.clip = value;
        else row.style.clipPath = value;
      }, clipping);
      assert.deepEqual(await clippedPage.evaluate(() => testSnapshot().writableElement.context), { before: 'The dog', after: 'small.', inline: true });
      await start(clippedPage);
      await clippedPage.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
      assert.equal(await clippedPage.evaluate(() => test.submitted), 'is');
      await done(clippedPage, 'visible fixed text survives CSS clipping ' + clipping);
    }
    const kingPage = await setup({ kingContext: true });
    const kingSnapshot = await kingPage.evaluate(() => testSnapshot());
    assert.deepEqual(kingSnapshot.writableElement.context, { before: '', after: 'his wife very much.', inline: true });
    assert.equal(kingSnapshot.elements.filter(element => element.writable).length, 1);
    await start(kingPage);
    await kingPage.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
    assert.equal(await kingPage.evaluate(() => test.submitted), 'The king loved');
    assert.equal(await kingPage.evaluate(() => test.calls), 2);
    await done(kingPage, 'diagnostic king layout excludes hidden mirrors and measurement text');
    const reordered = await setup({ applesCloze: true });
    await reordered.evaluate(() => {
      const field = document.querySelector('textarea');
      const prefix = field.previousElementSibling;
      field.parentElement.style.display = 'flex';
      field.style.order = '2';
      prefix.style.order = '1';
      field.nextElementSibling.style.order = '3';
      field.parentElement.append(prefix);
    });
    assert.deepEqual(await reordered.evaluate(() => testSnapshot().writableElement.context), { before: 'We need', after: '.', inline: true });
    await done(reordered, 'fixed text follows visual order instead of DOM order');
    for (const editable of [false, true]) {
      const applesPage = await setup({ applesCloze: true, editable });
      const captured = await applesPage.evaluate(() => testSnapshot());
      assert.equal(captured.textEntryMode, 'cloze');
      assert.equal(captured.writableElement.context.before, 'We need');
      assert.equal(captured.writableElement.context.after, '.');
      assert.equal(captured.targetLanguage, 'English');
      await start(applesPage);
      await applesPage.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
      assert.equal(await applesPage.evaluate(() => test.submitted), 'six apples');
      assert.equal(await applesPage.evaluate(() => test.calls), 3);
      await done(applesPage, 'apples cloze uses verified missing span ' + (editable ? 'contenteditable' : 'textarea'));
    }
    for (const editable of [false, true]) {
      const clozePage = await setup({ windowsCloze: true, editable });
      const captured = await clozePage.evaluate(() => testSnapshot());
      assert.equal(captured.textEntryMode, 'cloze');
      assert.equal(captured.writableElement.context.after, 'I left.');
      assert.equal(captured.targetLanguage, 'English');
      await start(clozePage);
      await clozePage.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
      assert.equal(await clozePage.evaluate(() => test.submitted), 'I closed the windows before');
      assert.equal(await clozePage.evaluate(() => test.calls), 3);
      await done(clozePage, 'windows cloze repairs paraphrased suffix ' + (editable ? 'contenteditable' : 'textarea'));
    }
    for (const editable of [false, true]) {
      const translationPage = await setup({ fullTranslationLayout: true, editable });
      const snapshot = await translationPage.evaluate(() => testSnapshot());
      assert.equal(snapshot.textEntryMode, 'translation', 'enunciado no mesmo contêiner não é prefixo de lacuna');
      assert.deepEqual(snapshot.writableElement.context, { before: '', after: '', inline: false });
      await translationPage.evaluate(() => { test.response = "Honey, it's time to go home."; });
      await start(translationPage);
      await translationPage.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
      assert.equal(await translationPage.evaluate(() => test.submitted), "Honey, it's time to go home.");
      assert.equal(await translationPage.evaluate(() => test.calls), 2);
      await done(translationPage, 'full translation with nested prompt ' + (editable ? 'contenteditable' : 'textarea'));
    }
    let page = await setup();
    await page.locator('textarea').fill('The dog is small.');
    await page.locator('button').click();
    await page.waitForFunction(() => Object.values(test.saved.duolingoCorrections || {}).some(record => record.answer === 'The dog is small.'));
    assert.equal(await page.evaluate(() => test.calls), 0);
    assert.equal(await page.locator('button').textContent(), 'Continuar');
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BUTTON');
    await done(page, 'manual correct never clicks/types/queries model');

    page = await setup();
    assert.deepEqual(await page.evaluate(() => {
      const button = document.querySelector('button');
      button.removeAttribute('data-test');
      button.disabled = false;
      button.textContent = '↵';
      button.setAttribute('aria-label', 'VERIFICAR');
      const accessible = testProgress('check') === button;
      button.removeAttribute('aria-label');
      button.textContent = 'VERI\u200bFICAR';
      const invisibleCharacter = testProgress('check') === button;
      button.disabled = true;
      const disabled = testProgress('check') === undefined;
      return { accessible, invisibleCharacter, disabled };
    }), { accessible: true, invisibleCharacter: true, disabled: true });
    await done(page, 'Check recognizes independent accessible labels and invisible characters');

    page = await setup({ outcome: 'incorrect' });
    await page.locator('textarea').fill('The dog are small.');
    await page.locator('button').click();
    await page.waitForFunction(() => Object.values(test.saved.duolingoCorrections || {}).some(record => record.rejectedAnswers.includes('The dog are small.')));
    assert.equal(await page.evaluate(() => Object.values(test.saved.duolingoCorrections)[0].answer), '');
    assert.equal(await page.evaluate(() => test.calls), 0);
    await done(page, 'manual error without correction is retained as rejected');

    page = await setup({ outcome: 'incorrect', correction: 'The dog is small.' });
    await page.locator('textarea').fill('The dog are small.');
    await page.locator('button').click();
    await page.waitForFunction(() => Object.values(test.saved.duolingoCorrections || {}).some(record => record.answer === 'The dog is small.'));
    await done(page, 'manual official correction is learned');

    for (const options of [{}, { cloze: true }, { recreate: true }]) {
      page = await setup(options);
      await start(page);
      await page.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
      const current = await state(page);
      if (current.correct !== 1) console.log(await page.evaluate(() => ({ saved: test.saved, html: document.querySelector('main').innerHTML, calls: test.calls })), current);
      assert.equal(current.correct, 1);
      assert.equal(await page.evaluate(() => test.calls), 2);
      await page.waitForFunction(() => document.querySelector('[data-test="lesson-complete"]'));
      await done(page, options.cloze ? 'automatic English cloze' : options.recreate ? 'writing survives field recreation' : 'automatic English writing');
    }

    page = await setup({ delayMs: 2000 });
    await start(page);
    await page.waitForFunction(() => test.calls === 1);
    await page.evaluate(() => chrome.runtime.sendMessage({ type: 'DUOSOLVER_STOP' }));
    await page.waitForFunction(() => test.cancelled === 1);
    assert.equal(await page.locator('textarea').inputValue(), '');
    assert.equal(await page.evaluate(() => test.clicks), 0);
    await done(page, 'stop aborts pending inference');

    page = await setup({ delayMs: 2000 });
    await start(page);
    await page.waitForFunction(() => test.calls === 1);
    await page.locator('textarea').fill('My manual answer');
    await page.waitForFunction(() => test.cancelled === 1);
    assert.equal((await state(page)).paused, true);
    assert.equal(await page.locator('textarea').inputValue(), 'My manual answer');
    assert.equal(await page.evaluate(() => test.clicks), 0);
    await done(page, 'trusted input pauses automation without swallowing user input');

    page = await setup({ delayMs: 2000 });
    await start(page);
    await page.waitForFunction(() => test.calls === 1);
    await page.evaluate(() => { document.querySelector('[data-test="challenge-prompt"]').textContent = 'Outro exercício.'; });
    await page.waitForFunction(() => test.cancelled >= 1);
    await page.evaluate(() => chrome.runtime.sendMessage({ type: 'DUOSOLVER_STOP' }));
    assert.equal(await page.locator('textarea').inputValue(), '');
    await done(page, 'screen changes cancel obsolete inference');
    page = await setup();
    await page.locator('textarea').fill('The dog is small.');
    await page.locator('textarea').press('Enter');
    await page.waitForFunction(() => Object.values(test.saved.duolingoCorrections || {}).some(record => record.answer === 'The dog is small.'));
    assert.equal(await page.evaluate(() => test.calls), 0);
    await done(page, 'manual Enter submission is learned');

    page = await setup();
    await page.evaluate(() => { test.holdLearning = true; });
    await start(page);
    await page.waitForFunction(() => Boolean(test.releaseLearning));
    await page.evaluate(() => chrome.runtime.sendMessage({ type: 'DUOSOLVER_STOP' }));
    await page.evaluate(() => { test.holdLearning = false; test.releaseLearning(); });
    await page.waitForFunction(() => Object.keys(test.saved.duolingoCorrections || {}).length === 1);
    assert.equal(await page.locator('button').textContent(), 'Continuar');
    assert.equal(await page.evaluate(() => test.clicks), 1);
    await done(page, 'stop during memory write prevents Continue');

    page = await setup();
    await page.locator('textarea').fill('The dog is small.');
    await page.locator('button').click();
    await page.waitForFunction(() => Object.keys(test.saved.duolingoCorrections || {}).length === 1);
    await page.evaluate(() => {
      document.querySelector('#feedback').removeAttribute('data-test');
      document.querySelector('#feedback').textContent = '';
      document.querySelector('textarea').value = '';
      document.querySelector('button').textContent = 'Verificar';
      document.querySelector('button').disabled = true;
    });
    await start(page);
    await page.waitForFunction(() => test.state?.completed === 1);
    assert.equal(await page.evaluate(() => test.calls), 0);
    await done(page, 'confirmed manual answer is reused without inference');
    for (const kind of ['choice', 'bank']) {
      page = await setup({ kind });
      await start(page);
      await page.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
      assert.equal((await state(page)).correct, 1);
      assert.equal(await page.evaluate(() => test.calls), 2);
      await done(page, 'automatic ' + kind + ' with stable exercise identity');
    }
    page = await setup({ kind: 'matching' });
    assert.deepEqual(await page.evaluate(() => { const snapshot = testSnapshot(); return { type: snapshot.exerciseType, cards: snapshot.matchingCards?.length }; }), { type: 'matching', cards: 10 });
    await start(page);
    await page.waitForFunction(() => document.querySelector('[data-test="lesson-complete"]'), null, { timeout: 10000 });
    assert.deepEqual(await page.evaluate(() => test.matchingOrder), [
      '2câmera', '7camera', '1parede', '8wall', '3luva', '6glove', '4casei', '0married', '5ai não', '9oh no'
    ]);
    assert.equal(await page.evaluate(() => test.calls), 2);
    await done(page, 'automatic matching pairs');
    page = await setup({ audioMatching: true });
    await start(page);
    await page.waitForFunction(() => test.audioSkipped === 1, null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => test.calls), 0);
    assert.equal(await page.evaluate(() => test.matchingOrder.length), 0);
    await done(page, 'audio matching clicks cannot-listen before inference');
    page = await setup({ speech: true });
    await start(page);
    await page.waitForFunction(() => test.speechSkipped === 1, null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => test.calls), 0);
    await done(page, 'speech clicks cannot-speak despite aria-disabled before inference');
    page = await setup({ kind: 'clozeChoice' });
    assert.deepEqual(await page.evaluate(() => { const snapshot = testSnapshot(); return { type: snapshot.exerciseType, options: snapshot.multipleChoiceOptions.map(option => option.text) }; }), {
      type: 'multiple_choice', options: ['drinking', 'washing', 'surfing', 'writing']
    });
    await start(page);
    await page.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => test.calls), 2);
    await done(page, 'automatic cloze with answer options');
    page = await setup({ kind: 'correction' });
    const correctionSnapshot = await page.evaluate(() => testSnapshot());
    assert.equal(correctionSnapshot.exerciseType, 'text_input');
    assert.equal(correctionSnapshot.textEntryMode, 'cloze');
    assert.equal(correctionSnapshot.writableElement.context.after, 'the victim here!');
    await start(page);
    await page.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => test.submitted), 'Duo is not');
    await done(page, 'correction cloze writes only the missing prefix');
    page = await browser.newPage();
    await page.setContent(fs.readFileSync(path.join(root, 'popup.html'), 'utf8'));
    await page.addStyleTag({ content: fs.readFileSync(path.join(root, 'popup.css'), 'utf8') });
    await page.evaluate((version) => {
      window.test = { saved: { monitoringEnabled: true } };
      window.chrome = {
        runtime: { getManifest: () => ({ version }), onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) },
        storage: { onChanged: { addListener() {} }, local: {
          get: async defaults => structuredClone({ ...defaults, ...test.saved }),
          set: async values => Object.assign(test.saved, structuredClone(values)),
          remove: async () => {}
        } },
        tabs: { query: async () => [{ id: 1, url: 'https://www.duolingo.com/lesson' }], sendMessage: async () => ({ ok: true, state: { running: false, monitoringEnabled: true } }) }
      };
    }, extensionVersion);
    await page.addScriptTag({ content: fs.readFileSync(path.join(root, 'shared.js'), 'utf8') });
    await page.addScriptTag({ content: fs.readFileSync(path.join(root, 'popup.js'), 'utf8') });
    await page.waitForFunction(() => document.querySelector('#memoryStats').textContent.includes('0 exercícios'));
    await page.evaluate(() => { applyFontScale(150, false); renderState({ running: true, monitoringEnabled: true, status: 'Executando' }); });
    assert.equal(await page.locator('#start').isDisabled(), true);
    assert.equal(await page.locator('#monitoringToggle').isChecked(), true);
    await page.evaluate(() => renderState({ error: 'ERRO 308 - Lacuna inválida.' }));
    assert.equal(await page.locator('#error').textContent(), 'ERRO 308 - Lacuna inválida.');
    await page.evaluate(() => renderState({ error: 'Falha externa.' }));
    assert.equal(await page.locator('#error').textContent(), 'ERRO 900 - Falha externa.');
    assert.ok(await page.evaluate(() => document.querySelector('main').scrollWidth <= document.body.clientWidth));
    await page.evaluate(() => {
      model.value = 'custom:model';
      renderState({ paused: true, monitoringEnabled: true, status: 'Intervenção necessária' });
    });
    await page.locator('#start').click();
    assert.equal(await page.evaluate(() => test.saved.ollamaModel), 'custom:model');
    await done(page, 'popup loads diagnostics and supports 150% text');
    page = await setup({ audio: true });
    await start(page);
    await page.waitForFunction(() => document.querySelector('[data-test="lesson-complete"]'), null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => test.calls), 0, 'áudio deve ser pulado sem consultar o modelo');
    await done(page, 'audio sentence prompt is skipped safely');
    page = await setup({ inline: true });
    await start(page);
    await page.waitForFunction(() => document.querySelector('[data-test="lesson-complete"]'), null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => test.submitted), 'cat', 'lacuna deve receber apenas o trecho ausente');
    await done(page, 'inline translation writes only missing text');
    for (const options of [{ screenshot: true, narrow: true }, { screenshot: true, editable: true }]) {
      page = await setup(options);
      const snap = await page.evaluate(() => testSnapshot());
      assert.equal(snap.exerciseType, 'text_input');
      assert.equal(snap.textEntryMode, 'cloze');
      assert.equal(snap.multipleChoiceOptions.length, 0);
      await start(page);
      await page.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
      assert.equal(await page.evaluate(() => test.hintClicks), 0);
      assert.equal(await page.evaluate(() => test.submitted), 'It is essential to');
      await done(page, options.narrow ? 'screenshot cloze with one-pixel field ignores dictionary' : 'screenshot cloze with nested editing host');
    }
    page = await setup({ screenshot: true, noField: true });
    assert.equal(await page.evaluate(() => testSnapshot().exerciseType), 'general');
    assert.equal(await page.evaluate(() => testSnapshot().multipleChoiceOptions.length), 0);
    await done(page, 'dictionary options cannot substitute for a missing answer field');
    page = await setup({ numbered: true });
    assert.deepEqual(await page.evaluate(() => testSnapshot().multipleChoiceOptions.map(option => option.text)), ['ghosts', 'monsters', 'air']);
    await start(page);
    await page.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
    assert.equal((await state(page)).correct, 1);
    await done(page, 'numbered cards with adjacent badge and label are multiple choice');
    page = await setup();
    const stale = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'DUOSOLVER_SOLVE', snapshot: { clientVersion: '0.60.1' } }));
    assert.equal(stale.ok, false);
    assert.match(stale.error, /^ERRO 300 - /);
    assert.match(stale.error, /versão antiga/);
    assert.equal(await page.evaluate(() => test.calls), 0);
    await done(page, 'stale content version reports reload before inference');
    page = await setup({ zeroWidth: true });
    const empty = await page.evaluate(() => ({
      width: document.querySelector('[contenteditable]').getBoundingClientRect().width,
      height: document.querySelector('[contenteditable]').getBoundingClientRect().height,
      snapshot: testSnapshot()
    }));
    assert.equal(empty.width, 0);
    assert.ok(empty.height > 2);
    assert.equal(empty.snapshot.exerciseType, 'text_input');
    assert.equal(empty.snapshot.elements.filter(element => element.writable).length, 1, 'hidden textarea must not introduce ambiguity');
    await start(page);
    await page.waitForFunction(() => test.state?.completed === 1, null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => test.submitted), 'not busy');
    assert.equal(await page.evaluate(() => test.calls), 2);
    await done(page, 'exported diagnostic: zero-width editable span and hidden textarea');

    page = await setup({ zeroWidth: true });
    await page.evaluate(() => document.querySelector('[contenteditable]').parentElement.style.opacity = '0');
    assert.equal(await page.evaluate(() => testSnapshot().writableElement), null);
    await done(page, 'zero-width editor inside invisible ancestor stays excluded');
    console.log(count + ' browser scenarios passed');
  } finally { await browser.close(); }
})().catch(cause => { console.error(cause); process.exitCode = 1; });
