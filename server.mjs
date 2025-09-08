import express from 'express';
import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import process from 'node:process';
import url from 'node:url';

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const ARTICLES_DIR = path.resolve(__dirname, 'articles');
const VERBOSE = process.env.VERBOSE === '1';

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

/* ------------------------- helpers: text handling ------------------------- */

function stripHtmlLight(s = '') {
  // Convert common HTML block boundaries to line breaks, then strip tags
  return String(s)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<\/(p|div|section|article|li|ul|ol|h[1-6])>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/&nbsp;/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\r/g, '');
}

function stripMarkdownLight(s = '') {
  return String(s)
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/^>{1,}\s?/gm, '')
    .replace(/^(-|\*|\+)\s+/gm, '• ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\r/g, '');
}

/**
 * Deeply search for the best text candidate inside a JSON article.
 * Prefers known keys, but will accept the longest substantial string.
 */
function deepCoalesceText(obj, hint = 'root') {
  const PREFERRED_KEYS = [
    'text','body','content','mainText','article','plain','extracted','description','markdown','html',
    'cleanText','post','entry','rendered','contentText','data'
  ];

  let best = { text: '', key: null, score: 0 };

  function consider(value, keyPath) {
    if (typeof value !== 'string') return;
    const t = value.trim();
    if (!t) return;
    const len = t.length;
    let bonus = 0;
    const lastKey = (keyPath[keyPath.length - 1] || '').toLowerCase();
    const idx = PREFERRED_KEYS.indexOf(lastKey);
    if (idx !== -1) bonus = (PREFERRED_KEYS.length - idx) * 50;
    const score = len + bonus;
    if (score > best.score) best = { text: t, key: keyPath.join('.'), score };
  }

  function walk(node, pathKeys = []) {
    if (node == null) return;

    if (typeof node === 'string') {
      consider(node, pathKeys);
      return;
    }
    if (Array.isArray(node)) {
      const strParts = node.map(x => (typeof x === 'string' ? x : '')).filter(Boolean);
      if (strParts.length) consider(strParts.join('\n\n'), pathKeys);
      node.forEach((v, i) => walk(v, pathKeys.concat(String(i))));
      return;
    }
    if (typeof node === 'object') {
      // Prefer known keys first
      for (const k of PREFERRED_KEYS) {
        if (k in node) walk(node[k], pathKeys.concat(k));
      }
      // Then the rest
      for (const [k, v] of Object.entries(node)) {
        if (PREFERRED_KEYS.includes(k)) continue;
        walk(v, pathKeys.concat(k));
      }
      return;
    }
  }

  walk(obj, [hint]);
  return best; // { text, key, score }
}

/**
 * Normalize text:
 *  - deep search to find body
 *  - light HTML/MD stripping
 *  - collapse excess whitespace
 *  - safe cutting after "\nX min\n" and before "Related posts"
 */
function normalizeText(article) {
  const found = deepCoalesceText(article);
  let raw = found.text || '';

  if (VERBOSE) console.log('[extract] key:', found.key, 'len:', raw.length);

  const looksHtml = /<[^>]+>/.test(raw);
  let text = looksHtml ? stripHtmlLight(raw) : stripMarkdownLight(raw);

  // collapse spaces + very long blank runs
  text = text
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n');

  // Safe "X min" cut
  let cut = text;
  const minMatch = cut.match(/\n\s*\d+\s*min\s*\n/i);
  if (minMatch) {
    const idx = cut.indexOf(minMatch[0]);
    if (idx !== -1) {
      const sliced = cut.slice(idx + minMatch[0].length).trim();
      if (sliced.length > 300) cut = sliced;
    }
  }

  // Safe "Related posts" cut
  const relIdx = cut.search(/Related\s+posts/i);
  if (relIdx !== -1 && relIdx > 600) {
    cut = cut.slice(0, relIdx).trim();
  }

  // Final compaction: trim each line, drop empties, join as paras
  cut = cut
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .join('\n\n');

  return cut;
}

