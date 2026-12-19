# Chrome Web Store Listing — Deffy

> Last Updated: 2026-12-19

Everything to paste into the Chrome Web Store Developer Dashboard
(https://chrome.google.com/webstore/devconsole), section by section.

## Before you submit

1. **Make the GitHub repo public** (github.com/wholetdadogsout/deffy → Settings →
   General → Danger Zone → Change visibility → Public), then commit and push this
   folder so `PRIVACY.md` is online. Open the privacy policy URL below in a
   private window to check it loads.
2. **Build the package:** `python store-assets/package.py` → `dist/deffy-v1.1.0.zip`.
3. **Register as a Chrome Web Store developer** (one-time US$5 fee) and verify
   the account's contact email.
4. Dashboard → **New item** → upload the ZIP, then fill in the tabs below.

## Store listing tab

**Name** (from manifest.json): Deffy

**Summary** (from manifest.json, 128/132 characters):
Hover previews for key terms, citations and equations in research papers, plus on-device AI explanations of any text you select.

**Description** (plain text — the store does not render Markdown; paste as is):

```
Deffy helps you understand research papers outside your field, right on the page you're reading.

WHAT IT DOES
• Key-term definitions: Deffy finds the jargon in a paper's abstract and introduction — methods, acronyms, metrics, theories — and underlines it. Hover any underlined term for a one-sentence, plain-English definition that fits how this paper uses it.
• Explain anything: select any sentence or passage and click the ✦ button for a short explanation in plain language.
• Explain in context: from any definition, get a fuller explanation of the term using the surrounding text.
• Watch a video: jump to YouTube explainer videos (4–20 minutes) about a term.
• Citation previews: hover a citation like [13] to see the full reference; click to open the cited paper.
• Equation previews: hover a reference like "Eq. (3)" to see the equation; click to jump to it.

HOW TO USE IT
1. Open a paper's web page, for example on arXiv, ACM, Nature, Springer, ScienceDirect, PubMed Central, IEEE, PLOS, bioRxiv or ACL Anthology.
2. Deffy finds the key terms automatically; a bar above the abstract shows its progress.
3. Hover underlined terms, citations and equation references, or select text and click ✦.
On other sites, open Deffy's menu and click "Find key terms on this page", or switch on "Always run on this site".

PRIVATE BY DESIGN
Deffy uses the AI model built into Chrome, so the paper you're reading is processed on your own computer, not sent to an AI service. There are no accounts, no analytics and no ads. Something leaves your computer only when you click: a citation's title is looked up on Semantic Scholar to find the paper, and "Watch a video" opens a YouTube search.

REQUIREMENTS
Desktop Chrome 138 or newer on Windows, macOS or Linux, on a computer that can run Chrome's built-in AI: about 22 GB of free disk space, and either a graphics card with more than 4 GB of memory or 16 GB of RAM with 4 or more CPU cores. The first time, Deffy's menu lets you download Chrome's AI model (a few GB, one time). Deffy works on papers' web (HTML) pages, not inside PDFs.

Free and open source: https://github.com/wholetdadogsout/deffy
Questions or problems: https://github.com/wholetdadogsout/deffy/issues
```

**Category:** Education (under Productivity)

**Language:** English

## Graphics

| Asset | Dimensions | Status | File |
|-------|-----------|--------|------|
| Store icon | 128×128 PNG | ✅ Ready | `icons/icon-128.png` |
| Screenshot 1 | 1280×800 | ✅ Ready | `store-assets/screenshot-1-definition.png` |
| Screenshot 2 | 1280×800 | ✅ Ready | `store-assets/screenshot-2-explain.png` |
| Screenshot 3 | 1280×800 | ✅ Ready | `store-assets/screenshot-3-citation.png` |
| Screenshot 4 | 1280×800 | ✅ Ready | `store-assets/screenshot-4-loading.png` |
| Small promo tile | 440×280 | ✅ Ready | `store-assets/promo-tile-440x280.png` |
| Marquee promo tile | 1400×560 | ⬜ Optional, not made | |

Screenshots, in upload order:
1. Hovering "attention mechanism" in the abstract of *Attention Is All You Need*: the definition card with "Explain in context" and "Watch a video".
2. A selected sentence in the introduction with its AI explanation (page in dark theme).
3. Hovering citation [13]: the full reference, with "Open paper".
4. The "Loading additional definitions…" bar above the abstract.

Icons and the promo tile are drawn by `store-assets/make_icons.py`.

## Privacy practices tab

**Single purpose:**
Helps people understand research papers they read on the web, by adding definitions of key terms, previews of citations and equations, and explanations of selected text.

**Permission justifications:**

| Permission | Justification |
|------------|---------------|
| `activeTab` | When the user clicks "Find key terms on this page" in Deffy's menu on a site that isn't in its built-in list of paper sites, Deffy needs temporary access to that one tab to read the paper and add definitions to it. |
| `scripting` | Adds Deffy's definitions and previews to a page: once to the current tab when the user clicks "Find key terms on this page", and on every visit to a site the user has chosen with "Always run on this site". |
| `storage` | Saves the user's one setting: whether to find key terms automatically when a paper opens. |
| Host permission `https://api.semanticscholar.org/*` | When the user clicks a citation that has no direct link, Deffy looks up the cited paper's title on Semantic Scholar to open the right paper. |
| Optional host permissions `https://*/*`, `http://*/*` | Never requested at install. Requested for a single site (e.g. `https://journals.example.org/*`) only when the user switches on "Always run on this site" for it, so Deffy can work on journals beyond its built-in list. The user can switch it off at any time from the menu. |
| Content scripts on paper sites (arXiv, ACM, Nature, Springer, etc.) | To find the abstract and introduction on paper pages and add hover definitions, citation previews and equation previews. Limited to the listed publishers' sites (on most, only their paper or article pages); on pages with no paper, Deffy finds nothing and does nothing. |

**Remote code:** No, I am not using remote code. (All code is in the package.)

**Data usage — what the extension collects:**

| Data type | Collected? | Notes |
|-----------|-----------|-------|
| Personally identifiable information | No | |
| Health information | No | |
| Financial and payment information | No | |
| Authentication information | No | |
| Personal communications | No | |
| Location | No | |
| Web history | No | |
| User activity | No | |
| Website content | **Yes** | Page text is read to find terms and write explanations, processed on the device. Only when the user clicks a citation is the cited paper's title sent to Semantic Scholar, to find that paper. |

Certify all three:
- ☑ I do not sell or transfer user data to third parties, outside of the approved use cases
- ☑ I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- ☑ I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:**
https://github.com/wholetdadogsout/deffy/blob/main/PRIVACY.md
(works once the repo is public and `PRIVACY.md` is pushed)

## Distribution tab

**Visibility:** Public
**Regions:** All regions
**Pricing:** Free

## Test instructions (for the review team)

```
1. Open https://ar5iv.labs.arxiv.org/html/1706.03762 (or https://arxiv.org/abs/1706.03762).
2. If Chrome's on-device AI model isn't downloaded on the test machine, click the Deffy toolbar icon and click "Download model (one time)", then reload the page. The model needs a computer that meets Chrome's built-in AI hardware requirements (about 22 GB free disk; a GPU with over 4 GB of memory, or 16 GB RAM and 4+ CPU cores).
3. Wait 20–60 seconds while the bar above the abstract fills. Key terms in the abstract and introduction become underlined.
4. Hover an underlined term to see its definition. Select any sentence and click the ✦ button for an explanation.
5. Hover a citation such as [13] to see the reference; hover a reference to an equation to see the equation.
No account or login is needed.
```

## Developer info

**Publisher name:** wholetdadogsout (or your preferred display name)
**Contact email:** the email on your developer account — it is shown publicly on the listing.
**Support URL:** https://github.com/wholetdadogsout/deffy/issues
**Homepage URL:** https://github.com/wholetdadogsout/deffy

## Version history

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.1.0 | 2026-12-19 | First store release: key-term definitions, selection explanations, "Explain in context", "Watch a video", citation and equation previews, loading bar, per-site "Always run on this site". | Draft |

For each update: bump `version` in manifest.json, rebuild the ZIP, add a row here.

## Review notes

### Known issues / limitations
- Needs Chrome's built-in AI (Gemini Nano). Computers that don't meet the hardware requirements see "This device doesn't meet Chrome's requirements…" in the menu, and nothing is underlined.
- Works on papers' HTML pages, not PDFs. For arXiv PDFs the menu offers "Open the HTML version".
- Finding terms takes roughly 15–30 seconds per part of the paper, depending on the computer.
- Reviewers may flag the optional `https://*/*` host permission. It is optional, requested one site at a time and only on the user's click; the justification above says so.

### Rejection history
None yet.
