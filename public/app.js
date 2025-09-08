const historyList = document.getElementById('history-list');
const articleMeta  = document.getElementById('article-meta');
const articleText  = document.getElementById('article-text');
const summaryCard  = document.getElementById('summary-card');
const qaList       = document.getElementById('qa-list');
const btnNext      = document.getElementById('btn-next');
const btnPrev      = document.getElementById('btn-prev');

let seen = [];           // [{id,title,date}]
let current = null;      // current article object
let currentIdx = -1;     // index in seen[]
let answersRef = [];     // [{question, answer}]

/* ----------------------------- UI helpers ----------------------------- */
function setLoadingArticle(loading = true) {
  if (loading) {
    articleText.innerHTML = '<div class="spinner">Loading article…</div>';
  }
}
function setLoadingAI(loading = true) {
  if (loading) {
    summaryCard.innerHTML = '<div class="spinner">AI Generating in progress…</div>';
    qaList.innerHTML = '';
  }
}
function renderArticleBody(container, rawText) {
  const text = String(rawText || '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  container.innerHTML = '';
  const paras = text.split(/\n{2,}/).filter(Boolean);
  for (const p of paras) {
    const el = document.createElement('p');
    el.textContent = p;
    container.appendChild(el);
  }
}
function renderHistory() {
  historyList.innerHTML = '';
  seen.forEach((it, idx) => {
    const li = document.createElement('li');
    li.dataset.id = it.id;

    const n = document.createElement('span');
    n.className = 'idx';
    n.textContent = String(idx + 1).padStart(2, '0');

    const t = document.createElement('span');
    t.className = 'ttl';
    t.textContent = it.title || 'Untitled';

    const d = document.createElement('span');
    d.className = 'dt';
    d.textContent = it.date ? new Date(it.date).toLocaleDateString() : '';

    li.appendChild(n); li.appendChild(t); li.appendChild(d);
    li.addEventListener('click', async () => {
      currentIdx = idx;
      await loadById(it.id, { pushHistory: false });
    });
    historyList.appendChild(li);
  });
}
function renderArticleHeader(a) {
  const parts = [];
  if (a.title) parts.push(`<strong>${escapeHtml(a.title)}</strong>`);
  if (a.author) parts.push(escapeHtml(a.author));
  if (a.date) parts.push(new Date(a.date).toLocaleDateString());
  if (a.url) parts.push(`<a href="${a.url}" target="_blank" rel="noopener">Open</a>`);
  articleMeta.innerHTML = parts.join(' • ');
}
function escapeHtml(s=''){
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

/* ------------------------------- API calls ------------------------------- */
async function fetchJSON(url, opts){
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function loadRandom() {
  setLoadingArticle(true);
  setLoadingAI(true);

  const exclude = seen.map(s => s.id).join(',');
  const article = await fetchJSON(`/random?exclude=${encodeURIComponent(exclude)}`);
  current = article;

  // push to history and set pointer
  seen.push({ id: article.id, title: article.title, date: article.date });
  currentIdx = seen.length - 1;
  renderHistory();

  // render
  renderArticleHeader(article);
  renderArticleBody(articleText, article.text);

  // AI brief + questions
  const { summary, qa } = await fetchJSON('/ai/brief', {
    method: 'POST', body: JSON.stringify({ text: article.text, title: article.title })
  });
  answersRef = qa || [];
  summaryCard.innerHTML = `<div><strong>Summary</strong><br>${escapeHtml(summary || '—')}</div>`;
  renderQuestions(answersRef);

  updateNavButtons();
}

async function loadById(id, { pushHistory = true } = {}) {
  setLoadingArticle(true);
  setLoadingAI(true);

  const article = await fetchJSON(`/articles/${encodeURIComponent(id)}`);
  current = article;

  if (pushHistory) {
    const existsAt = seen.findIndex(s => s.id === id);
    if (existsAt === -1) {
      seen.push({ id: article.id, title: article.title, date: article.date });
      currentIdx = seen.length - 1;
    } else {
      currentIdx = existsAt;
    }
    renderHistory();
  }

  renderArticleHeader(article);
  renderArticleBody(articleText, article.text);

  const { summary, qa } = await fetchJSON('/ai/brief', {
    method: 'POST', body: JSON.stringify({ text: article.text, title: article.title })
  });
  answersRef = qa || [];
  summaryCard.innerHTML = `<div><strong>Summary</strong><br>${escapeHtml(summary || '—')}</div>`;
  renderQuestions(answersRef);

  updateNavButtons();
}

/* ---------------------------- Questions / grade --------------------------- */
function renderQuestions(refs) {
  qaList.innerHTML = '';
  if (!refs || !refs.length) {
    qaList.innerHTML = '<div class="spinner">No questions available.</div>';
    return;
  }

  refs.forEach((row, i) => {
    const wrap = document.createElement('div');
    wrap.className = 'qa-item';

    const q = document.createElement('div');
    q.className = 'q';
    q.textContent = row.question || `Question ${i+1}`;
    wrap.appendChild(q);

    const line = document.createElement('div');
    line.className = 'row';

    const input = document.createElement('input');
    input.type = 'text'; input.placeholder = 'Your answer…';

    const btn = document.createElement('button');
    btn.className = 'btn'; btn.textContent = 'Check';

    const grade = document.createElement('div');
    grade.className = 'grade';

    const exp = document.createElement('div');
    exp.className = 'exp';

    btn.addEventListener('click', async () => {
      const userAnswer = input.value || '';
      const { grade: letter, refAnswer } = await fetchJSON('/ai/grade', {
        method: 'POST',
        body: JSON.stringify({ userAnswer, refAnswer: row.answer || '' })
      });
      grade.textContent = letter;
      exp.textContent = `Expected: ${refAnswer ? refAnswer : '—'}`;
    });

    line.appendChild(input);
    line.appendChild(btn);
    line.appendChild(grade);
    wrap.appendChild(line);
    wrap.appendChild(exp);

    qaList.appendChild(wrap);
  });
}

/* --------------------------------- nav ---------------------------------- */
function updateNavButtons(){
  btnPrev.disabled = currentIdx <= 0;
}

btnNext.addEventListener('click', async () => {
  await loadRandom();
});

btnPrev.addEventListener('click', async () => {
  if (currentIdx > 0) {
    currentIdx -= 1;
    const it = seen[currentIdx];
    await loadById(it.id, { pushHistory: false });
  }
});

// initial load
window.addEventListener('DOMContentLoaded', async () => {
  await loadRandom();
});
