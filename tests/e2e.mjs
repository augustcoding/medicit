import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createApp } from '../server/index.js';
import { config } from '../server/config.js';
import { LLMError } from '../server/llm.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distIndex = path.join(rootDir, 'dist', 'index.html');
if (!fs.existsSync(distIndex)) {
  console.error('dist/index.html is missing. Run "npm run build" before "npm run test:e2e".');
  process.exit(1);
}
const screenshotsDir = path.join(rootDir, 'test-results');
fs.mkdirSync(screenshotsDir, { recursive: true });
const shot = (name) => path.join(screenshotsDir, name);

const QUESTION = 'Does regular exercise lower blood pressure in adults with hypertension?';
const ERROR_QUESTION = 'Does vitamin D prevent respiratory infections in adults?';
const STOP_QUESTION = 'Is cognitive behavioral therapy effective for chronic insomnia?';
const OUT_OF_SCOPE_QUESTION = 'Tell me a joke';
const MOBILE_EXAMPLE = 'Does regular exercise lower blood pressure in adults?';
const RATE_LIMIT_MESSAGE = "The model's free-tier rate limit was reached. Please wait about 12 seconds and try again.";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, { timeout = 6000, interval = 20, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  const reason = typeof label === 'function' ? label() : label;
  throw new Error(`Timed out waiting for ${reason}${lastError ? `: ${lastError.message}` : ''}`);
}

const cleanText = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim();

