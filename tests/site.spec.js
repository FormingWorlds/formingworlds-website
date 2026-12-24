const { test, expect } = require('@playwright/test');
const team = require('../data/team.json');

const profile = '/team/' + team.find(member => member.group === 'lead').slug + '/';
const lists = 'details.profile-details';

test.beforeEach(async ({ context, baseURL }) => {
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()
  );
});

async function sitePages(page, baseURL) {
  const sitemap = await page.goto('/sitemap.xml');
  expect(sitemap.status()).toBe(200);
  const urls = await page.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    return [...doc.querySelectorAll('url > loc')].map(loc => loc.textContent.trim());
  }, await sitemap.text());
  expect(urls).toContain(baseURL + '/');
  urls.push(baseURL + '/404.html', baseURL + '/lab-access/');
  for (const url of urls) expect(new URL(url).origin).toBe(baseURL);
  return [...new Set(urls)];
}

test('links and files', async ({ page, baseURL }) => {
  const pages = await sitePages(page, baseURL);
  const responses = new Map();
  const faults = [];
  async function read(url) {
    if (!responses.has(url)) {
      const result = await page.request.get(url, { maxRedirects: 0 }).then(async response => {
        const status = response.status();
        if (status >= 400) return { error: status };
        if (!response.headers()['content-type']?.includes('html')) return {};
        return page.evaluate(html => {
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const links = [];
          for (const [selector, attr] of [['a[href]', 'href'], ['img[src]', 'src'],
            ['[data-src]', 'data-src'], ['[data-bg]', 'data-bg'],
            ['link[rel="icon"], link[rel="apple-touch-icon"]', 'href']]) {
            for (const el of doc.querySelectorAll(selector)) links.push(el.getAttribute(attr));
          }
          const targets = [...doc.querySelectorAll('[id]')].map(el => el.id);
          for (const anchor of doc.querySelectorAll('a[name]')) targets.push(anchor.name);
          return { links, targets };
        }, await response.text());
      }).catch(error => ({ error: error.message }));
      responses.set(url, result);
    }
    return responses.get(url);
  }

  for (const source of pages) {
    const { links, error } = await read(source);
    if (!links) faults.push(source + ' ' + (error || 'expected HTML'));
    for (const href of new Set(links)) {
      try {
        const url = new URL(href, source);
        if (url.origin !== baseURL) continue;
        const hash = url.hash;
        url.hash = '';
        const target = await read(url.href);
        if (target.error) faults.push(source + ' -> ' + href + ' ' + target.error);
        else if (hash && !target.targets?.includes(decodeURIComponent(hash.slice(1)))) {
          faults.push(source + ' -> ' + href + ' missing fragment');
        }
      } catch (error) {
        faults.push(source + ' -> ' + href + ' ' + error.message);
      }
    }
  }
  expect(faults, faults.join('\n')).toEqual([]);
});

for (const width of [360, 1440]) {
  test('sitemap pages at ' + width + ' px', async ({ page, baseURL }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    const urls = await sitePages(page, baseURL);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => {
      if (new URL(request.url()).origin === baseURL) {
        errors.push(request.failure().errorText + ' ' + request.url());
      }
    });
    page.on('response', response => {
      if (new URL(response.url()).origin === baseURL && response.status() >= 400) {
        errors.push(response.status() + ' ' + response.url());
      }
    });

    for (const url of urls) {
      await test.step(url, async () => {
        const response = await page.goto(url, { waitUntil: 'networkidle' });
        expect(response.status()).toBe(200);
        expect(await page.locator('h1').count()).toBe(1);
        expect(await page.locator('link[rel="icon"], link[rel="apple-touch-icon"]').count()).toBe(3);
        await page.locator('details').evaluateAll(items => items.forEach(item => { item.open = true; }));
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect(overflow, 'horizontal overflow in px').toBe(0);
        expect(errors).toEqual([]);
      });
    }
  });
}

