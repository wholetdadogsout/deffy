// Runs Chrome's built-in on-device model (Prompt API) for the content script.
// Content scripts can't use the Prompt API on ordinary web pages, so pages
// send their requests here:
//   - runtime message { type: 'find-terms' }  -> glossary entries for a passage
//   - port named 'explain'                    -> streamed explanation of a selection

const MODEL_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

const TERMS_SYSTEM_PROMPT = `You help people read research papers outside their field.
From a passage of a paper, pick the specialized terms a reader from another field would need explained:
field-specific jargon, acronyms, named methods, theories, models, systems, metrics and datasets.
Good picks look like: "retrieval-augmented generation", "Bloom's taxonomy", "BERT", "metacognition", "F1 score".
Never pick ordinary words or general academic vocabulary, such as: comprehension, interpret, research, students,
approach, framework, performance, results, analysis, method, system, data, model, study, participants.
For each term, write a plain-English definition of one sentence (at most 30 words) that fits how the passage uses it.
If the passage itself defines the term, base your definition on that.
Copy each term exactly as it is written in the passage. Prefer the shortest form that still makes sense.
Skip author names and terms listed as already defined. It is fine to return fewer terms, or none.`;

// General academic words the model sometimes picks anyway.
const GENERIC_WORDS = new Set([
  'comprehension', 'interpret', 'interpretation', 'research', 'researchers', 'student', 'students',
  'approach', 'framework', 'performance', 'result', 'results', 'analysis', 'method', 'methods',
  'system', 'systems', 'data', 'model', 'models', 'study', 'studies', 'participants', 'paper',
  'evaluation', 'experiment', 'experiments', 'learning', 'reading', 'readers', 'tool', 'tools',
  'technique', 'techniques', 'algorithm', 'task', 'tasks', 'feature', 'features', 'user', 'users',
]);

const EXPLAIN_SYSTEM_PROMPT = `You explain passages from research papers to a curious reader who is not an expert in the field.
Be accurate and concrete. Start with a plain-language explanation of one or two sentences.
Then, only if it helps, add a short example or intuition. Define any jargon you use.
Keep the whole answer under 150 words. Use short paragraphs or a short bulleted list, no headings.
If the surrounding text doesn't give enough to be sure, give the most likely meaning and say that you're unsure.`;

const TERMS_SCHEMA = {
  type: 'object',
  properties: {
    terms: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'object',
        properties: {
          term: { type: 'string' },
          definition: { type: 'string' },
        },
        required: ['term', 'definition'],
        additionalProperties: false,
      },
    },
  },
  required: ['terms'],
  additionalProperties: false,
};

const MAX_TERMS_PER_PASSAGE = 6;

// YouTube search filter: type Video, duration 4–20 minutes (base64 of the
// filter YouTube's own search page puts in its "sp" parameter).
const YOUTUBE_VIDEOS_4_TO_20_MIN = 'EgQQARgD';

// Cached base sessions. This is only a cache: if the service worker restarts,
// the sessions are simply created again on the next request.
const baseSessions = new Map();

class NeedsDownloadError extends Error {
  constructor() {
    super('Chrome\'s on-device AI model isn\'t downloaded yet.');
    this.code = 'needs-download';
  }
}

class UnavailableError extends Error {
  constructor() {
    super('Chrome\'s on-device AI isn\'t available in this browser or on this device.');
    this.code = 'unavailable';
  }
}

async function getBaseSession(kind, systemPrompt) {
  if (!baseSessions.has(kind)) {
    const promise = (async () => {
      if (!('LanguageModel' in globalThis)) throw new UnavailableError();
      const availability = await LanguageModel.availability(MODEL_OPTIONS);
      if (availability === 'unavailable') throw new UnavailableError();
      // Starting a download needs a click, which the service worker never has.
      // The popup's "Download model" button does it instead.
      if (availability !== 'available') throw new NeedsDownloadError();
      return LanguageModel.create({
        ...MODEL_OPTIONS,
        initialPrompts: [{ role: 'system', content: systemPrompt }],
      });
    })();
    baseSessions.set(kind, promise);
    promise.catch(() => baseSessions.delete(kind));
  }
  return baseSessions.get(kind);
}

