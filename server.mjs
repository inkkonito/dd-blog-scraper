// server.mjs
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';

const PORT = process.env.PORT || 3000;
const ARTICLES_DIR = path.resolve('articles');
const PUBLIC_DIR = path.resolve('public');

const app = express();

// Serve static assets (logo, index.html, etc.)
app.use(express.static(PUBLIC_DIR));

/* ---------- Helpers ---------- */

async function listArticleFiles() {
  try {
    const names = await fs.readdir(ARTICLES_DIR);
    return names.filter(n => n.toLowerCase().endsWith('.json'));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

async function loadArticleById(id) {
  const safe = path.basename(id);
  const full = path.join(ARTICLES_DIR, safe);
  const raw = await fs.readFile(full, 'utf8');
  const data = JSON.parse(raw);
  return { id: safe, ...data };
}

/**
 * Post-process article text:
 * 1) Drop everything up to and including the first “X min” block (any number X).
 *    We look for a line that contains something like "6 min", then start *after* it.
 * 2) Stop at "Related posts" (case-insensitive) if present.
 */
function sliceReadableText(rawText = '') {
  let text = rawText;

  // 1) Find first occurrence of a standalone "[number] min" line and cut after it
  //    Matches: beginning or newline, optional spaces, digits, spaces, "min", then newline(s)
  const minsRe = /(^|\n)\s*\d+\s*min\s*\n+/i;
  const m = text.match(minsRe);
  if (m) {
    const idx = m.index + m[0].length;
    text = text.slice(idx);
  }

  // 2) Cut before "Related posts" if present (case-insensitive)
  const relIdx = text.search(/related\s+posts/i);
  if (relIdx !== -1) {
    text = text.slice(0, relIdx);
  }

  return text.trim();
}

/* ---------- API ---------- */

/**
 * GET /random?exclude=<comma,ids>
 * Returns a minimal payload with text only (post-processed).
 */
app.get('/random', async (req, res) => {
  try {
    const exclude = new Set(
      String(req.query.exclude || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
    );

    const files = await listArticleFiles();
    const pool = files.filter(f => !exclude.has(f));

    if (pool.length === 0) {
      return res.status(404).json({
        error: 'No more unseen articles',
        total: files.length,
        all: files,
      });
    }

    const pick = pool[Math.floor(Math.random() * pool.length)];
    const a = await loadArticleById(pick);

    const processedText = sliceReadableText(a.article?.text || '');

    res.json({
      id: a.id,
      title: a.title || 'Untitled',
      url: a.url || null,
      date: a.date || null,
      author: a.author || null,
      text: processedText,
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to load article' });
  }
});

/** Optional: fetch by id (text-only) */
app.get('/articles/:id', async (req, res) => {
  try {
    const a = await loadArticleById(req.params.id);
    const processedText = sliceReadableText(a.article?.text || '');
    res.json({
      id: a.id,
      title: a.title || 'Untitled',
      url: a.url || null,
      date: a.date || null,
      author: a.author || null,
      text: processedText,
    });
  } catch (e) {
    if (e.code === 'ENOENT') return res.status(404).json({ error: 'Not found' });
    console.error(e);
    res.status(500).json({ error: 'Failed to load article' });
  }
});

// Fallback single-page app
app.get('*', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`[app] listening on http://localhost:${PORT}`);
});