test.describe('publications', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/publications/');
  });

  test('the count names each type of entry', async ({ page }) => {
    const count = page.locator('#pub-search-count');
    const text = await count.textContent();
    const total = await page.locator('.pub-entry').count();
    const parts = await page.locator('.pub-section').evaluateAll(all => all.map(section => {
      const n = section.querySelectorAll('.pub-entry').length;
      return { n, text: n + ' ' + (n === 1 ? section.dataset.one : section.dataset.many) };
    }));
    for (const part of parts) expect(part.text).toMatch(/^\d+ [a-z ]+$/);
    expect(parts.reduce((sum, part) => sum + part.n, 0)).toBe(total);
    expect(text).toBe(total + ' entries: ' + parts.map(part => part.text).join(', '));
    await page.getByRole('searchbox').fill('zzzznomatchzzzz');
    await expect(count).toHaveText('0 of ' + total + ' matches');
    await page.locator('#pub-search-clear').click();
    await expect(count).toHaveText(text);
  });

  test('search by a title word', async ({ page }) => {
    const entries = page.locator('.pub-entry');
    const titles = await entries.locator('.pub-title').allTextContents();
    const words = titles.join(' ').match(/\p{L}+/gu);
    const word = words.reduce((a, b) => a.length >= b.length ? a : b);
    const index = titles.findIndex(title => title.includes(word));
    await page.getByRole('searchbox').fill(word);
    await expect(entries.nth(index)).toBeVisible();
    expect(await page.locator('.pub-entry:visible').count()).toBeLessThan(titles.length);
  });

  test('search by lower-case title, venue and author without accents', async ({ page }) => {
    const entries = page.locator('.pub-entry');
    const total = await entries.count();
    const words = async field => ((await entries.locator(field).allTextContents())
      .join(' ').match(/[\p{L}\p{M}]+/gu) || []).sort((a, b) => b.length - a.length);
    async function check(field, word, query) {
      await page.getByRole('searchbox').fill(query);
      await expect(entries.filter({ has: page.locator(field, { hasText: word }) }).first()).toBeVisible();
      const n = await page.locator('.pub-entry:visible').count();
      expect(n).toBeLessThan(total);
      await expect(page.locator('#pub-search-count')).toHaveText(
        n + ' of ' + total + (n === 1 ? ' match' : ' matches')
      );
    }
    const titles = await words('.pub-title');
    const title = titles.find(word => word !== word.toLowerCase()) || titles[0];
    await check('.pub-title', title, title.toLowerCase());
    const [venue] = await words('.pub-venue');
    await check('.pub-venue', venue, venue);
    await test.step('author without accents', async step => {
      const plain = word => word.normalize('NFD').replace(/\p{M}/gu, '');
      const name = (await words('.pub-authors')).find(word => plain(word) !== word);
      step.skip(!name, 'No author name contains an accent.');
      await check('.pub-authors', name, plain(name));
    });
  });

  test('a publication link scrolls to the entry and its panel opens and closes', async ({ page }) => {
    const entry = page.locator('.pub-entry:has(.pub-toggle)').last();
    await expect(entry).not.toBeInViewport();
    const slug = await entry.getAttribute('data-slug');
    expect(slug).toBeTruthy();
    await page.goto('about:blank');
    await page.goto('/publications/#' + slug);
    await expect(entry).toBeInViewport();
    const button = entry.locator('.pub-toggle').first();
    const panel = entry.locator('[data-panel="' + await button.getAttribute('data-target') + '"]');
    await expect(panel).toHaveCount(1);
    if (await panel.isVisible()) await button.click();
    await expect(panel).toBeHidden();
    await button.click();
    await expect(panel).toBeVisible();
    await button.click();
    await expect(panel).toBeHidden();
  });

  test('a year finds only the papers of that year', async ({ page }) => {
    const getYears = rows => rows.map(row => row.dataset.year);
    const entries = page.locator('.pub-entry');
    const years = await entries.evaluateAll(getYears);
    // Article numbers such as e2020JE006711 hold a year that is not the paper's.
    const candidates = new Set((await entries.allTextContents()).join(' ').match(/(?:19|20)\d{2}/g));
    for (const year of years) if (/^\d{4}$/.test(year)) candidates.add(year);
    for (const year of candidates) {
      await page.getByRole('searchbox').fill(year);
      const visible = await page.locator('.pub-entry:visible').evaluateAll(getYears);
      expect(visible, year).toEqual(years.filter(value => value === year));
    }
  });

  test('straight and curly apostrophes find the same author', async ({ page }) => {
    const authors = await page.locator('.pub-authors').allTextContents();
    const name = authors.join(' ').match(/\p{L}+['’]\p{L}+/u)?.[0];
    test.skip(!name, 'No author name contains an apostrophe.');
    const search = page.getByRole('searchbox');
    const results = () => page.locator('.pub-entry:visible').evaluateAll(rows =>
      rows.map(row => row.dataset.slug)
    );
    const author = page.locator('.pub-authors').filter({ hasText: name }).first();
    await search.fill(name.replace('’', "'"));
    await expect(author).toBeVisible();
    const matches = await results();
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.length).toBeLessThan(authors.length);
    await search.fill(name.replace("'", '’'));
    expect(await results()).toEqual(matches);
  });

  test('clear a search with no matches', async ({ page }) => {
    const visible = page.locator('.pub-entry:visible');
    const count = await visible.count();
    expect(count).toBeGreaterThan(0);
    const search = page.getByRole('searchbox');
    await search.fill('zzzznomatchzzzz');
    await expect(visible).toHaveCount(0);
    await expect(page.locator('#pub-search-count')).toHaveText('0 of ' + count + ' matches');
    await expect(page.locator('#pub-search-empty')).toBeVisible();
    await page.locator('#pub-search-clear').click();
    await expect(search).toHaveValue('');
    await expect(visible).toHaveCount(count);
    await expect(page.locator('#pub-search-empty')).toBeHidden();
  });

  test('a section link restores hidden results on both clicks', async ({ page }) => {
    const search = page.getByRole('searchbox');
    const link = page.locator('aside a[href^="#"]').last();
    const hash = await link.getAttribute('href');
    const heading = page.locator(hash);
    for (let click = 0; click < 2; click++) {
      await search.fill('zzzznomatchzzzz');
      await expect(heading).toBeHidden();
      await link.click();
      await expect(page).toHaveURL('/publications/' + hash);
      await expect(search).toHaveValue('');
      await expect(heading).toBeInViewport();
    }
  });
});