function errorPayload(err) {
  return { error: err?.message || String(err), code: err?.code || err?.name || 'error' };
}

// --- Glossary ---------------------------------------------------------------

function normalize(text) {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

function cleanTerms(rawTerms, passage, known) {
  const passageNorm = normalize(passage);
  const seen = new Set(known.map(normalize));
  const terms = [];

  for (const { term = '', definition = '' } of rawTerms) {
    const t = term.replace(/\s+/g, ' ').replace(/^["'“‘]+|["'”’.,;:]+$/g, '').trim();
    const d = definition.replace(/\s+/g, ' ').trim();
    const key = t.toLowerCase();
    if (t.length < 2 || t.length > 60 || t.split(' ').length > 6) continue;
    if (!d || seen.has(key) || GENERIC_WORDS.has(key)) continue;
    if (!passageNorm.includes(key)) continue; // must really be in the passage
    seen.add(key);
    terms.push({ term: t, definition: d });
    if (terms.length === MAX_TERMS_PER_PASSAGE) break;
  }
  return terms;
}

async function findTerms({ title, sectionName, passage, known = [] }) {
  const base = await getBaseSession('terms', TERMS_SYSTEM_PROMPT);
  const session = await base.clone();
  try {
    const prompt = [
      `Paper title: ${title || '(unknown)'}`,
      `Section: ${sectionName}`,
      `Already defined: ${known.length ? known.slice(-40).join('; ') : '(none)'}`,
      '',
      'Passage:',
      '"""',
      passage,
      '"""',
      '',
      `List up to ${MAX_TERMS_PER_PASSAGE} terms.`,
    ].join('\n');
    const raw = await session.prompt(prompt, { responseConstraint: TERMS_SCHEMA });
    return cleanTerms(JSON.parse(raw).terms ?? [], passage, known);
  } finally {
    session.destroy();
  }
}

// --- Video search ---------------------------------------------------------------
// Written only when "Watch a video" is clicked, so finding terms stays fast.

const VIDEO_SYSTEM_PROMPT = `You write YouTube search queries that find a beginner-friendly explainer video for a term from a research paper.
Write 3 to 7 words: spell out acronyms, add the field to tell the term apart from other meanings, and end with "explained".
For example: "attention mechanism neural networks explained", "smoothed particle hydrodynamics explained".`;

const VIDEO_SCHEMA = {
  type: 'object',
  properties: { query: { type: 'string' } },
  required: ['query'],
  additionalProperties: false,
};

// A short YouTube search for an explainer video, or "<term> explained" when the
// model's query is missing or odd.
function cleanVideoQuery(query, term) {
  const q = query.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
  const words = q.split(' ').length;
  if (!q || q.length > 80 || words < 2 || words > 10) return `${term} explained`;
  return /\bexplain/i.test(q) ? q : `${q} explained`; // explained, explanation, explainer…
}

async function videoQuery({ term, definition, title }) {
  try {
    const base = await getBaseSession('video', VIDEO_SYSTEM_PROMPT);
    const session = await base.clone();
    try {
      const raw = await session.prompt(
        `Paper title: ${title || '(unknown)'}\nTerm: ${term}\nMeaning in the paper: ${definition}`,
        { responseConstraint: VIDEO_SCHEMA, signal: AbortSignal.timeout(5000) },
      );
      return cleanVideoQuery(JSON.parse(raw).query ?? '', term);
    } finally {
      session.destroy();
    }
  } catch (err) {
    // Busy, slow or unavailable model: a plain search still works.
    console.warn('Video query failed:', err);
    return `${term} explained`;
  }
}

// --- Opening a cited paper -----------------------------------------------------
// References with a DOI, arXiv ID or link open directly. Otherwise the title is
// taken from the reference and looked up on Semantic Scholar's free API; if that
// fails, a Google Scholar search for it opens instead.

const TITLE_SYSTEM_PROMPT = `You read bibliography entries from research papers.
Return the title of the cited work exactly as it is written in the entry, without authors, venue, year or quotes.`;

const TITLE_SCHEMA = {
  type: 'object',
  properties: { title: { type: 'string' } },
  required: ['title'],
  additionalProperties: false,
};

const words = (text) => normalize(text).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);

function sameTitle(a, b) {
  const wordsA = new Set(words(a));
  const wordsB = words(b);
  if (!wordsA.size || !wordsB.length) return false;
  const shared = wordsB.filter((w) => wordsA.has(w)).length;
  return shared / Math.min(wordsA.size, wordsB.length) >= 0.75;
}

async function titleFromReference(reference) {
  const quoted = /[“"]([^”"]{8,300})[”"]/.exec(reference)?.[1];
  if (quoted) return quoted;
  try {
    const base = await getBaseSession('title', TITLE_SYSTEM_PROMPT);
    const session = await base.clone();
    try {
      const raw = await session.prompt(`Bibliography entry:\n${reference}`, {
        responseConstraint: TITLE_SCHEMA,
        signal: AbortSignal.timeout(6000),
      });
      const title = JSON.parse(raw).title?.trim() ?? '';
      // Only trust a title that is really in the entry.
      return title.length >= 8 && normalize(reference).includes(normalize(title)) ? title : '';
    } finally {
      session.destroy();
    }
  } catch (err) {
    console.warn('Title extraction failed:', err);
    return '';
  }
}

async function semanticScholarMatch(title) {
  const url = new URL('https://api.semanticscholar.org/graph/v1/paper/search/match');
  url.searchParams.set('query', title);
  url.searchParams.set('fields', 'title,url,externalIds');
  // The free API (no key) is shared by everyone: it sometimes answers 429 "too
  // many requests" or is slow. Retry once, and give up after a few seconds so
  // the click falls back to a Google Scholar search instead of hanging.
  let response;
  for (const delay of [0, 1000]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    response = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (response.status !== 429) break;
  }
  if (!response.ok) {
    if (response.status !== 404) console.warn(`Semantic Scholar answered ${response.status}`); // 404: no match
    return null;
  }
  const paper = (await response.json()).data?.[0];
  return paper && sameTitle(paper.title, title) ? paper : null;
}

async function resolveCitation({ reference, titleHint }) {
  const title = titleHint || await titleFromReference(reference);
  if (title) {
    try {
      const paper = await semanticScholarMatch(title);
      const { DOI, ArXiv } = paper?.externalIds ?? {};
      if (DOI) return `https://doi.org/${DOI}`;
      if (ArXiv) return `https://arxiv.org/abs/${ArXiv}`;
      if (paper?.url) return paper.url;
    } catch (err) {
      console.warn('Semantic Scholar lookup failed:', err.name === 'TimeoutError' ? 'timed out' : err);
    }
  }
  const query = title || reference.slice(0, 300);
  return `https://scholar.google.com/scholar?q=${encodeURIComponent(query)}`;
}

async function openNextTo(senderTab, url) {
  if (!/^https?:\/\//.test(url)) throw new Error('Not a web link.');
  await chrome.tabs.create({
    url,
    ...(senderTab ? { index: senderTab.index + 1, openerTabId: senderTab.id } : {}),
  });
  return { url };
}

// --- Messages from content scripts and the popup -----------------------------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'find-terms') {
    (async () => {
      try {
        sendResponse({ terms: await findTerms(message) });
      } catch (err) {
        console.error('find-terms failed:', err);
        sendResponse(errorPayload(err));
      }
    })();
    return true; // keep the channel open for the async response
  }

  if (message?.type === 'open-video') {
    (async () => {
      const query = await videoQuery(message);
      const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=${YOUTUBE_VIDEOS_4_TO_20_MIN}`;
      try {
        sendResponse(await openNextTo(sender.tab, url));
      } catch (err) {
        console.error('Opening YouTube failed:', err);
        sendResponse(errorPayload(err));
      }
    })();
    return true;
  }

  if (message?.type === 'open-url' || message?.type === 'open-citation') {
    (async () => {
      try {
        const url = message.type === 'open-url' ? message.url : await resolveCitation(message);
        sendResponse(await openNextTo(sender.tab, url));
      } catch (err) {
        console.error('Opening the citation failed:', err);
        sendResponse(errorPayload(err));
      }
    })();
    return true;
  }

  if (message?.type === 'model-ready') {
    // The popup finished downloading the model: forget cached failures.
    baseSessions.clear();
  }
  return false;
});

// --- "Always run on this site" ---------------------------------------------------
// The popup only asks for the site permission. Registering here means it still
// happens if the permission prompt closes the popup.

const siteScriptId = (origin) => `site:${origin}`;

// Origins the user turned on with "Always run on this site": granted origins
// that aren't built into the manifest.
async function userSiteOrigins() {
  const manifest = chrome.runtime.getManifest();
  const builtIn = new Set([
    ...(manifest.host_permissions ?? []),
    ...(manifest.content_scripts ?? []).flatMap((script) => script.matches),
  ]);
  const { origins = [] } = await chrome.permissions.getAll();
  return origins.filter((origin) => !builtIn.has(origin));
}

async function registerSiteScripts(origins) {
  const existing = new Set((await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id));
  for (const origin of origins) {
    const id = siteScriptId(origin);
    if (existing.has(id)) continue;
    try {
      await chrome.scripting.registerContentScripts([{
        id,
        matches: [origin],
        js: ['content/content.js'],
        css: ['content/content.css'],
        runAt: 'document_idle',
      }]);
    } catch (err) {
      console.error(`Couldn't register the content script for ${origin}:`, err);
    }
  }
}

// Chrome drops registered content scripts when the extension is updated or
// reloaded, but keeps the site permissions. Re-register from the permissions.
async function restoreSiteScripts() {
  try {
    await registerSiteScripts(await userSiteOrigins());
  } catch (err) {
    console.error('Couldn\'t restore "Always run on this site" scripts:', err);
  }
}

chrome.runtime.onInstalled.addListener(restoreSiteScripts);
chrome.runtime.onStartup.addListener(restoreSiteScripts);

chrome.permissions.onAdded.addListener(async ({ origins = [] }) => {
  await registerSiteScripts(origins);
});

chrome.permissions.onRemoved.addListener(async ({ origins = [] }) => {
  for (const origin of origins) {
    try {
      await chrome.scripting.unregisterContentScripts({ ids: [siteScriptId(origin)] });
    } catch {
      // wasn't registered
    }
  }
});

// --- Streamed explanations -----------------------------------------------------

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'explain') return;

  const controller = new AbortController();
  port.onDisconnect.addListener(() => controller.abort());

  port.onMessage.addListener(async ({ selection, context, title }) => {
    let session;
    try {
      const base = await getBaseSession('explain', EXPLAIN_SYSTEM_PROMPT);
      session = await base.clone({ signal: controller.signal });
      const prompt = [
        `Paper title: ${title || '(unknown)'}`,
        '',
        'Surrounding text from the paper:',
        '"""',
        context || '(none)',
        '"""',
        '',
        `Explain this selected text: "${selection}"`,
      ].join('\n');

      const stream = session.promptStreaming(prompt, { signal: controller.signal });
      for await (const chunk of stream) {
        port.postMessage({ type: 'chunk', text: chunk });
      }
      port.postMessage({ type: 'done' });
    } catch (err) {
      if (controller.signal.aborted) return; // the reader closed the card
      console.error('explain failed:', err);
      try {
        port.postMessage({ type: 'error', ...errorPayload(err) });
      } catch {
        // port already closed
      }
    } finally {
      session?.destroy();
    }
  });
});
