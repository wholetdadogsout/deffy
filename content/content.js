// Deffy content script.
// 1. Finds the abstract and introduction, asks the on-device model (through the
//    service worker) for key terms and definitions, and turns each term into a
//    hover link that shows its definition.
// 2. Shows an explain button next to any text you select; clicking it streams an
//    AI explanation of the selection in a card.
// 3. Hovering a citation link previews the full reference; clicking the preview
//    opens the cited paper in a new tab.
// 4. Hovering an equation link previews the equation; clicking the preview
//    scrolls to where the equation appears.

(() => {
  if (globalThis.__paperExplainerLoaded) return;
  globalThis.__paperExplainerLoaded = true;

  // --- Settings ---------------------------------------------------------------

  const MIN_SECTION_WORDS = 30;
  const MAX_SECTION_WORDS = 4000;
  const ABSTRACT_MAX_WORDS = 450;
  const INTRO_CHUNK_WORDS = 350;
  const INTRO_MAX_CHUNKS = 5;
  const AUTO_SEARCH_SECONDS = 15; // pages that render late (IEEE, ScienceDirect…)
  const INTRO_WAIT_SECONDS = 30; // after the abstract is found, for a late introduction
  const PASSAGE_SECONDS_ESTIMATE = 15; // paces the loading bar: rough model time per passage
  const MANUAL_SEARCH_SECONDS = 3;
  const MAX_SELECTION_CHARS = 1500;
  const CONTEXT_CHARS = 1500;

  const ABSTRACT_SELECTORS = [
    '.ltx_abstract', // arXiv HTML, ar5iv
    'blockquote.abstract', // arXiv abstract page
    '[data-test-id="abstract-text"]', // Semantic Scholar
    '[role="doc-abstract"]',
    '#Abs1-content', // Springer, Nature
    'section[data-title="Abstract"]',
    '.abstract.author', // ScienceDirect
    '#abstract',
    'section#abstract',
    '.abstractSection', // ACM, Wiley
    '#eng-abstract', // PubMed
    '.abstract-text', // IEEE
    'section.abstract',
    'div.abstract',
    '#abstracts',
    'section[id^="abstract" i]',
    '[class*="abstract" i]',
  ];

  const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6, [role="heading"]';

  // Inside these, text is never turned into a term link.
  const SKIP_SELECTOR = [
    '.pdx-term', 'a', 'button', 'script', 'style', 'code', 'pre', 'sup', 'sub',
    'math', '.ltx_Math', '.MathJax', 'mjx-container', '.katex',
    'input', 'textarea', '[contenteditable=""]', '[contenteditable="true"]',
  ].join(', ');

  const EXCLUDED_BLOCKS = 'figure, table, figcaption, .ltx_figure, .ltx_table, nav, aside';

  // --- State --------------------------------------------------------------------

  const state = { status: 'idle', message: '', abstractFound: false, introFound: false };
  const glossary = new Map(); // lowercased term -> { term, definition, section, caseSensitive }
  const focusableTerms = new Set();
  let targetParagraphs = [];

  // --- Small helpers -------------------------------------------------------------

  const wordCount = (text) => (text.match(/\S+/g) || []).length;
  const squash = (text) => text.replace(/\s+/g, ' ').trim();
  const isVisible = (el) => el.getClientRects().length > 0;
  const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return 'the paper';
    }
  }

  function paperTitle() {
    const meta = document.querySelector('meta[name="citation_title"], meta[property="og:title"]');
    const h1 = document.querySelector('h1.ltx_title_document, h1');
    return squash(meta?.content || h1?.innerText || document.title || '');
  }

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'class') node.className = value;
      else if (key in node) node[key] = value;
      else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  }

  // --- Finding the abstract and introduction ---------------------------------------

  function headingLevel(heading) {
    const tag = /^H([1-6])$/.exec(heading.tagName);
    if (tag) return Number(tag[1]);
    return Number(heading.getAttribute('aria-level')) || 7;
  }

  function headingText(heading) {
    // "1 Introduction", "1Introduction" (arXiv HTML), "I. INTRODUCTION",
    // "IV Introduction" -> "introduction". Roman numerals need a separator so
    // the "I" of "Introduction" isn't taken for one.
    return squash(heading.innerText || heading.textContent || '')
      .replace(/^(?:\d+(?:\.\d+)*[.):]?\s*|[ivxlc]+[.):]\s*|[ivxlc]+\s+)/i, '')
      .replace(/\s*[.:]$/, '') // "Abstract." / "Abstract:"
      .toLowerCase();
  }

  function findHeading(test) {
    for (const heading of document.querySelectorAll(HEADING_SELECTOR)) {
      if (heading.closest('#pdx-root, nav, aside, header, footer') || !isVisible(heading)) continue;
      const text = headingText(heading);
      if (text.length < 40 && test(text)) return heading;
    }
    return null;
  }

  // The blocks that belong to a heading: its whole section when the heading
  // starts one, otherwise the following siblings up to the next heading.
  function contentAfterHeading(heading) {
    const level = headingLevel(heading);
    const parent = heading.parentElement;
    if (parent && parent !== document.body && parent.querySelector(HEADING_SELECTOR) === heading) {
      const laterPeer = [...parent.querySelectorAll(HEADING_SELECTOR)]
        .some((h) => h !== heading && headingLevel(h) <= level);
      // Only a real section if it holds text besides the heading. AIP (and other
      // Silverchair sites) wrap each heading alone in a div, with the section's
      // text in the next div; those fall through to the sibling walk below.
      const words = wordCount(parent.innerText);
      const ownText = words - wordCount(heading.innerText) >= MIN_SECTION_WORDS;
      if (!laterPeer && ownText && words <= MAX_SECTION_WORDS) return [parent];
    }

    let start = heading;
    while (start.parentElement && start.parentElement !== document.body
      && start.parentElement.children.length === 1) {
      start = start.parentElement;
    }

    const blocks = [];
    for (let node = start.nextElementSibling; node; node = node.nextElementSibling) {
      const isHeading = node.matches(HEADING_SELECTOR);
      const innerHeading = isHeading ? node : node.querySelector(HEADING_SELECTOR);
      if (innerHeading && headingLevel(innerHeading) <= level) break;
      blocks.push(node);
    }
    return blocks;
  }

  function findAbstractBlocks() {
    for (const selector of ABSTRACT_SELECTORS) {
      for (const node of document.querySelectorAll(selector)) {
        if (node.closest('#pdx-root') || !isVisible(node)) continue;
        const words = wordCount(node.innerText);
        if (words >= MIN_SECTION_WORDS && words <= 1500) return [node];
      }
    }
    const heading = findHeading((t) => t === 'abstract' || t === 'summary');
    return heading ? contentAfterHeading(heading) : [];
  }

  function findIntroBlocks() {
    const heading = findHeading((t) => t.startsWith('introduction'));
    return heading ? contentAfterHeading(heading) : [];
  }

  function paragraphsIn(blocks) {
    const found = [];
    for (const block of blocks) {
      if (block.matches(HEADING_SELECTOR) || block.closest(EXCLUDED_BLOCKS)) continue;
      const paragraphs = [...block.querySelectorAll('p')]
        .filter((p) => !p.closest(EXCLUDED_BLOCKS) && wordCount(p.innerText) >= 5);
      if (paragraphs.length) found.push(...paragraphs);
      else if (wordCount(block.innerText) >= 5) found.push(block);
    }
    // Drop anything nested inside another chosen block.
    return found.filter((p) => !found.some((other) => other !== p && other.contains(p)));
  }

  const totalWords = (list) => wordCount(list.map((p) => p.innerText).join(' '));

  function findIntro(abstract) {
    const intro = paragraphsIn(findIntroBlocks())
      .filter((p) => !abstract.some((a) => a.contains(p) || p.contains(a)));
    return totalWords(intro) >= MIN_SECTION_WORDS ? intro : [];
  }

  function findSections() {
    const abstract = paragraphsIn(findAbstractBlocks());
    return {
      abstract: totalWords(abstract) >= MIN_SECTION_WORDS ? abstract : [],
      intro: findIntro(abstract),
    };
  }

  async function waitForSections(seconds) {
    for (let i = 0; i <= seconds; i++) {
      const sections = findSections();
      if (sections.abstract.length || sections.intro.length) return sections;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return null;
  }

  function chunkWords(text, maxWords, maxChunks) {
    const words = text.split(/\s+/).filter(Boolean);
    const chunks = [];
    for (let i = 0; i < words.length && chunks.length < maxChunks; i += maxWords) {
      chunks.push(words.slice(i, i + maxWords).join(' '));
    }
    return chunks;
  }

  function buildPassages(sections) {
    const text = (list) => list.map((p) => squash(p.innerText)).join('\n\n');
    const passages = [];
    if (sections.abstract.length) {
      passages.push({ section: 'Abstract', text: chunkWords(text(sections.abstract), ABSTRACT_MAX_WORDS, 1)[0] });
    }
    for (const chunk of chunkWords(text(sections.intro), INTRO_CHUNK_WORDS, INTRO_MAX_CHUNKS)) {
      passages.push({ section: 'Introduction', text: chunk });
    }
    return passages;
  }

  // --- Turning terms into hover links ---------------------------------------------------

  function addTerms(terms, section) {
    const fresh = [];
    for (const { term, definition } of terms) {
      const key = term.toLowerCase();
      if (glossary.has(key)) continue;
      // "LLM", "BERT", "GPT-4": match exactly. "transformer": any case.
      const entry = { term, definition, section, caseSensitive: /[A-Z]/.test(term.slice(1)) };
      glossary.set(key, entry);
      fresh.push(entry);
    }
    if (fresh.length) linkTerms(fresh);
  }

  function linkTerms(entries, paragraphs = targetParagraphs) {
    if (!entries.length) return;
    const alternatives = entries
      .map((e) => e.term)
      .sort((a, b) => b.length - a.length) // longest first: "language model" before "model"
      .map((t) => escapeRegExp(t).replace(/\s+/g, '\\s+'));
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}])`, 'giu');

    for (const paragraph of paragraphs) {
      if (!paragraph.isConnected) continue;
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => (node.parentElement?.closest(SKIP_SELECTOR)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT),
      });
      const textNodes = [];
      while (walker.nextNode()) textNodes.push(walker.currentNode);
      for (const node of textNodes) wrapMatches(node, pattern);
    }
  }

  function wrapMatches(node, pattern) {
    const text = node.nodeValue;
    let fragment = null;
    let last = 0;
    pattern.lastIndex = 0;

    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const found = squash(match[0]);
      const key = found.toLowerCase();
      const entry = glossary.get(key);
      if (!entry || (entry.caseSensitive && found !== entry.term)) continue;

      fragment ??= document.createDocumentFragment();
      fragment.append(text.slice(last, match.index));
      const span = el('span', { class: 'pdx-term' }, match[0]);
      span.dataset.pdxTerm = key;
      if (!focusableTerms.has(key)) {
        // First occurrence of each term is reachable with Tab.
        span.tabIndex = 0;
        focusableTerms.add(key);
      }
      fragment.append(span);
      last = match.index + match[0].length;
    }

    if (fragment) {
      fragment.append(text.slice(last));
      node.replaceWith(fragment);
    }
  }

  // --- Talking to the service worker ------------------------------------------------------

  function friendlyError(response) {
    if (response.code === 'needs-download') {
      return 'Chrome\'s on-device AI isn\'t set up yet. Click the Deffy icon in the toolbar and choose Download model (one time).';
    }
    if (response.code === 'unavailable') {
      return 'Chrome\'s on-device AI isn\'t available in this browser or on this device.';
    }
    return `The AI couldn't finish: ${response.error}`;
  }

  async function sendToWorker(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (err) {
      // Usually "Extension context invalidated" after the extension was reloaded.
      return { error: err.message, code: 'disconnected' };
    }
  }

  // --- Annotating the paper --------------------------------------------------------------

  async function annotate({ manual = false } = {}) {
    if (['searching', 'running', 'done'].includes(state.status)) return;
    setState('searching', 'Looking for the abstract and introduction…');

    const sections = await waitForSections(manual ? MANUAL_SEARCH_SECONDS : AUTO_SEARCH_SECONDS);
    if (!sections) {
      setState('no-sections', 'No abstract or introduction found on this page. You can still select text to get an explanation.');
      if (manual) ui.showPill(state.message, { tone: 'info', autoHide: 6000 });
      return;
    }

    state.abstractFound = sections.abstract.length > 0;
    state.introFound = sections.intro.length > 0;
    targetParagraphs = [...sections.abstract, ...sections.intro];
    const queue = buildPassages(sections);
    const title = paperTitle();
    let failures = 0;
    let finished = 0;
    let banner = showLoadingBanner(sections);
    let waited = false;
    const introWaitEnds = Date.now() + INTRO_WAIT_SECONDS * 1000;
    const summary = () => {
      const count = glossary.size;
      const text = count
        ? `${count} key term${count === 1 ? '' : 's'} linked. Hover a dotted word to see its definition.`
        : 'No key terms found. You can still select text to get an explanation.';
      return failures ? `${text} (${failures} passage${failures === 1 ? '' : 's'} skipped)` : text;
    };

    // Some sites (AIP and other Silverchair journals behind a login) show the
    // full text a while after the abstract. Keep looking for the introduction.
    const lookForIntro = () => {
      if (state.introFound) return;
      const intro = findIntro(sections.abstract);
      if (!intro.length) return;
      state.introFound = true;
      targetParagraphs.push(...intro);
      linkTerms([...glossary.values()], intro); // terms already found in the abstract
      queue.push(...buildPassages({ abstract: [], intro }));
    };

    try {
      while (true) {
        lookForIntro();
        if (!queue.length) {
          if (state.introFound || Date.now() >= introWaitEnds) break;
          if (!waited) {
            // Report what the abstract gave, then keep watching quietly.
            waited = true;
            await banner?.finish();
            banner = null;
            ui.showPill(summary(), { tone: glossary.size ? 'success' : 'info', autoHide: 6000 });
          }
          setState('running', `${summary()} Watching for the introduction to load…`);
          await new Promise((resolve) => setTimeout(resolve, 1000));
          continue;
        }

        banner ??= showLoadingBanner(sections);
        const passage = queue.shift();
        finished++;
        const total = finished + queue.length;
        setState('running', `Finding key terms in the ${passage.section.toLowerCase()}… (${finished}/${total})`);
        banner.step(finished, total);

        const response = await sendToWorker({
          type: 'find-terms',
          title,
          sectionName: passage.section,
          passage: passage.text,
          known: [...glossary.values()].map((e) => e.term),
        });

        if (response?.error) {
          if (['needs-download', 'unavailable', 'disconnected'].includes(response.code)) {
            const message = response.code === 'disconnected'
              ? 'Deffy was updated. Reload the page to use it.'
              : friendlyError(response);
            setState('error', message);
            ui.showPill(message, { tone: 'error' });
            return;
          }
          console.warn('[Deffy] passage skipped:', response.error);
          failures++;
          continue;
        }
        addTerms(response?.terms ?? [], passage.section);
      }
    } finally {
      await banner?.finish();
    }

    setState('done', summary());
    // If we waited and no introduction came, the pill was already shown.
    if (!waited || state.introFound) {
      ui.showPill(state.message, { tone: glossary.size ? 'success' : 'info', autoHide: 6000 });
    }
  }

  // --- "Loading additional definitions" notice at the start of the paper ---------------------

  const BANNER_CSS = `
    :host { display: block; margin: 12px 0; color: inherit; 
    --accent: #6366f1; --accent-2: #ec4899;
      --bg: #ffffff; --text: #1f2937; --muted: #6b7280; --border: #e5e7eb; --quote: #eef2ff;
      --error: #b91c1c; --success: #047857;

      --blue: #B6D7F4;
      --yellow: #F4C135;
      --orange: #EE7223;
      --red: #6E1700;
      --brown: #715447;
      --black: #010101;
      --base: #e7eaf5;
      --purple-dark-2: #0e1525;
      --purple-dark-1: #26334f;
    }
    .banner {
      position: relative; overflow: hidden;
      display: flex; align-items: center; gap: 10px;
      padding: 10px 14px; border-radius: 10px;
      font: 500 14px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      color: var(--black);
      letter-spacing: normal; text-align: left;
      background: transparent;
      border: 2px solid var(--white);
    }
    /* Blue fill that grows left to right as passages finish. */
    .fill {
      position: absolute; inset: 0;
      background: var(--blue);
      transform-origin: left center;
      transform: scaleX(0);
    }
    .spinner, .label, .progress { position: relative; } /* above the fill */
    .progress { margin-left: auto; font-size: 12px; opacity: 0.7; white-space: nowrap; }
    .spinner {
      flex: none; width: 14px; height: 14px; border-radius: 50%;
      border: 2px solid rgb(113 84 71 / 0.3); border-top-color: var(--brown);
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 2.4s; } }
  `;

  // Where the banner goes: just above the "Abstract" heading (or "Introduction"
  // when there's no abstract), else above the section's container or first paragraph.
  function bannerAnchor(sections) {
    const isAbstract = sections.abstract.length > 0;
    const firstBlock = isAbstract ? sections.abstract[0] : sections.intro[0];
    const heading = isAbstract
      ? findHeading((t) => t === 'abstract' || t === 'summary')
      : findHeading((t) => t.startsWith('introduction'));
    if (heading && (heading.compareDocumentPosition(firstBlock) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      // Climb wrappers that hold only the heading (AIP puts each heading in its own div).
      let anchor = heading;
      while (anchor.parentElement && anchor.parentElement !== document.body
        && anchor.parentElement.children.length === 1) {
        anchor = anchor.parentElement;
      }
      return anchor;
    }
    return (isAbstract && firstBlock.closest(ABSTRACT_SELECTORS.join(', '))) || firstBlock;
  }

  // Shown right above the abstract while terms are being found.
  function showLoadingBanner(sections) {
    const host = el('div', { class: 'pdx-banner-host' });
    const shadow = host.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(BANNER_CSS);
    shadow.adoptedStyleSheets = [sheet];

    const progress = el('span', { class: 'progress' });
    const fill = el('div', { class: 'fill', 'aria-hidden': 'true' });
    shadow.append(el('div', { class: 'banner', role: 'status' },
      fill,
      el('span', { class: 'spinner', 'aria-hidden': 'true' }),
      el('span', { class: 'label' }, 'Loading additional definitions…'),
      progress));

    bannerAnchor(sections).before(host);

    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let shown = 0;
    let frame = 0;
    const started = performance.now();
    let expectedMs = PASSAGE_SECONDS_ESTIMATE * 1000; // set from the number of passages in step()

    const render = (fraction) => {
      shown = Math.max(shown, Math.min(fraction, 1)); // never moves backwards
      fill.style.transform = `scaleX(${shown})`;
    };

    // One logarithmic curve over the whole run: the bar fills a lot at first,
    // then less and less. x = ln(1 + 10t/T) / ln(11) goes 0 → 1 as the elapsed
    // time t reaches the estimate T; the bar is 85% × x, so 85% full at T.
    // If the run takes longer, it eases on toward 98% but never gets there;
    // finish() fills the rest.
    const curve = (elapsed) => {
      const x = Math.log1p((10 * elapsed) / expectedMs) / Math.log(11);
      if (x <= 1) return 0.85 * x;
      return 0.85 + 0.13 * (1 - 1 / (1 + 2 * (x - 1)));
    };
    const tick = (now) => {
      render(curve(Math.max(0, now - started))); // a frame can be stamped just before we started
      frame = requestAnimationFrame(tick);
    };

    return {
      host,
      // Passage `current` of `total` has started.
      step(current, total) {
        progress.textContent = `${current} of ${total}`;
        if (reducedMotion) {
          render((current - 1) / total); // no animation: one step per finished passage
          return;
        }
        // A late introduction adds passages: the estimate grows and the bar slows.
        expectedMs = total * PASSAGE_SECONDS_ESTIMATE * 1000;
        frame ||= requestAnimationFrame(tick);
      },
      // Fill the rest of the bar, then take the banner away.
      async finish() {
        cancelAnimationFrame(frame);
        frame = 0;
        if (!host.isConnected) return;
        if (!reducedMotion) fill.style.transition = 'transform 300ms ease-out';
        render(1);
        if (!reducedMotion) await new Promise((resolve) => setTimeout(resolve, 400));
        host.remove();
      },
    };
  }

  function setState(status, message) {
    state.status = status;
    state.message = message;
  }

  function publicState() {
    return { ...state, terms: glossary.size };
  }

  // --- On-page UI (shadow DOM, so page styles can't reach it) --------------------------------

  const UI_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .layer {
      --accent: #6366f1; --accent-2: #ec4899;
      --bg: #ffffff; --text: #1f2937; --muted: #6b7280; --border: #e5e7eb; --quote: #eef2ff;
      --error: #b91c1c; --success: #047857;
      font: 14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      color: var(--text);

      // 
      --base: #180028;
      --base: #e7eaf5;
      --blue: #B6D7F4;
      --yellow: #F4C135;
      --orange: #EE7223;
      --red: #6E1700;
      --brown: #715447;
      --black: #010101;
      --highlight: color-mix(in srgb, rgb(99 102 241) 14%, #ffffff);
      --font-dark: #010101;
      --font-light: #f9f6fb;
      --button: #b7c2e2;
      --purple-dark-1: #26334f;
      --purple-dark-2: #0e1525;
      
    }

    @media (prefers-color-scheme: dark) {
      .layer {
        --bg: #1f2433; --text: #f3f4f6; --muted: #9ca3af; --border: #374151; --quote: #2a2f45;
        --error: #fca5a5; --success: #6ee7b7;
      }
    }
    [hidden] { display: none !important; }

    .sel-btn {
      position: absolute; display: grid; place-items: center;
      width: 30px; height: 30px; padding: 0; border: 0; border-radius: 50%;
      color: #fff; background: linear-gradient(135deg, var(--blue), var(--purple-dark-1));
      box-shadow: 0 4px 14px rgb(0 0 0 / 0.25); cursor: pointer;
      animation: pop 0.15s ease-out;
    }
    .sel-btn:hover { filter: brightness(1.1); transform: scale(1.06); }
    .sel-btn svg { width: 17px; height: 17px; fill: currentColor; }

    .card {
      position: absolute; 
      width: min(360px, calc(100vw - 16px));
      background: var(--base); color: var(--font-dark);
      /* 14% indigo mixed into white: a solid colour, since a border can't stack layers */
      border: 1px solid var(--highlight); border-radius: 12px;
      box-shadow: 0 12px 32px rgb(0 0 0 / 0.22);
      animation: pop 0.15s ease-out;
    }
    .card-head {
      display: flex; align-items: center; gap: 8px;
      padding: 10px 12px 0;
    }
    .card-title { 
      color: var(--purple-dark-2);
      flex: 1; 
      margin: 0; 
      font-size: 14px; 
      font-weight: 700; 
    }

    .card-body { padding: 6px 12px 10px; }
    .card-body p { margin: 0 0 8px; }
    .card-body p:last-child, .card-body ul:last-child { margin-bottom: 0; }
    .card-body ul { margin: 0 0 8px; padding-left: 18px; }
    .card-body code { font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
    .card-foot {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 8px 12px; border-top: 1px solid var(--border);
      font-size: 11px; color: var(--muted);
    }
    .link-btn {
      padding: 4px 10px; border: 0; border-radius: 6px; cursor: pointer;
      font: 600 12px/1.4 inherit; color: var(--black);
      // background: linear-gradient(135deg, var(--accent), var(--accent-2));
      background: var(--button);
    }
    .link-btn:hover { filter: brightness(1.1); }
    .icon-btn {
      width: 26px; height: 26px; padding: 0; border: 0; border-radius: 6px;
      font-size: 18px; line-height: 1; color: var(--muted); background: transparent; cursor: pointer;
    }
    .icon-btn:hover { background: var(--quote); color: var(--text); }
    button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

    /* Term definition card */
    .hover {
      /* rgb(99 102 241 / 0.14) laid over white, so it stays opaque */
      // background: linear-gradient(rgb(99 102 241 / 0.14), rgb(99 102 241 / 0.14)), #ffffff;
    }
    .hover .card-body { padding: 10px 12px 4px; }
    .hover .card-foot { border-top: 0; justify-content: flex-start; padding-top: 4px; }

    .explain .card-body { max-height: min(360px, 50vh); overflow: auto; }
    .quote {
      margin: 8px 12px 0; padding: 6px 10px;
      border-left: 3px solid var(--accent); border-radius: 4px;
      background: var(--quote); color: var(--muted); font-size: 12px;
      display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
    }
    .thinking { color: var(--muted); font-style: italic; }
    .error { color: var(--error); }

    .preview { cursor: pointer; transition: border-color 0.15s; }
    .preview:hover { border-color: var(--accent); }
    .preview:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .preview.wide { width: min(560px, calc(100vw - 16px)); }
    .preview .card-body { max-height: 240px; overflow: auto; font-size: 13px; }
    .preview .go { color: var(--accent); font-weight: 600; white-space: nowrap; }
    .eq {
      overflow-x: auto; padding: 6px 0; text-align: center; font-size: 18px;
      scrollbar-width: thin; scrollbar-color: var(--border) transparent;
    }
    .eq-line { margin: 4px 0; white-space: nowrap; }
    .eq math { font-size: 1em; }
    .eq svg { max-width: 100%; height: auto; color: var(--text); }
    .eq img { max-width: 100%; height: auto; padding: 4px; border-radius: 4px; background: #fff; }
    .eq code { font-family: ui-monospace, Consolas, monospace; font-size: 13px; white-space: pre-wrap; }

    .pill {
      position: fixed; right: 16px; bottom: 16px; z-index: 1;
      display: flex; align-items: center; gap: 8px;
      max-width: min(380px, calc(100vw - 32px)); padding: 8px 8px 8px 14px;
      background: var(--bg); color: var(--text);
      border: 1px solid var(--border); border-radius: 999px;
      box-shadow: 0 8px 24px rgb(0 0 0 / 0.18); font-size: 12px;
    }
    .pill[data-tone="error"] { color: var(--error); border-radius: 12px; }
    .pill[data-tone="success"] { color: var(--success); }
    .spinner {
      flex: none; width: 12px; height: 12px; border-radius: 50%;
      border: 2px solid var(--border); border-top-color: var(--accent);
      animation: spin 0.8s linear infinite;
    }

    @keyframes pop { from { opacity: 0; transform: scale(0.96); } }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) {
      .sel-btn, .card { animation: none; }
      .spinner { animation-duration: 2.4s; }
    }
  `;

  const ui = (() => {
    const host = document.createElement('div');
    host.id = 'pdx-root';
    Object.assign(host.style, {
      position: 'absolute', top: '0', left: '0', width: '0', height: '0',
      overflow: 'visible', zIndex: '2147483647',
    });
    const shadow = host.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(UI_CSS);
    shadow.adoptedStyleSheets = [sheet];

    const layer = el('div', { class: 'layer' });
    shadow.append(layer);

    // Explain-selection button
    const selBtn = el('button', {
      class: 'sel-btn', type: 'button', hidden: true,
      title: 'Explain with AI', 'aria-label': 'Explain the selected text with AI',
    });
    selBtn.append(sparkleIcon());
    layer.append(selBtn);

    // Term definition card
    const hoverBody = el('div', { class: 'card-body' });
    const hoverExplain = el('button', { class: 'link-btn', type: 'button' }, 'Explain in context');
    const hoverVideo = el('button', { class: 'link-btn', type: 'button' }, 'Watch a video');
    const hoverCard = el('div', { class: 'card hover', role: 'tooltip', hidden: true },
      hoverBody,
      el('div', { class: 'card-foot' }, hoverExplain, hoverVideo)
    );
    layer.append(hoverCard);

    // Citation and equation preview card: the whole card is clickable
    const previewTitle = el('p', { class: 'card-title' });
    const previewBody = el('div', { class: 'card-body' });
    const previewHint = el('span', {});
    const previewAction = el('span', { class: 'go' });
    const previewCard = el('div', { class: 'card preview', role: 'link', tabIndex: 0, hidden: true },
      el('div', { class: 'card-head' }, previewTitle),
      previewBody,
      el('div', { class: 'card-foot' }, previewHint, previewAction));
    layer.append(previewCard);

    // Explanation card
    const explainQuote = el('div', { class: 'quote' });
    const explainBody = el('div', { class: 'card-body', 'aria-live': 'polite' });
    const explainStatus = el('span', {});
    const explainClose = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close explanation' }, '×');
    const explainCard = el('div', {
      class: 'card explain', role: 'dialog', 'aria-label': 'AI explanation', hidden: true,
    },
    el('div', { class: 'card-head' }, el('p', { class: 'card-title' }, 'AI explanation'), explainClose),
    explainQuote,
    explainBody,
    // el('div', { class: 'card-foot' }, explainStatus, el('span', {}, 'On-device AI'))
  );
    layer.append(explainCard);

    // Progress pill
    const pillText = el('span', {});
    const pillSpinner = el('span', { class: 'spinner', 'aria-hidden': 'true' });
    const pillClose = el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss' }, '×');
    const pill = el('div', { class: 'pill', role: 'status', hidden: true }, pillSpinner, pillText, pillClose);
    layer.append(pill);

    document.documentElement.append(host);

    return {
      host, selBtn, hoverCard, hoverBody, hoverExplain, hoverVideo,
      previewCard, previewTitle, previewBody, previewHint, previewAction,
      explainCard, explainQuote, explainBody, explainStatus, explainClose,
      pill, pillText, pillSpinner, pillClose,
      pillTimer: 0,
      showPill(text, { busy = false, tone = 'info', autoHide = 0 } = {}) {
        clearTimeout(this.pillTimer);
        pillText.textContent = text;
        pill.dataset.tone = tone;
        pillSpinner.hidden = !busy;
        pill.hidden = false;
        if (autoHide) this.pillTimer = setTimeout(() => { pill.hidden = true; }, autoHide);
      },
    };
  })();

  function sparkleIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of [
      'M10 2l2.1 5.9L18 10l-5.9 2.1L10 18l-2.1-5.9L2 10l5.9-2.1z',
      'M19 14l1 2.6 2.6 1-2.6 1L19 21.2l-1-2.6-2.6-1 2.6-1z',
    ]) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  ui.pillClose.addEventListener('click', () => { ui.pill.hidden = true; });

  // Positions a card or button next to a viewport rect, in page coordinates so
  // it scrolls with the text. Cards that don't fit below open upwards.
  function placeNear(node, rect, { gap = 8, expectedHeight } = {}) {
    node.hidden = false;
    const width = node.offsetWidth;
    const height = expectedHeight ?? node.offsetHeight;
    const viewportWidth = document.documentElement.clientWidth;
    const left = Math.min(Math.max(8, rect.left), viewportWidth - width - 8);
    const fitsBelow = rect.bottom + gap + height <= window.innerHeight;
    const fitsAbove = rect.top - gap - height >= 0;

    node.style.left = `${left + window.scrollX}px`;
    if (fitsBelow || !fitsAbove) {
      node.style.top = `${rect.bottom + gap + window.scrollY}px`;
      node.style.transform = '';
    } else {
      node.style.top = `${rect.top - gap + window.scrollY}px`;
      node.style.transform = 'translateY(-100%)';
    }
  }

  const fromOurUi = (event) => event.composedPath().includes(ui.host);

  // --- Citations: in-page links into the bibliography -------------------------------------------

  const BIB_SELECTOR = [
    '.ltx_bibliography', '[role="doc-bibliography"]', '#references', '#bibliography', '#Bib1',
    '.references', '.bibliography', '.ref-list', '.c-article-references', '#ref-list',
    '.citation-list', '.reference-list',
  ].join(', ');
  const ENTRY_SELECTOR = [
    '.ltx_bibitem', '[role="doc-biblioentry"]', '.c-article-references__item', '.bibliography-item',
    '.reference', '.ref', 'li', 'dd', 'p', 'tr',
  ].join(', ');
  // Publisher buttons inside references that aren't part of the citation.
  const JUNK_LINK_TEXT = /^(google scholar|crossref|pubmed|pubmed central|view in scopus|scopus|mathscinet|web of science|isi|medline|zbmath|cas|open in a new tab|view article|full text|↑|\^|↩)$/i;
  // Links in references that are searches or databases, not the paper.
  const JUNK_URL = /scholar\.google\.|google\.[a-z.]+\/search|scholar_lookup|scopus\.com|webofscience|webofknowledge|worldcat|mathscinet|zbmath|chemport|\/servlet\/linkout|ncbi\.nlm\.nih\.gov\/entrez/i;

  // The element an in-page link (href="#…") points to, or null.
  function inPageTarget(link) {
    const raw = link.getAttribute('href') || '';
    const samePage = raw.startsWith('#')
      || (link.origin === location.origin && link.pathname === location.pathname);
    if (!samePage || !link.hash || link.hash.length < 2) return null;
    let id;
    try {
      id = decodeURIComponent(link.hash.slice(1));
    } catch {
      return null;
    }
    const target = document.getElementById(id) || document.getElementsByName(id)[0];
    if (!target || target.contains(link) || target.closest('#pdx-root')) return null;
    return target;
  }

  function referenceEntry(target) {
    if (target.tagName === 'DT' && target.nextElementSibling?.tagName === 'DD') return target.nextElementSibling;
    const textLength = (node) => squash(node.innerText || '').length;
    const entry = target.closest(ENTRY_SELECTOR);
    if (entry && textLength(entry) >= 20 && textLength(entry) <= 3000) return entry;
    let node = target;
    while (node && node !== document.body && textLength(node) < 20) node = node.parentElement;
    return node && node !== document.body && textLength(node) <= 3000 ? node : null;
  }

  function referenceText(entry) {
    let text = entry.innerText;
    for (const button of entry.querySelectorAll('a, button')) {
      const label = button.innerText.trim();
      if (label && JUNK_LINK_TEXT.test(label)) text = text.replace(label, ' ');
    }
    return squash(text)
      .replace(/^(\[\d+[a-z]?\]|\d+\.)\s*/, '') // leading "[14]" or "14."
      .replace(/\s*[↑↩^]+\s*$/, '');
  }

  // Links to the paper itself, best first: DOI, arXiv, indexes, anything else.
  function paperLinks(entry, text) {
    const here = location.href.split('#')[0];
    const found = [];
    for (const a of entry.querySelectorAll('a[href]')) {
      const href = a.href;
      if (!/^https?:/.test(href) || href === here || href.startsWith(`${here}#`) || JUNK_URL.test(href)) continue;
      found.push(href);
    }
    const doi = /\b(10\.\d{4,9}\/[^\s"<>]+)/.exec(text)?.[1]?.replace(/[.,;)\]]+$/, '');
    if (doi) found.push(`https://doi.org/${doi}`);
    const arxiv = /arXiv[:\s]*(\d{4}\.\d{4,5})|arxiv\.org\/abs\/(\d{4}\.\d{4,5})/i.exec(text);
    if (arxiv) found.push(`https://arxiv.org/abs/${arxiv[1] || arxiv[2]}`);
    const url = /https?:\/\/[^\s"<>]+/.exec(text)?.[0]?.replace(/[.,;)\]]+$/, '');
    if (url && !JUNK_URL.test(url)) found.push(url);

    const rank = (u) => {
      if (/doi\.org\//.test(u)) return 0;
      if (/arxiv\.org\/(abs|pdf)\//.test(u)) return 1;
      if (/ncbi\.nlm\.nih\.gov|semanticscholar\.org\/paper|aclanthology\.org|openreview\.net/.test(u)) return 2;
      return 3;
    };
    return [...new Set(found)].sort((a, b) => rank(a) - rank(b));
  }

  // A good guess at the cited title, to look the paper up when it has no link.
  function titleHint(entry, text) {
    const blocks = entry.querySelectorAll('.ltx_bibblock'); // arXiv: authors, title, venue
    if (blocks.length >= 2) {
      const title = squash(blocks[1].innerText).replace(/[.,]\s*$/, '');
      if (title.length >= 8) return title;
    }
    const quoted = /[“"]([^”"]{8,300})[”"]/.exec(text)?.[1];
    return quoted ? quoted.replace(/[.,]\s*$/, '') : '';
  }

  function citationFrom(target, link) {
    const id = target.id || target.getAttribute('name') || '';
    const inBibliography = target.closest(BIB_SELECTOR);
    const referenceLikeId = /(bib|ref|cit)[\w.-]*\d|^(r|b|cr|c)\d+$/i.test(id);
    if (!inBibliography && !referenceLikeId) return null;
    const entry = referenceEntry(target);
    if (!entry) return null;
    const text = referenceText(entry);
    if (text.length < 20) return null;
    return {
      text,
      label: squash(link.innerText),
      links: paperLinks(entry, text),
      titleHint: titleHint(entry, text),
    };
  }

  // --- Equations: in-page links to a displayed equation ------------------------------------------

  const EQUATION_SELECTOR = [
    '.ltx_equation', '.ltx_equationgroup', '.ltx_eqn_table', '.disp-formula', '.display-formula',
    '.formula', '.equation', 'mjx-container[display="true"]', '.MathJax_Display', '.katex-display',
    'math[display="block"]',
  ].join(', ');

  // A copy of the equation that renders inside the card. MathML renders natively;
  // MathJax keeps a MathML copy for screen readers, which works too.
  function equationContent(block) {
    const rows = block.matches('tr') ? [block] : [...block.querySelectorAll('tr')];
    const groups = rows.filter((row) => row.querySelector('math'));
    if (groups.length || block.querySelector('math')) {
      const wrap = el('div', { class: 'eq' });
      for (const group of groups.length ? groups : [block]) {
        const line = el('div', { class: 'eq-line' });
        for (const math of group.querySelectorAll('math')) {
          const copy = math.cloneNode(true);
          copy.setAttribute('display', 'inline'); // keep aligned parts on one line
          line.append(copy);
        }
        wrap.append(line);
      }
      return wrap;
    }
    const svg = block.querySelector('svg');
    if (svg) return el('div', { class: 'eq' }, svg.cloneNode(true));
    const img = block.querySelector('img');
    if (img) return el('div', { class: 'eq' }, img.cloneNode(true));
    const tex = block.querySelector('[alttext]')?.getAttribute('alttext')
      || block.querySelector('annotation[encoding="application/x-tex"], script[type^="math/tex"]')?.textContent;
    if (tex) return el('div', { class: 'eq' }, el('code', {}, tex.trim()));
    const text = squash(block.innerText || '');
    return text ? el('div', { class: 'eq' }, text) : null;
  }

  function equationFrom(target, link) {
    let block = target.matches(EQUATION_SELECTOR) ? target : target.closest(EQUATION_SELECTOR);
    const id = target.id || '';
    if (!block && /(^|[.\-_])(e|eq|eqn|equation|disp|formula)[-_.]?\d/i.test(id)) block = target;
    if (!block) return null;
    // One equation of an aligned group (arXiv puts "S2.E3" on its rows, inside
    // a table that holds several equations): show just that one.
    if (target !== block && block.contains(target) && target.querySelector('math')) block = target;

    const content = equationContent(block);
    if (!content) return null;
    const numberEl = block.querySelector('.ltx_tag_equation, .ltx_tag, .disp-formula-label, .label, .mjx-label');
    const number = squash(numberEl?.innerText || link.innerText || '');
    const section = block.closest('section')?.querySelector(HEADING_SELECTOR);
    return {
      block,
      content,
      number: /^\(.*\)$/.test(number) ? number : `(${number})`,
      // "2Background" (arXiv) -> "§2 Background"
      section: section ? squash(section.innerText).replace(/^((?:\d+\.)*\d+)\.?\s*/, '§$1 ') : '',
    };
  }

  function goToEquation(equation) {
    hidePreview();
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    equation.block.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
    equation.block.classList.remove('pdx-flash');
    void equation.block.offsetWidth; // restart the highlight if it's already running
    equation.block.classList.add('pdx-flash');
    setTimeout(() => equation.block.classList.remove('pdx-flash'), 2000);
  }

  let openingCitation = false;

  async function openCitation(citation) {
    if (openingCitation) return;
    openingCitation = true;
    try {
      const direct = citation.links[0];
      if (!direct) ui.previewAction.textContent = 'Finding the paper…';
      const response = await sendToWorker(direct
        ? { type: 'open-url', url: direct }
        : { type: 'open-citation', reference: citation.text, titleHint: citation.titleHint });
      if (response?.error) {
        ui.previewAction.textContent = response.code === 'disconnected'
          ? 'Reload the page to use this'
          : 'Couldn\'t open it. Try again';
        return;
      }
      hidePreview();
    } finally {
      openingCitation = false;
    }
  }

  // --- Hover previews: term definitions, citations and equations --------------------------------

  let active = null; // { kind: 'term' | 'citation' | 'equation', el, data }
  let showTimer = 0;
  let hideTimer = 0;

  function hoverTargetOf(node) {
    const term = node?.closest?.('.pdx-term');
    if (term) {
      const entry = glossary.get(term.dataset.pdxTerm);
      return entry ? { kind: 'term', el: term, data: entry } : null;
    }
    const link = node?.closest?.('a[href]');
    if (!link || link.closest('#pdx-root')) return null;
    const target = inPageTarget(link);
    if (!target) return null;
    const citation = citationFrom(target, link);
    if (citation) return { kind: 'citation', el: link, data: citation };
    const equation = equationFrom(target, link);
    if (equation) return { kind: 'equation', el: link, data: equation };
    return null;
  }

  function showPreview(target) {
    hidePreview();
    active = target;
    const rect = target.el.getBoundingClientRect();

    if (target.kind === 'term') {
      target.el.classList.add('pdx-active');
      ui.hoverBody.textContent = target.data.definition;
      // Shift the card left by its border + text padding so the definition's
      // first letter lines up with the term's.
      const inset = parseFloat(getComputedStyle(ui.hoverCard).borderLeftWidth)
        + parseFloat(getComputedStyle(ui.hoverBody).paddingLeft);
      placeNear(ui.hoverCard, { top: rect.top, bottom: rect.bottom, left: rect.left - inset });
      return;
    }

    const card = ui.previewCard;
    if (target.kind === 'citation') {
      const { label, text, links } = target.data;
      card.classList.remove('wide');
      card.setAttribute('aria-label', 'Open the cited paper');
      ui.previewTitle.textContent = /^\[?\d+[a-z]?\]?$/.test(label) ? `Reference [${label.replace(/[[\]]/g, '')}]` : 'Reference';
      ui.previewBody.replaceChildren(el('p', {}, text));
      ui.previewHint.textContent = links.length
        ? `Opens ${hostOf(links[0])}`
        : 'Finds it via Semantic Scholar';
      ui.previewAction.textContent = 'Open paper ↗';
    } else {
      const { number, content, section, block } = target.data;
      const above = block.getBoundingClientRect().top < rect.top;
      card.classList.add('wide');
      card.setAttribute('aria-label', `Go to equation ${number}`);
      ui.previewTitle.textContent = `Equation ${number}`;
      ui.previewBody.replaceChildren(content.cloneNode(true));
      ui.previewHint.textContent = section ? `In ${section}` : '';
      ui.previewAction.textContent = `Go to equation ${above ? '↑' : '↓'}`;
    }
    placeNear(card, rect);
    if (target.kind === 'equation') fitEquation(card);
  }

  // Shrinks a wide equation to fit the card (down to a readable minimum; past
  // that it scrolls sideways).
  function fitEquation(card) {
    const eq = card.querySelector('.eq');
    if (!eq) return;
    eq.style.fontSize = '';
    const ratio = eq.clientWidth / eq.scrollWidth;
    if (ratio < 1) eq.style.fontSize = `${Math.max(11, Math.floor(18 * ratio))}px`;
  }

  function hidePreview() {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    ui.hoverCard.hidden = true;
    ui.previewCard.hidden = true;
    active?.el.classList.remove('pdx-active');
    active = null;
  }

  const scheduleHide = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hidePreview, 300);
  };

  function activatePreview() {
    if (active?.kind === 'citation') openCitation(active.data);
    else if (active?.kind === 'equation') goToEquation(active.data);
  }

  document.addEventListener('mouseover', (event) => {
    if (fromOurUi(event)) return;
    const target = hoverTargetOf(event.target);
    if (!target) return;
    clearTimeout(hideTimer);
    if (target.el === active?.el) return;
    clearTimeout(showTimer);
    showTimer = setTimeout(() => showPreview(target), 200);
  });

  document.addEventListener('mouseout', (event) => {
    const source = event.target.closest?.('.pdx-term, a[href]');
    if (!source || source.contains(event.relatedTarget)) return;
    clearTimeout(showTimer);
    if (active) scheduleHide();
  });

  document.addEventListener('focusin', (event) => {
    const target = hoverTargetOf(event.target);
    if (target) showPreview(target);
  });

  document.addEventListener('focusout', (event) => {
    if (active && event.target.closest?.('.pdx-term, a[href]')) scheduleHide();
  });

  document.addEventListener('click', (event) => {
    const span = event.target.closest?.('.pdx-term');
    if (span && !getSelection()?.toString()) {
      const target = hoverTargetOf(span);
      if (target) showPreview(target); // touch screens
    }
  });

  for (const card of [ui.hoverCard, ui.previewCard]) {
    card.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    card.addEventListener('mouseleave', scheduleHide);
  }

  ui.previewCard.addEventListener('click', activatePreview);
  ui.previewCard.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activatePreview();
    }
  });

  ui.hoverExplain.addEventListener('click', () => {
    if (active?.kind !== 'term') return;
    const { el: span, data: entry } = active;
    const rect = span.getBoundingClientRect();
    const context = contextAround(span, entry.term);
    hidePreview();
    openExplanation({ text: entry.term, context, rect });
  });

  // YouTube search for an explainer, in a new tab next to the paper. The service
  // worker asks the model for a query ("smoothed particle hydrodynamics
  // explained"), or uses "<term> explained" if the model takes over 5 seconds.
  ui.hoverVideo.addEventListener('click', async () => {
    if (active?.kind !== 'term') return;
    const { term, definition } = active.data;
    hidePreview();
    ui.showPill('Finding a video…', { busy: true });
    const response = await sendToWorker({ type: 'open-video', term, definition, title: document.title });
    if (response?.error) ui.showPill(`Couldn't open YouTube: ${response.error}`, { tone: 'error', autoHide: 6000 });
    else ui.pill.hidden = true;
  });

  // --- Explain the selection ---------------------------------------------------------------------

  let pendingSelection = null;

  function contextAround(node, text) {
    const block = node.closest('p, li, blockquote, .ltx_para, td, figcaption, section, article, div') || document.body;
    const full = squash(block.innerText || '');
    if (full.length <= CONTEXT_CHARS) return full;
    const at = Math.max(0, full.indexOf(squash(text).slice(0, 60)));
    const start = Math.max(0, at - CONTEXT_CHARS / 2);
    return full.slice(start, start + CONTEXT_CHARS);
  }

  function hideSelectionButton() {
    ui.selBtn.hidden = true;
    pendingSelection = null;
  }

  function updateSelectionButton() {
    const selection = getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return hideSelectionButton();

    const text = squash(selection.toString());
    if (text.length < 2 || text.length > MAX_SELECTION_CHARS) return hideSelectionButton();

    const range = selection.getRangeAt(0);
    const container = range.commonAncestorContainer;
    const element = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
    if (!element || element.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) {
      return hideSelectionButton();
    }

    const rects = range.getClientRects();
    const end = rects[rects.length - 1] || range.getBoundingClientRect();
    pendingSelection = { text, context: contextAround(element, text), rect: range.getBoundingClientRect() };

    ui.selBtn.hidden = false;
    const left = Math.min(end.right + 4, document.documentElement.clientWidth - 38);
    ui.selBtn.style.left = `${left + window.scrollX}px`;
    ui.selBtn.style.top = `${end.bottom + 4 + window.scrollY}px`;
  }

  document.addEventListener('mouseup', (event) => {
    if (fromOurUi(event)) return;
    setTimeout(updateSelectionButton, 0); // let the selection settle
  });

  document.addEventListener('keyup', (event) => {
    if (event.shiftKey || event.key === 'Shift') updateSelectionButton();
  });

  document.addEventListener('selectionchange', () => {
    if (!ui.selBtn.hidden && getSelection()?.isCollapsed) hideSelectionButton();
  });

  document.addEventListener('mousedown', (event) => {
    if (fromOurUi(event)) return;
    hideSelectionButton();
    if (!ui.explainCard.hidden) closeExplanation();
  });

  // Keep the selection when the button is pressed.
  ui.selBtn.addEventListener('pointerdown', (event) => event.preventDefault());
  ui.selBtn.addEventListener('mousedown', (event) => event.preventDefault());
  ui.selBtn.addEventListener('click', () => {
    if (!pendingSelection) return;
    const request = pendingSelection;
    hideSelectionButton();
    openExplanation(request);
  });

  // --- Explanation card ------------------------------------------------------------------------------

  let explainPort = null;

  function closeExplanation() {
    explainPort?.disconnect(); // stops generation in the service worker
    explainPort = null;
    ui.explainCard.hidden = true;
  }

  function openExplanation({ text, context, rect }) {
    closeExplanation();

    ui.explainQuote.textContent = text.length > 240 ? `${text.slice(0, 240)}…` : text;
    ui.explainBody.replaceChildren(el('p', { class: 'thinking' }, 'Thinking…'));
    ui.explainStatus.textContent = 'Writing…';
    // Full height once the answer is in: body (capped by CSS) + head, quote, foot.
    placeNear(ui.explainCard, rect, { expectedHeight: Math.min(360, window.innerHeight * 0.5) + 180 });
    ui.explainClose.focus({ preventScroll: true });

    let answer = '';
    let finished = false;
    const port = chrome.runtime.connect({ name: 'explain' });
    explainPort = port;

    port.onMessage.addListener((message) => {
      if (message.type === 'chunk') {
        answer += message.text;
        renderMarkdown(ui.explainBody, answer);
      } else if (message.type === 'done') {
        finished = true;
        ui.explainStatus.textContent = 'May be wrong: check against the paper.';
        port.disconnect();
      } else if (message.type === 'error') {
        finished = true;
        ui.explainBody.replaceChildren(el('p', { class: 'error' }, friendlyError(message)));
        ui.explainStatus.textContent = '';
        port.disconnect();
      }
    });

    port.onDisconnect.addListener(() => {
      if (finished || explainPort !== port) return;
      ui.explainBody.replaceChildren(el('p', { class: 'error' },
        'Lost the connection to Deffy. If you just updated it, reload the page.'));
      ui.explainStatus.textContent = '';
    });

    port.postMessage({ selection: text, context, title: paperTitle() });
  }

  ui.explainClose.addEventListener('click', closeExplanation);

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!ui.explainCard.hidden) closeExplanation();
    hidePreview();
    hideSelectionButton();
  });

  window.addEventListener('resize', hideSelectionButton);

  // Minimal, safe Markdown: paragraphs, bullet lists, **bold**, *italics*, `code`.
  function renderMarkdown(container, markdown) {
    container.replaceChildren();
    let list = null;
    let paragraph = null;

    for (const rawLine of markdown.split('\n')) {
      const line = rawLine.trim();
      if (!line) {
        list = null;
        paragraph = null;
        continue;
      }
      const bullet = /^(?:[*\-•]|\d+[.)])\s+(.*)$/.exec(line);
      if (bullet) {
        if (!list) {
          list = el('ul');
          container.append(list);
        }
        const item = el('li');
        appendInline(item, bullet[1]);
        list.append(item);
        paragraph = null;
        continue;
      }
      list = null;
      const heading = /^#{1,6}\s+(.*)$/.exec(line);
      if (heading) {
        const p = el('p');
        appendInline(p, `**${heading[1]}**`);
        container.append(p);
        paragraph = null;
        continue;
      }
      if (paragraph) paragraph.append(' ');
      else {
        paragraph = el('p');
        container.append(paragraph);
      }
      appendInline(paragraph, line);
    }
  }

  function appendInline(parent, text) {
    for (const part of text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/)) {
      if (!part) continue;
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        parent.append(el('strong', {}, part.slice(2, -2)));
      } else if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
        parent.append(el('em', {}, part.slice(1, -1)));
      } else if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
        parent.append(el('code', {}, part.slice(1, -1)));
      } else {
        parent.append(part);
      }
    }
  }

  // --- Messages from the popup, and auto-start ------------------------------------------------------

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'pdx-status') {
      sendResponse(publicState());
    } else if (message?.type === 'pdx-annotate') {
      if (['error', 'no-sections'].includes(state.status)) setState('idle', '');
      annotate({ manual: true });
      sendResponse(publicState());
    }
    return false;
  });

  (async () => {
    try {
      const { autoAnnotate = true } = await chrome.storage.sync.get('autoAnnotate');
      if (autoAnnotate) await annotate();
    } catch (err) {
      console.error('[Deffy] failed to start:', err);
    }
  })();
})();
