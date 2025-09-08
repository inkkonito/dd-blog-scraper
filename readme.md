# DataDome Blog Scraper & AI Reader

A two-part project:

1. **Scraper** (Playwright-based, your existing `scrape.mjs`): crawls `https://datadome.co/blog/`, opens each article, extracts metadata + content, and saves one **JSON file per article** into `./articles`.

2. **AI Reader App** (this repo): a local web app that:
   - Loads random articles from `./articles`
   - Shows a **Summary** (AI)
   - Renders the **Article**
   - Generates **3 review questions** (AI) under the article
   - Lets you **answer & grade** your answers (AI, semantic matching)
   - Keeps a **History** of what you’ve read
   - Uses **Poppins** typography and a DataDome-like theme

> All AI features are free and offline after first run (models are cached locally).

---

## Demo (What it looks like)

- Top: **Read a new article** button, **Seen** counter
- Left: **History** of previously read articles (click to re-open)
- Main:
  - **Summary card** (AI)
  - **Article card** (title, meta, link, content)
  - **Questions card** (AI-generated, with text box + “Check” button; shows correctness + expected answer)

---

## Project Structure

