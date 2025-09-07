// scrape.mjs
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const BLOG_URL = 'https://datadome.co/blog/';
const OUT_DIR = path.resolve('articles');

const PAGE_TIMEOUT_MS = 9000;
const HEADLESS = process.env.PLAYWRIGHT_HEADLESS !== '0';

function log(...a){ console.log('[scraper]', ...a); }
async function ensureOutDir(){ await fs.mkdir(OUT_DIR, { recursive: true }); }

function slugify(s=''){
  return s.toLowerCase().replace(/\s+/g,'-').replace(/[^a-z0-9\-]/g,'')
    .replace(/-+/g,'-').replace(/^-|-$/g,'').slice(0,120);
}

function installRequestBlocking(context) {
  const blockedTypes = new Set(['image','media','font']);
  const blockedHosts = /google-analytics\.com|googletagmanager\.com|doubleclick\.net|facebook\.net|hotjar\.com|fullstory\.com|segment\.com|mixpanel\.com|clarity\.ms|tiktok\.com|sentry\.io/i;
  context.route('**/*', (route) => {
    const r = route.request();
    if (blockedTypes.has(r.resourceType()) || blockedHosts.test(r.url())) return route.abort();
    return route.continue();
  });
}

async function seedConsent(context){
  const nowISO = new Date().toISOString();
  const exp = Math.floor(Date.now()/1000) + 60*60*24*365;
  const consent = `isIABGlobal=false&datestamp=${encodeURIComponent(nowISO)}&version=6.33.0&hosts=&consentId=${crypto.randomUUID()}&interactionCount=1&landingPath=${encodeURIComponent('/blog/')}`;
  const base = { path:'/', secure:true, httpOnly:false, sameSite:'Lax', expires:exp, expirationDate:exp };
  const domains = ['.datadome.co','datadome.co'];
  await context.addCookies(domains.flatMap(domain=>[
    { ...base, name:'OptanonAlertBoxClosed', value:nowISO, domain },
    { ...base, name:'OptanonConsent', value:consent, domain },
  ]));
  await context.addInitScript(({nowISO,consent})=>{
    const maxAge = 60*60*24*365;
    const set = d=>{
      document.cookie = `OptanonAlertBoxClosed=${encodeURIComponent(nowISO)};path=/;Secure;SameSite=Lax;Max-Age=${maxAge};domain=${d}`;
      document.cookie = `OptanonConsent=${encodeURIComponent(consent)};path=/;Secure;SameSite=Lax;Max-Age=${maxAge};domain=${d}`;
    };
    try{ set('.datadome.co'); set('datadome.co'); }catch{}
  }, {nowISO, consent});
}

/** ---------- GRID HELPERS ---------- **/

async function snapshotGrid(page){
  return page.evaluate(() => {
    const chooseGrid = () => {
      const cands = [
        document.querySelector('#grid__system .posts'),
        document.querySelector('.grid__system.posts'),
        document.querySelector('#grid__system.posts'),
        document.querySelector('.grid__system .posts'),
        Array.from(document.querySelectorAll('.posts')).find(p => p.querySelector('article a[href]')) || null
      ].filter(Boolean);
      let grid = null;
      for (const c of cands){ if (c && c.querySelector('article a[href]')) { grid = c; break; } }
      if (!grid) {
        grid = Array.from(document.querySelectorAll('div,section'))
          .find(n => n.className && /grid__system|posts/.test(n.className) && n.querySelector('article a[href]')) || null;
      }
      return grid;
    };

    const buildCards = (grid) => {
      const links = Array.from(grid.querySelectorAll('article a[href]'));
      const cards = [];
      const seen = new Set();
      for (const a of links) {
        let card = a.closest('.post__item, .post-item, .card, .article-card, .entry, .post, li, article');
        if (!card) card = a.closest('article') || a.parentElement;
        if (card && !seen.has(card)) { seen.add(card); cards.push(card); }
      }
      return cards;
    };

    const grid = chooseGrid();
    if (!grid) return { hint: 'not-found', count: 0 };

    const hint = grid.id ? `#${grid.id}` : (grid.className ? `.${grid.className}` : 'grid-node');
    const cards = buildCards(grid);
    return { hint, count: cards.length };
  });
}

