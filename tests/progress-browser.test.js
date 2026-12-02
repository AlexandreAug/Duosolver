const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ channel: process.env.DUOSOLVER_BROWSER || 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    const source = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');
    const finder = source.slice(source.indexOf('  function findProgressButton(kind)'), source.indexOf('  function detectNonTextualMode()'));
    await page.setContent(`<main><button data-test="challenge-tap-token"><span>verificar</span></button>
      <button data-testid="challenge-tap-token">continue</button>
      <button role="radio">Verificar</button><button data-test="player-next">VERIFICAR</button></main>`);
    await page.addScriptTag({ content: `const fold = value => String(value || '').trim().toLowerCase();
      const isVisible = element => element.getBoundingClientRect().width > 0;
      const isForbiddenControl = () => false;
      ${finder}` });
    assert.equal(await page.evaluate(() => findProgressButton('check')?.getAttribute('data-test')), 'player-next');
    assert.equal(await page.evaluate(() => Boolean(findProgressButton('continue'))), false);
    await page.locator('[data-test="player-next"]').evaluate(button => { button.disabled = true; });
    assert.equal(await page.evaluate(() => Boolean(findProgressButton('check'))), false, 'cartão não substitui botão desabilitado');
    await page.locator('[data-test="player-next"]').evaluate(button => { button.disabled = false; button.removeAttribute('data-test'); });
    assert.equal(await page.evaluate(() => findProgressButton('check') === document.querySelector('main').lastElementChild), true);
    await page.locator('main > button').last().evaluate(button => { button.textContent = 'CONTINUAR'; });
    assert.equal(await page.evaluate(() => findProgressButton('continue') === document.querySelector('main').lastElementChild), true);
    console.log('progress browser regression tests: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