function buildAnswerResult(question, { elapsedMs = 4321 } = {}) {
  return {
    kind: 'answer',
    question,
    standalone_question:
      'In adults with hypertension, does supervised aerobic exercise lower systolic blood pressure compared with usual care?',
    answer: {
      bottom_line: {
        text: 'In adults with hypertension, supervised aerobic exercise lowered systolic blood pressure by 5.20 mmHg compared with usual care in a meta-analysis of randomized trials.',
        citations: [1],
      },
      findings: [
        {
          text: 'Across 24 randomized trials with 3,120 participants, aerobic exercise lowered systolic blood pressure by 5.20 mmHg compared with usual care.',
          citations: [1],
        },
        {
          text: 'A 12-week walking program reduced systolic blood pressure by 4.10 mmHg in 180 older adults.',
          citations: [2],
        },
      ],
      conflicts: [
        {
          text: 'The trials varied in exercise intensity, session duration, and how blood pressure was measured.',
          citations: [1, 2],
        },
      ],
      limitations: [
        {
          text: 'The included abstracts do not report long-term cardiovascular outcomes or adverse events.',
          citations: [1],
        },
      ],
      evidence_level: 'high',
      evidence_level_reason: 'Findings come from a meta-analysis of 24 randomized trials and a consistent randomized trial.',
      used_sources: [1, 2],
      citations_validated: true,
    },
    sources: [
      {
        id: 1,
        pmid: '39000001',
        title: 'Aerobic exercise and systolic blood pressure in adults with hypertension: a systematic review and meta-analysis.',
        abstract:
          'BACKGROUND: Hypertension is a leading modifiable risk factor for cardiovascular disease worldwide.\n\nRESULTS: Across 24 randomized trials (n=3,120), supervised aerobic exercise lowered systolic blood pressure by 5.20 mmHg compared with usual care.',
        authors: ['Müller A', 'Chen L', 'Patel R'],
        authorLine: 'Müller A, Chen L, Patel R.',
        journal: 'Journal of Evidence Testing',
        journalAbbrev: 'J Evid Test',
        year: '2024',
        month: 'Oct',
        day: '12',
        publishedAt: 'Oct 12 2024',
        volume: '18',
        issue: '4',
        pages: '210-225',
        doi: '10.1000/e2e.1',
        pmcid: '',
        pubTypes: ['Meta-Analysis', 'Review'],
        studyDesign: 'Meta-analysis',
        url: 'https://pubmed.ncbi.nlm.nih.gov/39000001/',
        cited: true,
      },
      {
        id: 2,
        pmid: '39000002',
        title: 'Twelve weeks of walking reduces clinic blood pressure in older adults: a randomized trial.',
        abstract:
          'In this randomized trial of 180 adults aged 60 to 80 years, a 12-week walking program reduced systolic blood pressure by 4.10 mmHg relative to education alone.',
        authors: ['Garcia L', 'Okafor N', 'Smith J'],
        authorLine: 'Garcia L, Okafor N, Smith J.',
        journal: 'Journal of Evidence Testing',
        journalAbbrev: 'J Evid Test',
        year: '2023',
        month: 'May',
        day: '3',
        publishedAt: 'May 3 2023',
        volume: '17',
        issue: '2',
        pages: '88-97',
        doi: '10.1000/e2e.2',
        pmcid: 'PMC7654321',
        pubTypes: ['Randomized Controlled Trial'],
        studyDesign: 'Randomized controlled trial',
        url: 'https://pubmed.ncbi.nlm.nih.gov/39000002/',
        cited: true,
      },
      {
        id: 3,
        pmid: '39000003',
        title: 'Lifestyle modification for hypertension: a narrative review.',
        abstract:
          'This review summarizes dietary sodium reduction, weight management, and physical activity for blood pressure control.',
        authors: ['Nguyen T'],
        authorLine: 'Nguyen T.',
        journal: 'Clinical Review Letters',
        journalAbbrev: 'Clin Rev Lett',
        year: '2022',
        month: '',
        day: '',
        publishedAt: '2022',
        volume: '9',
        issue: '',
        pages: '40-49',
        doi: '',
        pmcid: '',
        pubTypes: ['Review'],
        studyDesign: 'Review',
        url: 'https://pubmed.ncbi.nlm.nih.gov/39000003/',
        cited: false,
      },
    ],
    search: {
      planned_query: '("hypertension"[Title/Abstract]) AND ("aerobic exercise"[Title/Abstract])',
      executed_query:
        '(("hypertension"[Title/Abstract]) AND ("aerobic exercise"[Title/Abstract])) AND hasabstract[text] AND "journal article"[pt] NOT ("retracted publication"[pt] OR "retraction of publication"[pt] OR "published erratum"[pt] OR "expression of concern"[pt])',
      total_results: 128,
      reviewed: 3,
      retrieved_at: '2026-12-25T10:00:00.000Z',
    },
    grounding: {
      grounded: true,
      claims: 5,
      claims_removed: 1,
      summary_promoted: false,
      audit: 'off',
    },
    meta: {
      model: 'fake-e2e-model',
      models_used: ['fake-e2e-model'],
      elapsed_ms: elapsedMs,
      cached: false,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* In-process server with a deterministic, offline chat implementation.       */
/* -------------------------------------------------------------------------- */

const requests = [];
const attemptCounts = new Map();

function abortError() {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fakeRunChat({ message, history, signal, emit }) {
  const attempt = (attemptCounts.get(message) || 0) + 1;
  attemptCounts.set(message, attempt);
  requests.push({ message, history: structuredClone(history), attempt });

  const status = (stage, text, detail = '') => emit({ type: 'status', stage, message: text, ...(detail ? { detail } : {}) });
  const result = (payload) => emit({ type: 'result', result: payload });
  const meta = (elapsedMs = 48) => ({
    model: 'fake-e2e-model',
    models_used: ['fake-e2e-model'],
    elapsed_ms: elapsedMs,
    cached: false,
  });

  status('planning', 'Understanding your question');
  await wait(90, signal);

  if (message === STOP_QUESTION && attempt === 1) {
    status('searching', 'Searching PubMed for peer-reviewed literature');
    await wait(50, signal);
    status('reading', 'Reading 10 retrieved abstracts', '10 abstracts selected');
    await wait(50, signal);
    status('synthesizing', 'Writing a source-grounded answer');
    await wait(30000, signal);
    return;
  }

  if (message === ERROR_QUESTION && attempt === 1) {
    await wait(60, signal);
    throw new LLMError('Simulated free-tier rate limit for the E2E retry flow.', {
      code: 'LLM_RATE_LIMITED',
      status: 429,
      retryAfterSeconds: 12,
    });
  }

  if (message === OUT_OF_SCOPE_QUESTION) {
    result({
      kind: 'out_of_scope',
      question: message,
      message: 'MediCite only answers medical and health questions. Try asking about a condition, treatment, or prevention.',
      meta: meta(40),
    });
    return;
  }

  status('searching', 'Searching PubMed for peer-reviewed literature', message);
  await wait(90, signal);
  status('reading', 'Reading 10 retrieved abstracts', '3 abstracts selected');
  await wait(90, signal);
  status('synthesizing', 'Writing a source-grounded answer');
  await wait(100, signal);
  result(buildAnswerResult(message));
}

function attachErrorTracking(page, label) {
  const problems = [];
  page.on('pageerror', (error) => problems.push(`${label} pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`${label} console.error: ${message.text()}`);
  });
  return problems;
}

async function answerGeometry(page, cardSelector = '.answer-card') {
  return page.evaluate((selector) => {
    const scroll = document.querySelector('.chat-scroll');
    const card = document.querySelector(selector);
    const message = card?.closest('.message');
    if (!scroll || !card || !message) return null;
    const scrollRect = scroll.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const messageRect = message.getBoundingClientRect();
    return {
      scrollTop: Math.round(scroll.scrollTop),
      scrollHeight: scroll.scrollHeight,
      clientHeight: scroll.clientHeight,
      messageTop: Math.round(messageRect.top - scrollRect.top),
      cardTop: Math.round(cardRect.top - scrollRect.top),
    };
  }, cardSelector);
}

async function assertAnswerAtTop(page, label, cardSelector = '.answer-card', { requireScrolled = false } = {}) {
  let seen = null;
  const geometry = await until(
    async () => {
      seen = await answerGeometry(page, cardSelector);
      return seen &&
        (!requireScrolled || seen.scrollTop > 0) &&
        seen.messageTop >= -12 &&
        seen.messageTop <= 24 &&
        seen.cardTop <= 120
        ? seen
        : null;
    },
    { label: () => `${label}: answer scrolled to its start (last geometry: ${JSON.stringify(seen)})` },
  );
  assert.ok(geometry, `${label}: missing scroll geometry`);
}

/** Short cards (out-of-scope / no-results notices) sit at the end and cannot align to the top. */
async function assertCardFullyVisible(page, cardSelector, label) {
  let seen = null;
  await until(
    async () => {
      seen = await page.evaluate((selector) => {
        const scroll = document.querySelector('.chat-scroll');
        const card = document.querySelector(selector);
        if (!scroll || !card) return null;
        const scrollRect = scroll.getBoundingClientRect();
        const cardRect = card.getBoundingClientRect();
        return {
          scrollTop: Math.round(scroll.scrollTop),
          atEnd: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 2,
          cardTop: Math.round(cardRect.top),
          cardBottom: Math.round(cardRect.bottom),
          viewTop: Math.round(scrollRect.top),
          viewBottom: Math.round(scrollRect.bottom),
        };
      }, cardSelector);
      return seen && seen.atEnd && seen.cardTop >= seen.viewTop - 1 && seen.cardBottom <= seen.viewBottom + 1 ? seen : null;
    },
    { label: () => `${label}: short card fully visible at the end (last geometry: ${JSON.stringify(seen)})` },
  );
  assert.ok(seen, `${label}: missing notice geometry`);
}

async function assertNoHorizontalOverflow(page, label, selectors = []) {
  const items = await page.evaluate((list) => {
    const result = [
      {
        name: 'document',
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: window.innerWidth,
      },
    ];
    for (const selector of list) {
      const element = document.querySelector(selector);
      if (element) {
        result.push({ name: selector, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth });
      }
    }
    return result;
  }, selectors);
  for (const item of items) {
    assert.ok(
      item.scrollWidth <= item.clientWidth + 1,
      `${label}: horizontal overflow in ${item.name} (${item.scrollWidth} > ${item.clientWidth})`,
    );
  }
}

async function noHorizontalOverflow(page, label, selectors = []) {
  await assertNoHorizontalOverflow(page, label, selectors);
  console.log(`  ✓ ${label}: no horizontal overflow`);
}

function logStep(message) {
  console.log(`  ✓ ${message}`);
}

async function runDesktop(browser, base) {
  console.log('\nDesktop (1440×900, reduced motion)');
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const problems = attachErrorTracking(page, 'desktop');

  const healthResponse = page.waitForResponse((response) => response.url().endsWith('/api/health'));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  const health = await healthResponse;
  assert.equal(health.status(), 200);

  // --- Landing ---------------------------------------------------------------
  const heroTitle = await cleanText(page.locator('#hero-title'));
  assert.match(heroTitle, /^Answers you can trace\.$/);
  assert.equal(await page.locator('.example-card').count(), 4);
  assert.equal(await page.locator('.config-banner').count(), 0);
  assert.equal(await page.locator('.topbar-context').innerText(), 'Ask a medical question');
  assert.equal(await page.locator('.composer--hero .hint-keys').isVisible(), true);
  assert.equal(await page.locator('.composer--hero .hint-touch').isVisible(), false);
  assert.equal(await page.locator('.sidebar .history-row').count(), 0);
  assert.match(await cleanText(page.locator('.sidebar-empty')), /Your research briefs will be saved here/);
  await assertNoHorizontalOverflow(page, 'desktop landing', ['.landing-scroll']);
  await page.screenshot({ path: shot('e2e-landing-desktop.png') });
  logStep('landing renders with examples, desktop keyboard hint and empty history');

  // --- Method modal ----------------------------------------------------------
  await page.locator('.topbar-link').click();
  const dialog = page.getByRole('dialog', { name: 'How MediCite works' });
  await dialog.waitFor({ state: 'visible' });
  const dialogText = await cleanText(dialog);
  assert.match(dialogText, /method & limitations/i);
  assert.match(dialogText, /CITATION_AUDIT=true/);
  assert.match(dialogText, /important limitations/i);
  assert.match(dialogText, /data flow/i);
  assert.equal(await dialog.locator('.grade-swatch').count(), 4);
  assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden');
  await page.screenshot({ path: shot('e2e-method-modal.png') });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.body.style.overflow), '');
  assert.equal(
    await page.evaluate(() => document.activeElement?.classList.contains('topbar-link')),
    true,
    'closing the modal should restore focus to its trigger',
  );
  logStep('method modal opens, shows grades/limitations and closes with Escape');

  // --- Ask a question --------------------------------------------------------
  await page.locator('#question-hero').fill(`  ${QUESTION}  `);
  await page.locator('#question-hero').press('Enter');
  await page.locator('.pending-card').waitFor({ state: 'visible' });
  assert.match(await cleanText(page.locator('.pending-card')), /Researching your question/);
  assert.equal(await page.locator('.pending-card .stage--current').count(), 1);
  await page.locator('.answer-card').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.pending-card').count(), 0);

  const firstRequest = requests.find((request) => request.message === QUESTION);
  assert.ok(firstRequest, 'the server should receive the trimmed question');
  assert.deepEqual(firstRequest.history, []);

  assert.equal(await cleanText(page.locator('.answer-card .evidence-badge')), 'High evidence');
  assert.match(await cleanText(page.locator('.answer-top')), /2 of 3 sources cited/);
  assert.match(await cleanText(page.locator('.answer-stat--time')), /4\.3s/);
  assert.match(await cleanText(page.locator('.validated-pill')), /Citations validated/);
  assert.match(
    await cleanText(page.locator('.bottom-line-text')),
    /supervised aerobic exercise lowered systolic blood pressure by 5\.20 mmHg/,
  );
  assert.equal(await page.locator('.bottom-line-text .cite-chip').count(), 1);
  assert.equal(await cleanText(page.locator('.bottom-line-text .cite-chip').first()), '[1]');
  assert.equal(await page.locator('.finding-list > li').count(), 2);
  assert.equal(await page.locator('.callout--conflict .callout-list > li').count(), 1);
  assert.equal(await page.locator('.callout--limits .callout-list > li').count(), 1);
  assert.match(await cleanText(page.locator('.grade-row')), /Findings come from a meta-analysis of 24 randomized trials/);
  assert.match(
    await cleanText(page.locator('.validation-note')),
    /1 draft statement was removed during citation checking\./,
  );
  assert.match(await cleanText(page.locator('.answer-disclaimer')), /Not medical advice/);
  assert.equal(await page.locator('.source-card').count(), 3);
  assert.equal(await page.locator('.source-card.is-cited').count(), 2);
  assert.equal(await page.locator('.source-card .cited-tag').count(), 2);
  assert.equal(await page.locator('.source-card .reviewed-tag').count(), 1);
  assert.equal(await page.locator('.search-details[open]').count(), 0);
  assert.equal(await page.locator('.abstract-details[open]').count(), 0);

  // Auto-scroll jumps to the start of the completed answer.
  await assertAnswerAtTop(page, 'desktop answer');
  assert.match(await cleanText(page.locator('.topbar-context')), /^Does regular exercise lower blood pressure/);
  await assertNoHorizontalOverflow(page, 'desktop answer', ['.chat-scroll']);
  await page.screenshot({ path: shot('e2e-answer-desktop.png') });
  logStep('answer streams from pending state, shows all sections and jumps to its top');

  // --- Citation chip, abstract, search details and copy ----------------------
  await page.locator('.bottom-line-text .cite-chip').first().click();
  const flashing = page.locator('.source-card.is-flashing');
  await flashing.waitFor({ state: 'visible' });
  assert.match(await cleanText(flashing.locator('.source-number')), /\[1\]/);
  const chipJump = await page.evaluate(() => {
    const scroll = document.querySelector('.chat-scroll');
    const card = document.querySelector('.source-card.is-flashing');
    const scrollRect = scroll.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    return { cardTop: Math.round(cardRect.top), cardBottom: Math.round(cardRect.bottom), viewTop: Math.round(scrollRect.top), viewBottom: Math.round(scrollRect.bottom) };
  });
  assert.ok(
    chipJump.cardBottom > chipJump.viewTop && chipJump.cardTop < chipJump.viewBottom,
    `citation chip should scroll its source into view: ${JSON.stringify(chipJump)}`,
  );
  await page.screenshot({ path: shot('e2e-answer-source.png') });
  await until(async () => (await page.locator('.source-card.is-flashing').count()) === 0, {
    label: 'source flash to clear',
    timeout: 3000,
  });
  logStep('citation chip scrolls to the matching source and briefly highlights it');

  const sourceOne = page.locator('.source-card').filter({ has: page.locator('.source-number', { hasText: /^\[1\]$/ }) });
  await sourceOne.locator('.abstract-details summary').click();
  assert.equal(await sourceOne.locator('.abstract-details').getAttribute('open'), '');
  assert.match(await cleanText(sourceOne.locator('.abstract-content')), /Across 24 randomized trials \(n=3,120\)/);
  assert.match(await cleanText(sourceOne.locator('.abstract-content')), /Publication types: Meta-Analysis, Review/);
  const pubmedLink = sourceOne.locator('.source-links a', { hasText: 'PubMed' });
  assert.equal(await pubmedLink.getAttribute('href'), 'https://pubmed.ncbi.nlm.nih.gov/39000001/');
  assert.equal(await pubmedLink.getAttribute('target'), '_blank');
  assert.equal(await pubmedLink.getAttribute('rel'), 'noopener noreferrer');
  const doiLink = sourceOne.locator('.source-links a', { hasText: 'DOI' });
  assert.equal(await doiLink.getAttribute('href'), 'https://doi.org/10.1000/e2e.1');
  logStep('source abstract expands with publication types and safe external links');

  await page.locator('.search-details summary').click();
  assert.equal(await page.locator('.search-details').getAttribute('open'), '');
  const searchText = await cleanText(page.locator('.search-details'));
  assert.match(searchText, /In adults with hypertension, does supervised aerobic exercise lower systolic blood pressure/);
  assert.match(searchText, /pubmed query executed/i);
  assert.match(searchText, /hasabstract\[text\]/);
  assert.match(searchText, /128/);
  assert.match(searchText, /fake-e2e-model/);
  assert.match(searchText, /Off \(optional\)/);
  assert.equal(await cleanText(page.locator('.search-summary-meta')), '128 matching articles · 3 reviewed');
  logStep('research details expand with query, counts, model and audit status');

  const copyButton = page.locator('.copy-btn');
  await copyButton.click();
  await until(async () => (await cleanText(copyButton)) === 'Copied', { label: 'copy button confirmation' });
  const clipboard = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
  assert.match(clipboard, /^BOTTOM LINE\nIn adults with hypertension/);
  assert.match(clipboard, /\[1\]/);
  assert.match(clipboard, /SOURCES\n\[1\] Müller A, Chen L, Patel R\./);
  assert.match(clipboard, /PMID 39000001/);
  assert.match(clipboard, /not medical advice/i);
  logStep('copy button writes the citation-preserving plain-text brief to the clipboard');

  // --- Reload persistence and restored scroll position ------------------------
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.answer-card').waitFor({ state: 'visible' });
  assert.match(await cleanText(page.locator('.topbar-context')), /^Does regular exercise lower blood pressure/);
  assert.equal(await page.locator('.sidebar .history-row').count(), 1);
  assert.match(await cleanText(page.locator('.sidebar .history-title')), /^Does regular exercise lower blood pressure/);
  assert.match(await cleanText(page.locator('.message--user .user-bubble')), new RegExp(`^${QUESTION.replace(/[?]/g, '\\?')}$`));
  assert.equal(await page.locator('.bottom-line-text .cite-chip').first().isVisible(), true);
  assert.equal(await page.locator('.search-details').getAttribute('open'), null);
  await assertAnswerAtTop(page, 'reloaded answer');
  await page.screenshot({ path: shot('e2e-answer-reloaded.png') });
  logStep('reload restores the conversation from localStorage and opens at the answer top');

  // --- Follow-up keeps conversation history ----------------------------------
  const countBeforeFollowUp = requests.length;
  await page.locator('#question-dock').fill(OUT_OF_SCOPE_QUESTION);
  await page.locator('#question-dock').press('Enter');
  await page.locator('.notice-card').waitFor({ state: 'visible' });
  assert.match(await cleanText(page.locator('.notice-card h3')), /^Outside MediCite's scope$/);
  assert.match(await cleanText(page.locator('.notice-card p')), /only answers medical and health questions/);
  assert.equal(await page.locator('.notice-examples button').count(), 2);
  const followUp = requests[countBeforeFollowUp];
  assert.equal(followUp.message, OUT_OF_SCOPE_QUESTION);
  assert.equal(followUp.history.length, 2);
  assert.equal(followUp.history[0].role, 'user');
  assert.equal(followUp.history[0].content, QUESTION);
  assert.equal(followUp.history[1].role, 'assistant');
  assert.match(followUp.history[1].content, /supervised aerobic exercise lowered systolic blood pressure by 5\.20 mmHg/);
  assert.equal(await page.locator('.sidebar .history-row').count(), 1);
  await assertCardFullyVisible(page, '.notice-card', 'follow-up notice');
  logStep('follow-up sends prior turns and renders the out-of-scope notice in the same brief');

  // --- New brief and reopening a saved brief ----------------------------------
  await page.locator('.new-brief-btn').click();
  await page.locator('#hero-title').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.chat-scroll').count(), 0);
  assert.equal(await cleanText(page.locator('.topbar-context')), 'Ask a medical question');
  assert.equal(await page.locator('#question-hero').inputValue(), '');
  assert.equal(await page.locator('.sidebar .history-row').count(), 1);

  await page.locator('.sidebar .history-main').click();
  await page.locator('.notice-card').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.answer-card').count(), 1);
  await assertCardFullyVisible(page, '.notice-card', 'reopened brief');
  logStep('new brief clears the view and the saved brief reopens at its latest answer');

  // --- Error handling and retry ----------------------------------------------
  await page.locator('.new-brief-btn').click();
  await page.locator('#question-hero').fill(ERROR_QUESTION);
  await page.locator('.composer--hero .send-btn').click();
  await page.locator('.error-card').waitFor({ state: 'visible' });
  assert.match(await cleanText(page.locator('.error-card h3')), /^We couldn.t finish this brief$/);
  assert.equal(await cleanText(page.locator('.error-card p')), RATE_LIMIT_MESSAGE);
  const retryButton = page.locator('.error-card .retry-btn');
  assert.equal(await cleanText(retryButton), 'Try again');
  assert.equal(await page.locator('.answer-card').count(), 0);
  await retryButton.click();
  await page.locator('.answer-card').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.error-card').count(), 0);
  assert.equal(await page.locator('.message--user .user-bubble').count(), 1);
  assert.equal(await cleanText(page.locator('.message--user .user-bubble')), ERROR_QUESTION);
  const errorRequests = requests.filter((request) => request.message === ERROR_QUESTION);
  assert.equal(errorRequests.length, 2);
  assert.deepEqual(errorRequests[0].history, []);
  assert.deepEqual(errorRequests[1].history, []);
  assert.equal(await page.locator('.sidebar .history-row').count(), 2);
  await assertAnswerAtTop(page, 'retried answer', '.answer-card', { requireScrolled: true });
  logStep('rate-limit error card is shown and Try again replaces it with a validated answer');

  // --- Stop and Start again ---------------------------------------------------
  await page.locator('.new-brief-btn').click();
  await page.locator('#question-hero').fill(STOP_QUESTION);
  await page.locator('#question-hero').press('Enter');
  const stopButton = page.locator('.composer--dock .stop-btn');
  await stopButton.waitFor({ state: 'visible' });
  assert.equal(await stopButton.getAttribute('aria-label'), 'Stop generating');
  assert.match(await cleanText(page.locator('.pending-card .stage--current')), /Understanding your question/);
  await until(
    async () => (await page.locator('.pending-card .stage--current').count()) === 1
      && /Reading 10 retrieved abstracts/.test(await cleanText(page.locator('.pending-card .stage--current'))),
    { label: 'reading stage before stopping' },
  );
  await stopButton.click();
  await page.locator('.stopped-card').waitFor({ state: 'visible' });
  assert.match(await cleanText(page.locator('.stopped-card h3')), /^Research stopped$/);
  assert.match(await cleanText(page.locator('.stopped-card p')), /cancelled before an answer was completed/);
  assert.equal(await page.locator('.pending-card').count(), 0);
  assert.equal(await page.locator('.answer-card').count(), 0);
  const startAgain = page.locator('.stopped-card .retry-btn');
  assert.equal(await cleanText(startAgain), 'Start again');

  await startAgain.click();
  await page.locator('.answer-card').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.stopped-card').count(), 0);
  assert.equal(await cleanText(page.locator('.message--user .user-bubble')), STOP_QUESTION);
  const stopRequests = requests.filter((request) => request.message === STOP_QUESTION);
  assert.equal(stopRequests.length, 2);
  assert.deepEqual(stopRequests[1].history, []);
  assert.equal(await page.locator('.sidebar .history-row').count(), 3);
  await assertAnswerAtTop(page, 'restarted answer', '.answer-card', { requireScrolled: true });
  logStep('Stop cancels research, shows the stopped card, and Start again completes the brief');

  assert.deepEqual(problems, [], `desktop browser errors:\n${problems.join('\n')}`);
  await context.close();
}

async function runMobile(browser, base) {
  console.log('\nMobile (390×844, touch, reduced motion)');
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const problems = attachErrorTracking(page, 'mobile');

  const healthResponse = page.waitForResponse((response) => response.url().endsWith('/api/health'));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  assert.equal((await healthResponse).status(), 200);

  // --- Mobile landing ---------------------------------------------------------
  assert.match(await cleanText(page.locator('#hero-title')), /^Answers you can trace\.$/);
  assert.equal(await page.locator('.mobile-menu-btn').isVisible(), true);
  assert.equal(await page.locator('.composer--hero .hint-keys').isVisible(), false);
  assert.equal(await page.locator('.composer--hero .hint-touch').isVisible(), true);
  assert.equal(await cleanText(page.locator('.composer--hero .hint-touch')), 'Tap the arrow to ask');
  assert.equal(await page.locator('.sidebar.is-open').count(), 0);
  await assertNoHorizontalOverflow(page, 'mobile landing', ['.landing-scroll']);
  await page.screenshot({ path: shot('e2e-mobile-landing.png') });
  logStep('mobile landing shows the touch hint instead of keyboard keys and no horizontal overflow');

  // --- Mobile drawer ----------------------------------------------------------
  await page.locator('.mobile-menu-btn').click();
  await page.locator('.sidebar.is-open').waitFor({ state: 'visible' });
  const openDrawer = await page.locator('.sidebar').boundingBox();
  assert.ok(openDrawer && openDrawer.x >= -1 && openDrawer.width >= 260 && openDrawer.width <= 320, `unexpected drawer bounds: ${JSON.stringify(openDrawer)}`);
  assert.equal(await page.locator('.sidebar-close').isVisible(), true);
  assert.match(await cleanText(page.locator('.sidebar-empty')), /Your research briefs will be saved here/);
  await page.locator('.sidebar-close').click();
  await until(async () => (await page.locator('.sidebar.is-open').count()) === 0, { label: 'drawer to close' });
  // Reopen and close it by tapping the backdrop to the right of the drawer.
  await page.locator('.mobile-menu-btn').click();
  await page.locator('.sidebar.is-open').waitFor({ state: 'visible' });
  await page.mouse.click(370, 420);
  await until(async () => (await page.locator('.sidebar.is-open').count()) === 0, { label: 'drawer to close via backdrop' });
  logStep('mobile history drawer opens from the menu button and closes via button and backdrop');

  // --- Example question and mobile answer -------------------------------------
  const example = page.locator('.example-card').first();
  assert.equal(await cleanText(example), MOBILE_EXAMPLE);
  await example.click();
  await page.locator('.pending-card').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.composer--dock .stop-btn').isVisible(), true);
  await page.locator('.answer-card').waitFor({ state: 'visible' });
  assert.equal(await cleanText(page.locator('.message--user .user-bubble')), MOBILE_EXAMPLE);
  assert.equal(await page.locator('.pending-card').count(), 0);
  assert.equal(await page.locator('.composer--dock .hint-keys').isVisible(), false);
  assert.equal(await page.locator('.composer--dock .hint-touch').isVisible(), true);
  assert.equal(await cleanText(page.locator('.composer--dock .hint-touch')), 'Tap the arrow to ask');
  assert.equal(await page.locator('.answer-card .source-card').count(), 3);
  await assertAnswerAtTop(page, 'mobile answer');
  await assertNoHorizontalOverflow(page, 'mobile answer', ['.chat-scroll']);
  await page.screenshot({ path: shot('e2e-mobile-answer.png') });
  logStep('tapping an example streams an answer, restores the touch hint and keeps the answer at the top');

  // --- Mobile drawer with history --------------------------------------------
  await page.locator('.mobile-menu-btn').click();
  await page.locator('.sidebar.is-open').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.sidebar .history-row').count(), 1);
  assert.match(await cleanText(page.locator('.sidebar .history-title')), /^Does regular exercise lower blood pressure/);
  await page.screenshot({ path: shot('e2e-mobile-sidebar.png') });
  const mobileDrawer = await page.locator('.sidebar').boundingBox();
  assert.ok(mobileDrawer && mobileDrawer.x >= -1 && mobileDrawer.x + mobileDrawer.width <= 320, `drawer should fit the phone: ${JSON.stringify(mobileDrawer)}`);
  await page.locator('.sidebar .history-main').click();
  await until(async () => (await page.locator('.sidebar.is-open').count()) === 0, { label: 'drawer to close after selecting history' });
  await page.locator('.answer-card').waitFor({ state: 'visible' });
  logStep('saved brief appears in the mobile drawer and can be reopened');

  // --- Mobile method modal -----------------------------------------------------
  await page.locator('.topbar-link').click();
  const dialog = page.getByRole('dialog', { name: 'How MediCite works' });
  await dialog.waitFor({ state: 'visible' });
  const panel = await page.locator('.modal-panel').boundingBox();
  assert.ok(panel && panel.x >= -1 && panel.x + panel.width <= 391, `modal panel should fit the phone: ${JSON.stringify(panel)}`);
  assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden');
  await page.screenshot({ path: shot('e2e-mobile-method-modal.png') });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  logStep('method modal fits the mobile viewport, locks scrolling and closes with Escape');

  // --- Mobile reload -----------------------------------------------------------
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.answer-card').waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => window.localStorage.getItem('medicit.conversations.v1') !== null), true);
  await assertAnswerAtTop(page, 'mobile reloaded answer');
  await assertNoHorizontalOverflow(page, 'mobile reloaded answer', ['.chat-scroll']);
  assert.equal(await page.locator('.composer--dock .hint-touch').isVisible(), true);
  logStep('mobile reload restores the answer at its top from localStorage');

  assert.deepEqual(problems, [], `mobile browser errors:\n${problems.join('\n')}`);
  await context.close();
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate));
}

async function main() {
  const chromePath = findChrome();
  if (!chromePath) {
    throw new Error('Chrome was not found. Set CHROME_PATH to a Chrome or Edge executable and run again.');
  }

  const savedApiKey = config.apiKey;
  config.apiKey = 'e2e-test-key-never-sent-to-a-provider';
  const app = createApp({ runChatImpl: fakeRunChat });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  let browser;
  console.log(`MediCite E2E — ${base} (offline fake runChat, no Gemini or PubMed calls)`);

  try {
    browser = await chromium.launch({ executablePath: chromePath, headless: true });
    await runDesktop(browser, base);
    await runMobile(browser, base);
    console.log(`\nAll E2E checks passed. Screenshots are in ${screenshotsDir}`);
  } catch (error) {
    if (browser) {
      for (const [index, context] of browser.contexts().entries()) {
        const [page] = context.pages();
        if (page) {
          await page.screenshot({ path: shot(`e2e-failure-${index}.png`) }).catch(() => {});
        }
      }
    }
    console.error('\nE2E FAILED:', error);
    process.exitCode = 1;
  } finally {
    config.apiKey = savedApiKey;
    if (browser) await browser.close().catch(() => {});
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
  }
}

await main();
