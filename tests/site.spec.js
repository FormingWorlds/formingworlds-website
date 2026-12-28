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

  test('the count names the types of entry', async ({ page }) => {
    const total = await page.locator('.pub-entry').count();
    await expect(page.locator('#pub-search-count')).toHaveText(
      total + ' entries across research articles, reviews, perspectives and white papers, methods and instrumentation papers, and theses'
    );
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

test.describe('desktop menus', () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  const menus = ['Research', 'Join', 'Contact'];
  const wordOf = (page, menu) => page.locator('.nav-link', { hasText: menu });
  const arrowOf = (page, menu) => page.getByRole('button', { name: menu + ' submenu', exact: true });
  const listOf = (page, menu) => page.locator('#submenu-' + menu.toLowerCase());
  const mouseAway = page => page.mouse.move(640, 700);

  // Checks which of the three lists is visible
  async function expectShown(page, open) {
    for (const menu of menus) await expect(listOf(page, menu)).toBeVisible({ visible: menu === open });
  }

  // Checks the state and the display of all three menus
  async function expectOpen(page, open) {
    for (const menu of menus) {
      await expect(arrowOf(page, menu)).toHaveAttribute('aria-expanded', String(menu === open));
    }
    await expectShown(page, open);
  }

  async function tabTo(page, target) {
    for (let i = 0; i < 20 && !await target.evaluate(el => el === document.activeElement); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(target).toBeFocused();
  }

  for (const menu of menus) {
    test('the keyboard opens and closes the menu ' + menu, async ({ page }) => {
      await page.goto('/');
      const arrow = arrowOf(page, menu);
      const links = listOf(page, menu).locator('a');
      await tabTo(page, wordOf(page, menu));
      await page.keyboard.press('Tab');
      await expect(arrow).toBeFocused();
      await expectOpen(page, null);
      await page.keyboard.press('Enter');
      await expectOpen(page, menu);
      await page.keyboard.press('Space');
      await expectOpen(page, null);
      await page.keyboard.press('Space');
      await page.keyboard.press('Tab');
      await expect(links.first()).toBeFocused();
      await expectOpen(page, menu);
      await page.keyboard.press('Escape');
      await expectOpen(page, null);
      await expect(arrow).toBeFocused();
      await page.keyboard.press('Enter');
      for (const link of await links.all()) {
        await page.keyboard.press('Tab');
        await expect(link).toBeFocused();
      }
      await expectOpen(page, menu);
      await page.keyboard.press('Tab');
      await expectOpen(page, null);
    });
  }

  for (const [menu, next] of [['Research', 'Join'], ['Join', 'Contact'], ['Contact', 'Research']]) {
    test('the mouse opens ' + menu + ' and Escape closes it under the resting mouse', async ({ page }) => {
      await page.goto('/');
      await expectOpen(page, null);
      await wordOf(page, menu).hover();
      await expectOpen(page, menu);
      await listOf(page, menu).locator('a').last().hover();
      await expectOpen(page, menu);
      await wordOf(page, menu).hover();
      await page.keyboard.press('Escape');
      await expectOpen(page, null);
      await expect(arrowOf(page, menu)).not.toBeFocused();
      await mouseAway(page);
      await wordOf(page, menu).hover();
      await expectOpen(page, menu);
      await wordOf(page, next).hover();
      await expectOpen(page, next);
      await mouseAway(page);
      await expectOpen(page, null);
    });
  }

  for (const menu of menus) {
    test('straight mouse paths from ' + menu + ' to its links keep the menu open', async ({ page }) => {
      test.slow();
      await page.goto('/team/');
      // Records the open menus at each mouse event
      await page.evaluate(() => document.addEventListener('pointermove', () => window.seen?.push(
        [...document.querySelectorAll('.submenu-btn[aria-expanded="true"]')].map(arrow => arrow.ariaLabel).join())));
      const links = listOf(page, menu).locator('a');
      // The lower edge of the open arrow lies above the list
      await wordOf(page, menu).hover();
      await arrowOf(page, menu).hover({ trial: true, timeout: 3000, position: { x: 12, y: 42 } });
      for (const link of [links.first(), links.last()]) {
        for (const side of ['left', 'right']) {
          await mouseAway(page);
          await wordOf(page, menu).hover();
          await expectOpen(page, menu);
          // From the lower corner of the word, where a path crosses the place of the neighbour's arrow
          const word = await wordOf(page, menu).boundingBox();
          await page.mouse.move(word.x + word.width * (side === 'left' ? 0.05 : 0.95), word.y + word.height * 0.9);
          const { x, y, width, height } = await link.boundingBox();
          await page.evaluate(() => { window.seen = []; });
          // Small steps, because the crossing is only 4 px long
          await page.mouse.move(side === 'left' ? x + 1 : x + width - 1, y + height / 2, { steps: 60 });
          const seen = await page.evaluate(() => window.seen);
          expect(seen.length).toBeGreaterThanOrEqual(60);
          expect([...new Set(seen)], side + ' end of ' + await link.textContent()).toEqual([menu + ' submenu']);
        }
      }
    });
  }

  for (const [hovered, other] of [['Research', 'Join'], ['Join', 'Research']]) {
    test('only ' + other + ' is open while the mouse rests on ' + hovered, async ({ page }) => {
      await page.goto('/');
      await wordOf(page, hovered).hover();
      await expectOpen(page, hovered);
      // A bare click, as from a screen reader, moves neither the focus nor the mouse
      await arrowOf(page, other).dispatchEvent('click');
      await expectOpen(page, other);
      await mouseAway(page);
      await expectOpen(page, other);
      await wordOf(page, hovered).hover();
      await expectOpen(page, hovered);
      await tabTo(page, arrowOf(page, other));
      await page.keyboard.press('Enter');
      await expectOpen(page, other);
    });
  }

  test('mouse movement keeps a menu open that has the keyboard focus', async ({ page }) => {
    await page.goto('/');
    const link = listOf(page, 'Research').locator('a').first();
    await tabTo(page, arrowOf(page, 'Research'));
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    for (const menu of ['Join', 'Research']) {
      await wordOf(page, menu).hover();
      await expectOpen(page, 'Research');
      await mouseAway(page);
      await expectOpen(page, 'Research');
      await expect(link).toBeFocused();
    }
  });

  test('the mouse works while the word or the arrow has the keyboard focus', async ({ page }) => {
    await page.goto('/');
    for (const target of [wordOf(page, 'Research'), arrowOf(page, 'Research')]) {
      await tabTo(page, target);
      await wordOf(page, 'Research').hover();
      await expectOpen(page, 'Research');
      await wordOf(page, 'Join').hover();
      await expectOpen(page, 'Join');
      await mouseAway(page);
      await expectOpen(page, null);
    }
  });

  test('Escape leaves the focus on the word', async ({ page }) => {
    await page.goto('/');
    await tabTo(page, wordOf(page, 'Research'));
    await wordOf(page, 'Research').hover();
    await expectOpen(page, 'Research');
    await page.keyboard.press('Escape');
    await expectOpen(page, null);
    await expect(wordOf(page, 'Research')).toBeFocused();
  });

  test('a menu closes when the focus lands elsewhere after a loss', async ({ page }) => {
    await page.goto('/');
    await arrowOf(page, 'Research').press('Enter');
    await expectOpen(page, 'Research');
    await arrowOf(page, 'Research').blur();
    await expectOpen(page, 'Research');
    await wordOf(page, 'Team').focus();
    await expectOpen(page, null);
  });

  test('a mouse click on the arrow neither closes nor pins a menu', async ({ page }) => {
    await page.goto('/');
    const arrow = arrowOf(page, 'Research');
    await arrow.click();
    await expectOpen(page, 'Research');
    await page.mouse.down();
    await page.keyboard.press('Shift');
    await page.mouse.up();
    await expectOpen(page, 'Research');
    // After Escape a click opens the menu again under the resting mouse
    await page.keyboard.press('Escape');
    await expectOpen(page, null);
    await page.mouse.down();
    await page.mouse.up();
    await expectOpen(page, 'Research');
    await mouseAway(page);
    await expectOpen(page, null);
    // The arrow has the keyboard focus before the click
    await wordOf(page, 'Research').focus();
    await page.keyboard.press('Tab');
    await expect(arrow).toBeFocused();
    await page.keyboard.press('Enter');
    await arrow.click();
    await expectOpen(page, 'Research');
    await mouseAway(page);
    await expectOpen(page, null);
  });

  test('a press outside closes a menu', async ({ page }) => {
    await page.goto('/');
    await mouseAway(page);
    await arrowOf(page, 'Join').press('Enter');
    await expectOpen(page, 'Join');
    await page.mouse.down();
    await expectOpen(page, null);
  });

  test('all menus are closed after Back', async ({ page }) => {
    await page.goto('/');
    await arrowOf(page, 'Research').click();
    await listOf(page, 'Research').getByRole('link', { name: 'Publications' }).click();
    await expect(page).toHaveURL('/publications/');
    await mouseAway(page);
    await page.goBack();
    await expectOpen(page, null);
    // The test browser has no page cache, so the event that precedes caching is sent by hand
    await arrowOf(page, 'Research').press('Enter');
    await expectOpen(page, 'Research');
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    await expectOpen(page, null);
  });

  test('each arrow names the list beside it and no ID occurs twice', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.submenu-btn')).toHaveCount(menus.length);
    for (const menu of menus) {
      const id = 'submenu-' + menu.toLowerCase();
      await expect(arrowOf(page, menu)).toHaveAttribute('aria-controls', id);
      await expect(arrowOf(page, menu).locator('xpath=following-sibling::*[1]')).toHaveAttribute('id', id);
      await expect(arrowOf(page, menu).locator('xpath=preceding-sibling::*[1]')).toHaveText(menu);
    }
    const ids = await page.locator('[id]').evaluateAll(all => all.map(el => el.id));
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  test('each arrow shows an icon that turns while its list is open', async ({ page }) => {
    await page.goto('/');
    for (const menu of menus) {
      const icon = arrowOf(page, menu).locator('svg');
      await expect(icon.locator('path')).toBeVisible();
      const closed = await icon.evaluate(el => getComputedStyle(el).transform);
      await arrowOf(page, menu).press('Enter');
      await expect(icon).not.toHaveCSS('transform', closed);
      await arrowOf(page, menu).press('Enter');
      await expect(icon).toHaveCSS('transform', closed);
    }
  });

  for (const width of [768, 1024]) {
    test('words and arrows fit on one line at ' + width + ' px', async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      for (const path of ['/', '/team/']) {
        await page.goto(path);
        const tops = await page.locator('.nav-link').evaluateAll(links => links.flatMap(link =>
          [...link.getClientRects()].map(rect => Math.round(rect.top))));
        expect(tops.length).toBeGreaterThanOrEqual(menus.length);
        expect(new Set(tops).size).toBe(1);
        await expect(page.locator('.submenu-btn:visible')).toHaveCount(menus.length);
        for (const menu of menus) {
          const word = await wordOf(page, menu).boundingBox();
          const arrow = await arrowOf(page, menu).boundingBox();
          expect(arrow.width).toBeGreaterThanOrEqual(24);
          expect(arrow.height).toBeGreaterThanOrEqual(24);
          const middle = arrow.y + arrow.height / 2;
          expect(middle).toBeGreaterThan(word.y);
          expect(middle).toBeLessThan(word.y + word.height);
        }
        const overlaps = await page.locator('nav[aria-label="Main"]').evaluate(nav => {
          const parts = [...nav.querySelectorAll('a[aria-label], .nav-link, .submenu-btn, #theme-toggle')];
          const rects = parts.map(el => el.getBoundingClientRect());
          return rects.slice(1).filter((rect, i) => rect.left < rects[i].right - 0.5).length;
        });
        expect(overlaps).toBe(0);
        expect(await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
        // A smaller browser font keeps the target size
        await page.evaluate(() => { document.documentElement.style.fontSize = '12px'; });
        expect((await arrowOf(page, 'Join').boundingBox()).width).toBeGreaterThanOrEqual(24);
      }
    });
  }

  test.describe('on a touch screen', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 1024, height: 768 } });

    const firstPage = { Research: '/publications/', Join: '/code-of-conduct/', Contact: '/contact/getting-to-kapteyn/' };
    for (const menu of menus) {
      test('taps open and close the menu ' + menu + ' and follow its link', async ({ page }) => {
        await page.goto('/team/');
        expect(await page.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(false);
        await expectOpen(page, null);
        await arrowOf(page, menu).tap();
        await expectOpen(page, menu);
        await arrowOf(page, menu).tap();
        await expectOpen(page, null);
        await arrowOf(page, menu).tap();
        await page.locator('h1').tap();
        await expectOpen(page, null);
        await arrowOf(page, menu).tap();
        await listOf(page, menu).locator('a[href^="/"]').first().tap();
        await expect(page).toHaveURL(firstPage[menu]);
      });
    }
  });

  test.describe('without JavaScript', () => {
    test.use({ javaScriptEnabled: false });

    test('the lists open on hover and on focus of the word', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('.submenu-btn')).toHaveCount(menus.length);
      await expect(page.locator('.submenu-btn:visible')).toHaveCount(0);
      for (const [menu, other] of [['Research', 'Join'], ['Join', 'Contact'], ['Contact', 'Research']]) {
        const link = listOf(page, menu).locator('a').first();
        await expectShown(page, null);
        await wordOf(page, menu).hover();
        await expectShown(page, menu);
        await mouseAway(page);
        await expectShown(page, null);
        await wordOf(page, menu).focus();
        await expectShown(page, menu);
        await page.keyboard.press('Tab');
        await expect(link).toBeFocused();
        await expectShown(page, menu);
        // The list with the focus stays the only one while the mouse is on another word
        await wordOf(page, other).hover();
        await expectShown(page, menu);
        await mouseAway(page);
        await link.blur();
      }
      // A word without a list does not stop the hover
      await wordOf(page, 'Team').focus();
      for (const menu of menus) {
        await wordOf(page, menu).hover();
        await expectShown(page, menu);
      }
      await expect(wordOf(page, 'Team')).toBeFocused();
    });
  });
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