test('profile lists open by default from 1024 px', async ({ page }) => {
  for (const width of [360, 1023, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(profile);
    const states = await page.locator(lists).evaluateAll(items => items.map(item => item.open));
    expect(states.length).toBeGreaterThan(0);
    expect(states, width + ' px').toEqual(states.map(() => width >= 1024));
  }
});

test('a profile link opens the list and scrolls to its summary', async ({ page }) => {
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(profile);
    const list = page.locator(lists).last();
    const summary = list.locator('summary').first();
    await expect(summary).not.toBeInViewport();
    const id = await list.getAttribute('id');
    expect(id).toBeTruthy();
    if (width === 360) {
      await expect(list).toHaveJSProperty('open', false);
      await page.evaluate(id => { location.hash = id; }, id);
      await expect(list).toHaveJSProperty('open', true);
      await expect(summary).toBeInViewport();
    }
    await page.goto('about:blank');
    await page.goto(profile + '#' + id);
    await expect(list).toHaveJSProperty('open', true);
    await expect(summary).toBeInViewport();
  }
});

test('a click closes and reopens a profile list', async ({ page }) => {
  await page.goto(profile);
  const list = page.locator(lists).first();
  const summary = list.locator('summary').first();
  await expect(list).toHaveJSProperty('open', true);
  await summary.click();
  await expect(list).toHaveJSProperty('open', false);
  await summary.click();
  await expect(list).toHaveJSProperty('open', true);
});

test('phone menu responds to clicks and the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  const button = page.getByRole('button', { name: 'Menu', exact: true });
  const menu = page.locator('#mobile-menu');
  async function checkMenu(open) {
    await expect(menu).toBeVisible({ visible: open });
    await expect(button).toHaveAttribute('aria-expanded', String(open));
  }
  await expect(button).toHaveAttribute('aria-controls', 'mobile-menu');
  await checkMenu(false);
  await button.click();
  await checkMenu(true);
  await button.click();
  await checkMenu(false);
  await button.press('Enter');
  await checkMenu(true);
  await button.press('Space');
  await checkMenu(false);
  await button.click();
  await checkMenu(true);
  const links = menu.locator('a[href]:visible');
  expect(await links.count()).toBeGreaterThanOrEqual(2);
  const link = menu.locator('a[href^="/"]:not([href="/"]):visible').first();
  const href = await link.getAttribute('href');
  await link.click();
  await expect(page).toHaveURL(href);
});

test.describe('front page slideshow', () => {
  test.beforeEach(async ({ page }) => {
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
  });

  async function checkSlide(page, index) {
    const slide = page.locator('#slideshow .slide').nth(index);
    await expect(page.locator('#slideshow .slide.opacity-100')).toHaveCount(1);
    await expect(slide).toHaveClass(/opacity-100/);
    await expect(slide).not.toHaveCSS('background-image', 'none');
  }

  test('next, previous and the dots select slides', async ({ page }) => {
    await page.goto('/');
    await checkSlide(page, 0);
    await page.getByRole('button', { name: 'Previous slide' }).click();
    await checkSlide(page, -1);
    await page.locator('.slide-dot').first().click();
    await checkSlide(page, 0);
    await page.getByRole('button', { name: 'Next slide' }).click();
    await checkSlide(page, 1);
  });

  for (const reducedMotion of ['no-preference', 'reduce']) {
    test('automatic advance with motion set to ' + reducedMotion, async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
      await page.goto('/');
      await checkSlide(page, 0);
      await page.clock.runFor(4999);
      await checkSlide(page, 0);
      await page.clock.runFor(1);
      await checkSlide(page, reducedMotion === 'reduce' ? 0 : 1);
    });
  }
});

test('the theme changes and persists after reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  const body = page.locator('body');
  const dark = await body.evaluate(el => getComputedStyle(el).backgroundColor);
  for (const theme of ['light', 'dark']) {
    await page.locator('#theme-toggle').click();
    async function checkTheme() {
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      if (theme === 'light') await expect(body).not.toHaveCSS('background-color', dark);
      else await expect(body).toHaveCSS('background-color', dark);
    }
    await checkTheme();
    await page.reload();
    await checkTheme();
  }
});

test('the next button shows another group photo', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/team/');
  const photo = page.locator('#group-slideshow img.opacity-100');
  const src = await photo.getAttribute('src');
  expect(src).toBeTruthy();
  await page.getByRole('button', { name: 'Next photo' }).click();
  await expect(photo).not.toHaveAttribute('src', src);
  await expect(photo).toHaveAttribute('src', /.+/);
  await expect(photo).toHaveCSS('opacity', '1');
});

test('a gallery photo opens the lightbox and Escape closes it', async ({ page }) => {
  await page.goto('/kapteyn-groningen/');
  const box = page.locator('#lightbox');
  await expect(box).toBeHidden();
  await page.locator('.gallery-masonry .card-img-hover').first().click();
  await expect(box).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(box).toBeHidden();
});
