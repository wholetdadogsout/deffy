const MODEL_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

const $ = (id) => document.getElementById(id);
const aiStatus = $('ai-status');
const downloadBtn = $('download');
const downloadProgress = $('download-progress');
const pageStatus = $('page-status');
const annotateBtn = $('annotate');
const openHtmlBtn = $('open-html');
const siteRow = $('site-row');
const siteToggle = $('site-toggle');
const autoToggle = $('auto');

let tab = null;
let pollTimer = 0;

function setText(node, text, tone = 'info') {
  node.textContent = text;
  node.dataset.tone = tone;
}

// --- On-device AI --------------------------------------------------------------
// Optional: this part runs only when popup.html has the "On-device AI" section.

async function checkModel() {
  if (!('LanguageModel' in globalThis)) {
    setText(aiStatus, 'Not available in this browser. Paper Explainer needs desktop Chrome 138 or newer.', 'error');
    return;
  }
  const availability = await LanguageModel.availability(MODEL_OPTIONS);
  if (availability === 'available') {
    setText(aiStatus, 'Ready. It runs on your computer and is free. Nothing is sent anywhere unless you ask: opening a citation that has no link looks its title up on Semantic Scholar, and "Watch a video" searches YouTube for the term.', 'success');
  } else if (availability === 'unavailable') {
    setText(aiStatus, 'This device doesn\'t meet Chrome\'s requirements for on-device AI (enough disk space, memory and a supported GPU or CPU). Details: chrome://on-device-internals', 'error');
  } else {
    setText(aiStatus, availability === 'downloading'
      ? 'Chrome is downloading the model. Click below to follow its progress.'
      : 'Chrome\'s on-device model needs a one-time download (several GB) before Paper Explainer can work.');
    downloadBtn.hidden = false;
  }
}

downloadBtn?.addEventListener('click', async () => {
  downloadBtn.disabled = true;
  downloadProgress.hidden = false;
  setText(aiStatus, 'Downloading… You can close this popup; Chrome keeps downloading.');
  try {
    const session = await LanguageModel.create({
      ...MODEL_OPTIONS,
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => {
          downloadProgress.value = e.loaded / (e.total || 1);
        });
      },
    });
    session.destroy();
    await chrome.runtime.sendMessage({ type: 'model-ready' });
    downloadBtn.hidden = true;
    downloadProgress.hidden = true;
    setText(aiStatus, 'Ready. Reload any paper you have open to find its key terms.', 'success');
  } catch (err) {
    console.error('Model download failed:', err);
    setText(aiStatus, `Download failed: ${err.message}`, 'error');
    downloadBtn.disabled = false;
  }
});

// --- This page --------------------------------------------------------------------

function matchesPattern(pattern, url) {
  const regex = new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return regex.test(url);
}

function builtInSite(url) {
  const scripts = chrome.runtime.getManifest().content_scripts ?? [];
  return scripts.some((script) => script.matches.some((pattern) => matchesPattern(pattern, url)));
}

function arxivId(url) {
  return /^https?:\/\/(?:www\.)?arxiv\.org\/pdf\/([^?#]+?)(?:\.pdf)?(?:[?#]|$)/.exec(url)?.[1] ?? null;
}

async function pageState() {
  try {
    return await chrome.tabs.sendMessage(tab.id, { type: 'pdx-status' });
  } catch {
    return null; // content script not on this page (yet)
  }
}

function showPageState(state) {
  if (!state) {
    setText(pageStatus, 'Not running on this page yet.');
    annotateBtn.hidden = false;
    return;
  }
  const tone = { error: 'error', done: 'success' }[state.status] ?? 'info';
  const text = {
    idle: 'Ready. Automatic term finding is off for this page.',
    searching: 'Looking for the abstract and introduction…',
  }[state.status] ?? state.message;
  setText(pageStatus, text, tone);
  annotateBtn.hidden = ['searching', 'running', 'done'].includes(state.status);
  annotateBtn.textContent = state.status === 'idle' ? 'Find key terms on this page' : 'Try again';

  clearTimeout(pollTimer);
  if (['searching', 'running'].includes(state.status)) {
    pollTimer = setTimeout(async () => showPageState(await pageState()), 1000);
  }
}

async function checkPage() {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url ?? '';

  if (!/^https?:/.test(url)) {
    setText(pageStatus, 'Open a paper\'s web page (for example on arXiv) to use Paper Explainer.');
    return;
  }

  const pdfId = arxivId(url);
  if (pdfId || /\.pdf(?:[?#]|$)/i.test(url)) {
    setText(pageStatus, 'This is a PDF. Chrome doesn\'t let extensions add to its PDF viewer, so open the paper\'s web (HTML) version instead.');
    if (pdfId) {
      openHtmlBtn.hidden = false;
      openHtmlBtn.addEventListener('click', async () => {
        await chrome.tabs.update(tab.id, { url: `https://arxiv.org/html/${pdfId}` });
        window.close();
      });
    }
    return;
  }

  const { protocol, hostname } = new URL(url);
  if (!builtInSite(url)) {
    const origin = `${protocol}//${hostname}/*`;
    $('site-name').textContent = hostname;
    siteToggle.checked = await chrome.permissions.contains({ origins: [origin] });
    siteRow.hidden = false;
    siteToggle.addEventListener('change', () => toggleSite(origin));
  }

  showPageState(await pageState());
}

annotateBtn.addEventListener('click', async () => {
  annotateBtn.disabled = true;
  try {
    if (!(await pageState())) {
      // The toolbar click gave us temporary access to this tab (activeTab).
      await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['content/content.css'] });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/content.js'] });
    }
    showPageState(await chrome.tabs.sendMessage(tab.id, { type: 'pdx-annotate' }));
  } catch (err) {
    console.error('Couldn\'t run on this page:', err);
    setText(pageStatus, 'Chrome doesn\'t allow extensions on this page.', 'error');
  } finally {
    annotateBtn.disabled = false;
  }
});

// permissions.request must run in the click, before any await. The service
// worker registers the content script once the permission is granted.
async function toggleSite(origin) {
  const wanted = siteToggle.checked;
  try {
    if (wanted) {
      siteToggle.checked = await chrome.permissions.request({ origins: [origin] });
    } else {
      await chrome.permissions.remove({ origins: [origin] });
    }
  } catch (err) {
    console.error('Permission change failed:', err);
    siteToggle.checked = !wanted;
  }
}

// --- Settings ---------------------------------------------------------------------

autoToggle.addEventListener('change', async () => {
  await chrome.storage.sync.set({ autoAnnotate: autoToggle.checked });
});

async function init() {
  const { autoAnnotate = true } = await chrome.storage.sync.get('autoAnnotate');
  autoToggle.checked = autoAnnotate;
  await Promise.all([
    aiStatus && checkModel().catch((err) => setText(aiStatus, `Couldn't check: ${err.message}`, 'error')),
    checkPage().catch((err) => setText(pageStatus, `Couldn't check this page: ${err.message}`, 'error')),
  ]);
}

init();
