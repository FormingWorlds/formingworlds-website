const { test, expect } = require('@playwright/test');
const team = require('../data/team.json');

const profile = '/team/' + team.find(member => member.group === 'lead').slug + '/';
const lists = 'details.profile-details';

test.beforeEach(async ({ context, baseURL }) => {
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()
  );
});

for (const width of [360, 1440]) {
  test('sitemap pages at ' + width + ' px', async ({ page, baseURL }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    const sitemap = await page.goto('/sitemap.xml');
    expect(sitemap.status()).toBe(200);
    const urls = await page.evaluate(xml => {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      return [...doc.querySelectorAll('url > loc')].map(loc => loc.textContent.trim());
    }, await sitemap.text());
    expect(urls).toContain(baseURL + '/');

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
        expect(new URL(url).origin).toBe(baseURL);
        const response = await page.goto(url, { waitUntil: 'networkidle' });
        expect(response.status()).toBe(200);
        expect(await page.locator('h1').count()).toBe(1);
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

  test('a year finds only the papers of that year', async ({ page }) => {
    const getYears = rows => rows.map(row => row.dataset.year);
    const entries = page.locator('.pub-entry');
    const years = await entries.evaluateAll(getYears);
    // Article numbers such as e2020JE006711 hold a year that is not the paper's.
    const candidates = new Set((await entries.allTextContents()).join(' ').match(/(?:19|20)\d{2}/g));
    expect([...candidates]).toEqual(expect.arrayContaining(years.filter(value => /^\d{4}$/.test(value))));
    for (const year of candidates) {
      await page.getByRole('searchbox').fill(year);
      const visible = await page.locator('.pub-entry:visible').evaluateAll(getYears);
      expect(visible, year).toEqual(years.filter(value => value === year));
    }
  });

  test('straight and curly apostrophes find the same author', async ({ page }) => {
    const authors = await page.locator('.pub-authors').allTextContents();
    const name = authors.join(' ').match(/\p{L}+['’]\p{L}+/u)[0];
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
  const button = page.locator('#mobile-menu-btn');
  const menu = page.locator('#mobile-menu');
  const hasExpanded = (await button.getAttribute('aria-expanded')) !== null;
  async function checkMenu(open) {
    await expect(menu).toBeVisible({ visible: open });
    if (hasExpanded || await button.getAttribute('aria-expanded') !== null) {
      await expect(button).toHaveAttribute('aria-expanded', String(open));
    }
  }
  await checkMenu(false);
  await button.click();
  await checkMenu(true);
  await button.click();
  await checkMenu(false);
  await button.press('Enter');
  await checkMenu(true);
  await button.press('Space');
  await checkMenu(false);
});

test.describe('front page slideshow', () => {
  test.beforeEach(async ({ page }) => {
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
  });

  test('the next button changes the slide', async ({ page }) => {
    await page.goto('/');
    const slides = page.locator('#slideshow .slide');
    await expect(slides.first()).toHaveClass(/opacity-100/);
    await page.getByRole('button', { name: 'Next slide' }).click();
    await expect(slides.first()).toHaveClass(/opacity-0/);
    await expect(slides.nth(1)).toHaveClass(/opacity-100/);
  });

  for (const reducedMotion of ['no-preference', 'reduce']) {
    test('automatic advance with motion set to ' + reducedMotion, async ({ page }) => {
      await page.emulateMedia({ reducedMotion });
      await page.goto('/');
      const slides = page.locator('#slideshow .slide');
      await expect(slides.first()).toHaveClass(/opacity-100/);
      await page.clock.fastForward(5000);
      const active = reducedMotion === 'reduce' ? 0 : 1;
      await expect(slides.nth(active)).toHaveClass(/opacity-100/);
      await expect(page.locator('#slideshow .slide.opacity-100')).toHaveCount(1);
    });
  }
});

test('the theme changes and persists after reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  const body = page.locator('body');
  const dark = await body.evaluate(el => getComputedStyle(el).backgroundColor);
  await page.locator('#theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(body).not.toHaveCSS('background-color', dark);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(body).not.toHaveCSS('background-color', dark);
});
