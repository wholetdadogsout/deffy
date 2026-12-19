# Deffy

**Understand any research paper as you read it.**

Deffy is a Chrome extension for reading papers outside your field. It finds the
jargon in a paper's abstract and introduction and explains it right on the page,
using the AI model built into Chrome, so the paper never leaves your computer.

![Hovering "attention mechanism" shows a one-sentence definition](store-assets/screenshot-1-definition.png)

## Features

- **Key-term definitions:** key terms in the abstract and introduction are
  underlined. Hover one for a plain-English definition that fits how this paper
  uses it.
- **Explain anything:** select any text and click the ✦ button for a short
  explanation.
- **Explain in context:** from a definition, get a fuller explanation of the term
  using the surrounding text.
- **Watch a video:** open YouTube explainer videos (4–20 minutes) about a term.
- **Citation previews:** hover a citation like [13] to see the full reference;
  click to open the cited paper.
- **Equation previews:** hover a reference like "Eq. (3)" to see the equation;
  click to jump to it.

| Explain a selection | Citation preview |
|---|---|
| ![AI explanation of a selected sentence](store-assets/screenshot-2-explain.png) | ![Preview of citation 13](store-assets/screenshot-3-citation.png) |

## Requirements

- Desktop Chrome 138 or newer (Windows, macOS or Linux).
- A computer that can run Chrome's built-in AI (Gemini Nano): roughly 22 GB of
  free disk space, and a GPU with more than 4 GB of memory or 16 GB of RAM with 4+
  CPU cores. Check Chrome's built-in AI documentation for the current
  requirements.
- The paper's web (HTML) page. Deffy can't add to PDFs; for arXiv PDFs, its menu
  offers to open the HTML version.

## Install from source

1. Download this repository (**Code → Download ZIP**, then unzip) or clone it.
2. Open `chrome://extensions` and switch on **Developer mode** (top right).
3. Click **Load unpacked** and choose the folder that contains `manifest.json`.
4. Click the Deffy icon in the toolbar. If Chrome's AI model isn't downloaded
   yet, click **Download model (one time)**.

## Using it

1. Open a paper, for example https://arxiv.org/abs/1706.03762.
2. On built-in sites, Deffy starts automatically. A bar above the abstract shows
   its progress, and terms are underlined as they're found.
3. Hover underlined terms, citations and equation references, or select text and
   click ✦.

Built-in sites: arXiv, ar5iv, Semantic Scholar, ACM Digital Library,
ScienceDirect, Nature, Springer, PubMed Central, PubMed, IEEE Xplore,
OpenReview, bioRxiv, medRxiv, PLOS, AIP, Wiley, Science, ACL Anthology,
Frontiers and MDPI.

On any other site, open Deffy's menu and click **Find key terms on this page**,
or switch on **Always run on this site**.

## Privacy

Deffy has no servers, accounts, analytics or ads. The page is read and explained
on your computer. Something is sent only when you click: a citation's title to
Semantic Scholar to find the paper, or a search to YouTube for "Watch a video".
See [PRIVACY.md](PRIVACY.md).

## Project structure

```
manifest.json         Extension manifest (Manifest V3)
background.js         Service worker: runs the on-device model, opens citations and videos
content/content.js    On the paper: finds sections, underlines terms, cards, previews
content/content.css   Styles for underlined terms on the page
popup/                The toolbar menu
icons/                Extension icons
store-assets/         Store screenshots, promo tile, and the scripts below
```

## Development

- After editing, click the reload button on Deffy's card in `chrome://extensions`,
  then reload the paper's tab.
- `python store-assets/make_icons.py` redraws the icons and promo tile (needs
  Pillow, and Windows for the Segoe UI font).
- `python store-assets/package.py` builds `dist/deffy-v<version>.zip` for the
  Chrome Web Store.
- [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md) has the store listing text and
  submission checklist.

## Feedback

Found a bug or a paper site where Deffy doesn't work? Open an issue:
https://github.com/wholetdadogsout/deffy/issues