function pickRandom(arr, excludeIds = new Set()) {
  const pool = arr.filter(a => !excludeIds.has(a.id));
  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

/* ----------------------- lightweight "AI" (local) ----------------------- */

function makeSummary(text, title) {
  if (!text) return '—';
  const sentences = text.split(/(?<=\.)\s+/).filter(Boolean);
  const first = sentences.slice(0, 2).join(' ');
  const tail = sentences.slice(-1)[0] || '';
  const base = (first || title || '').trim();
  return (base + (tail ? ' ' + tail : '')).slice(0, 480);
}

function makeQuestions(text, title) {
  const lines = text.split(/\n+/).filter(l => l.trim().length > 40);
  const sample = (arr, n) => {
    const tmp = [...arr], out = [];
    while (tmp.length && out.length < n) out.push(tmp.splice(Math.floor(Math.random()*tmp.length), 1)[0]);
    return out;
  };
  const picked = sample(lines, 3);
  const baseTitle = title || 'the article';
  const qs = [
    `What main problem does "${baseTitle}" address, in your own words?`,
    `Which approach or solution in "${baseTitle}" seems most effective, and why?`,
    `List two practical takeaways from "${baseTitle}" you could apply immediately.`
  ];
  const answers = picked.length
    ? picked
    : [text.slice(0, 200), text.slice(200, 400), text.slice(400, 600)].map(s => s.trim()).filter(Boolean);

  return qs.map((q, i) => ({ question: q, answer: (answers[i] || answers[0] || '').slice(0, 600) }));
}

function gradeAnswer(user, ref) {
  const norm = s => (s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  const a = new Set(norm(user));
  const b = new Set(norm(ref));
  if (!a.size || !b.size) return { grade: 'D' };

  let common = 0; a.forEach(t => { if (b.has(t)) common++; });
  const recall = common / b.size;
  const prec = common / a.size;
  const f1 = (prec + recall) ? (2 * prec * recall) / (prec + recall) : 0;

  let grade = 'D';
  if (f1 >= 0.75) grade = 'Star';
  else if (f1 >= 0.55) grade = 'A';
  else if (f1 >= 0.40) grade = 'B';
  else if (f1 >= 0.25) grade = 'C';
  return { grade };
}

/* --------------------------------- I/O ---------------------------------- */

async function readAllArticles() {
  let files = [];
  try {
    files = await fs.readdir(ARTICLES_DIR);
  } catch {
    await fs.mkdir(ARTICLES_DIR, { recursive: true });
    files = [];
  }

  const jsonFiles = files.filter(f => f.toLowerCase().endsWith('.json'));
  const mdFiles = files.filter(f => f.toLowerCase().endsWith('.md'));
  const out = [];

  // JSON
  for (const f of jsonFiles) {
    try {
      const raw = await fs.readFile(path.join(ARTICLES_DIR, f), 'utf8');
      const obj = JSON.parse(raw);
      const id = obj.id || crypto.createHash('md5').update(obj.url || f).digest('hex');
      out.push({ ...obj, id });
    } catch {}
  }

  // Markdown fallback
  for (const f of mdFiles) {
    try {
      const raw = await fs.readFile(path.join(ARTICLES_DIR, f), 'utf8');
      const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n/);
      let meta = {}, body = raw;
      if (fmMatch) {
        body = raw.slice(fmMatch[0].length);
        fmMatch[1].split('\n').forEach(line => {
          const m = line.match(/^(\w+):\s*(.*)$/);
          if (m) {
            const k = m[1]; let v = m[2];
            try { v = JSON.parse(v); } catch {}
            meta[k] = v;
          }
        });
      }
      const id = crypto.createHash('md5').update((meta.url || f)).digest('hex');
      out.push({ id, title: meta.title || f.replace(/\.md$/i, ''), url: meta.url || '', date: meta.date || '', content: body });
    } catch {}
  }

  return out;
}

/* -------------------------------- routes -------------------------------- */

app.get('/random', async (req, res) => {
  const all = await readAllArticles();
  const exclude = new Set((req.query.exclude || '').split(',').filter(Boolean));
  const pick = pickRandom(all, exclude) || all[0];
  if (!pick) return res.status(404).json({ error: 'No articles found' });

  const text = normalizeText(pick);
  if (VERBOSE) console.log('[random] picked:', pick.title || pick.url, '| text len:', text.length);

  res.json({
    id: pick.id,
    title: pick.title || pick.meta?.title || 'Untitled',
    author: pick.author || pick.byline || '',
    date: pick.date || pick.published || '',
    url: pick.url || pick.link || '',
    text
  });
});

app.get('/articles/:id', async (req, res) => {
  const all = await readAllArticles();
  const found = all.find(a => a.id === req.params.id);
  if (!found) return res.status(404).json({ error: 'Not found' });

  const text = normalizeText(found);
  if (VERBOSE) console.log('[article] id:', found.id, '| text len:', text.length, '| title:', found.title);

  res.json({
    id: found.id,
    title: found.title || 'Untitled',
    author: found.author || '',
    date: found.date || '',
    url: found.url || '',
    text
  });
});

app.post('/ai/brief', async (req, res) => {
  try {
    const { text = '', title = '' } = req.body || {};
    const t = String(text || '');
    const summary = makeSummary(t, title);
    const qa = makeQuestions(t, title);
    res.json({ summary, qa });
  } catch (e) {
    res.status(500).json({ error: 'brief failed' });
  }
});

app.post('/ai/grade', async (req, res) => {
  try {
    const { userAnswer = '', refAnswer = '' } = req.body || {};
    const { grade } = gradeAnswer(String(userAnswer || ''), String(refAnswer || ''));
    res.json({ grade, refAnswer });
  } catch (e) {
    res.status(500).json({ error: 'grade failed' });
  }
});

app.listen(PORT, () => {
  console.log(`[app] listening on http://localhost:${PORT}`);
  if (VERBOSE) console.log('[app] VERBOSE=1 — deep extractor logs enabled');
});