async function getLinkAtIndex(page, index){
  return page.evaluate(({ i, base }) => {
    function qualify(abs){
      try{
        const u = new URL(abs, base);
        if(!/datadome\.co$/i.test(u.hostname)) return null;
        const s = u.toString();
        if(/\/blog\/?$/.test(s)) return null;
        if(/\/blog\/(page|category|tag|author)\//i.test(s)) return null;
        return s;
      }catch{ return null; }
    }
    const chooseGrid = () => {
      const cands = [
        document.querySelector('#grid__system .posts'),
        document.querySelector('.grid__system.posts'),
        document.querySelector('#grid__system.posts'),
        document.querySelector('.grid__system .posts'),
        Array.from(document.querySelectorAll('.posts')).find(p => p.querySelector('article a[href]')) || null
      ].filter(Boolean);
      let grid = null;
      for (const c of cands){ if (c && c.querySelector('article a[href]')) { grid = c; break; } }
      if (!grid) {
        grid = Array.from(document.querySelectorAll('div,section'))
          .find(n => n.className && /grid__system|posts/.test(n.className) && n.querySelector('article a[href]')) || null;
      }
      return grid;
    };
    const grid = chooseGrid();
    if (!grid) return null;

    const links = Array.from(grid.querySelectorAll('article a[href]'));
    const cards = [];
    const seen = new Set();
    for (const a of links) {
      let card = a.closest('.post__item, .post-item, .card, .article-card, .entry, .post, li, article');
      if (!card) card = a.closest('article') || a.parentElement;
      if (card && !seen.has(card)) { seen.add(card); cards.push(card); }
    }
    const card = cards[i];
    if (!card) return null;
    const a = card.querySelector('article a[href]');
    const href = a ? a.getAttribute('href') : null;
    return href ? qualify(href) : null;
  }, { i: index, base: BLOG_URL });
}

/** ---------- LOAD MORE (supports <a href> OR <div href>) ---------- **/

async function getLoadMoreHref(page){
  return page.evaluate(() => {
    const root = document.getElementById('loadMore');
    if (!root) return null;
    const a = root.querySelector('a[href]');
    if (a && a.getAttribute('href')) return a.getAttribute('href');
    const d = root.querySelector('div[href]');
    if (d && d.getAttribute('href')) return d.getAttribute('href');
    return null;
  });
}

async function scrollLoadMoreIntoView(page){
  await page.evaluate(() => document.getElementById('loadMore')?.scrollIntoView?.({block:'center'}));
}

async function clickLoadMoreIfPossible(page){
  return page.evaluate(() => {
    const root = document.getElementById('loadMore');
    if (!root) return false;
    const el = root.querySelector('a[href], div[href]');
    if (!el) return false;
    el.dispatchEvent(new MouseEvent('click', { bubbles:true, cancelable:true, view:window }));
    return true;
  });
}

/** ---------- ARTICLE EXTRACTION (new tab per item) ---------- **/

async function extractToJSON(context, url){
  const p = await context.newPage();
  p.setDefaultTimeout(PAGE_TIMEOUT_MS);
  try{
    await p.goto(url, { waitUntil:'domcontentloaded', timeout: PAGE_TIMEOUT_MS });

    const title = (await p.locator('meta[property="og:title"]').getAttribute('content').catch(()=>null))
      || (await p.locator('h1').first().innerText().catch(()=>null)) || 'Untitled';

    const isoDate = (await p.locator('meta[property="article:published_time"]').getAttribute('content').catch(()=>null))
      || (await p.locator('time[datetime]').first().getAttribute('datetime').catch(()=>null)) || '';

    const author = (await p.locator('meta[name="author"]').getAttribute('content').catch(()=>null))
      || (await p.locator('[rel="author"], [class*="author" i], .byline').first().innerText().catch(()=>null)) || '';

    let html = '', text = '';
    const main = p.locator('main > article').first();
    if (await main.count()){
      html = await main.evaluate(el=>el.innerHTML);
      text = await main.innerText();
    } else {
      const fallback = p.locator('article').first();
      if (await fallback.count()){
        html = await fallback.evaluate(el=>el.innerHTML);
        text = await fallback.innerText();
      }
    }

    const images = await p.locator('main > article img, article img').evaluateAll(ns =>
      ns.map(n => n.getAttribute('src') || n.getAttribute('data-src')).filter(Boolean)
    );

    const safeTitle = title.replace(/\s+/g,' ').trim();
    const slug = slugify(safeTitle) || slugify(new URL(url).pathname.split('/').filter(Boolean).pop());
    const datePrefix = isoDate ? new Date(isoDate).toISOString().slice(0,10) : '';
    const filename = `${[datePrefix, slug].filter(Boolean).join('--') || 'article'}-${crypto.randomBytes(3).toString('hex')}.json`;
    const filepath = path.join(OUT_DIR, filename);

    const data = { title: safeTitle, url, date: isoDate || null, author: author || null, article: { html, text, images } };
    await fs.writeFile(filepath, JSON.stringify(data, null, 2), 'utf8');
    log('    → saved', filepath);
  } finally {
    await p.close();
  }
}

/** ---------- MAIN ---------- **/

async function run(){
  await ensureOutDir();

  const browser = await chromium.launch({ headless: HEADLESS, args: ['--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  context.setDefaultTimeout(PAGE_TIMEOUT_MS);

  installRequestBlocking(context);
  await seedConsent(context);

  let page = await context.newPage();

  log('Opening listing…');
  await page.goto(BLOG_URL, { waitUntil:'domcontentloaded', timeout: PAGE_TIMEOUT_MS });

  let cycle = 0;
  let startIndex = 0; // <<<<<< maintain a cursor across cycles

  while (true) {
    const snap = await snapshotGrid(page);
    if (snap.count === 0) {
      await page.waitForTimeout(600);
    }
    const { count } = await snapshotGrid(page);
    log(`Cycle ${++cycle}: grid items detected: ${count}; starting at index ${startIndex}`);

    // Process ONLY the new range: [startIndex .. count-1]
    for (let i = startIndex; i < count; i++) {
      const url = await getLinkAtIndex(page, i);
      log(`  [${i+1}/${count}] ${url || '(no url)'}`);
      if (!url) continue;
      try { await extractToJSON(context, url); }
      catch(e){ log('   ! extraction failed:', e?.message || e); }
    }

    // Prepare for next cycle on SAME tab (append mode)
    const previousCount = count;

    // Try to find load-more href on the SAME listing page
    await scrollLoadMoreIntoView(page);
    const href = await getLoadMoreHref(page);
    log('Load more href:', href || '(none)');
    if (!href) {
      log('No more pages — finishing.');
      break;
    }

    // Try a click first (staying on the same tab)
    const beforeUrl = page.url();
    const clicked = await clickLoadMoreIfPossible(page);

    if (clicked) {
      // Wait briefly for either URL change or grid growth
      const urlChanged = await page.waitForURL(u => u.toString() !== beforeUrl, { timeout: 2500 }).then(()=>true).catch(()=>false);

      if (urlChanged) {
        log('Navigated to next listing via click — continuing (new page).');
        startIndex = 0; // NEW PAGE => start from 0
        continue;
      }

      // Same tab: wait for grid growth
      const grew = await page.waitForFunction(({ old, base }) => {
        const chooseGrid = () => {
          const cands = [
            document.querySelector('#grid__system .posts'),
            document.querySelector('.grid__system.posts'),
            document.querySelector('#grid__system.posts'),
            document.querySelector('.grid__system .posts'),
            Array.from(document.querySelectorAll('.posts')).find(p => p.querySelector('article a[href]')) || null
          ].filter(Boolean);
          let grid = null;
          for (const c of cands){ if (c && c.querySelector('article a[href]')) { grid = c; break; } }
          if (!grid) {
            grid = Array.from(document.querySelectorAll('div,section'))
              .find(n => n.className && /grid__system|posts/.test(n.className) && n.querySelector('article a[href]')) || null;
          }
          return grid;
        };
        const grid = chooseGrid();
        if (!grid) return false;
        const links = Array.from(grid.querySelectorAll('article a[href]'));
        const seen = new Set();
        let cnt = 0;
        for (const a of links) {
          let card = a.closest('.post__item, .post-item, .card, .article-card, .entry, .post, li, article') || a.closest('article') || a.parentElement;
          if (card && !seen.has(card)) { seen.add(card); cnt++; }
        }
        return cnt > old;
      }, { old: previousCount, base: BLOG_URL }, { timeout: 3000 }).then(()=>true).catch(()=>false);

      if (grew) {
        log('Load more clicked: grid grew on the same tab — continuing (append mode).');
        startIndex = previousCount; // <<<<<< RESUME AFTER LAST
        continue;
      }
    }

    // Click didn’t work — open the load-more href in a NEW TAB and switch listing to it
    log('Click didn’t take. Opening load-more href in a new tab...');
    const absHref = new URL(href, BLOG_URL).toString();
    const newPage = await context.newPage();
    await newPage.goto(absHref, { waitUntil:'domcontentloaded', timeout: PAGE_TIMEOUT_MS });
    await page.close();         // close old listing tab
    page = newPage;             // switch to the new listing tab
    startIndex = 0;             // NEW PAGE => start from 0
  }

  await context.close();
  await browser.close();
  log('Done. JSON files are in ./articles');
}

run().catch(err=>{ console.error(err); process.exit(1); });
