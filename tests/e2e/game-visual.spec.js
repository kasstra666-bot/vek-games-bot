const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const navigationPages = [
  ['home', 'База'],
  ['shelter', 'Убежище'],
  ['worldmap', 'Карта'],
  ['inventory', 'Снаряжение'],
  ['shop', 'Магазин'],
  ['craft', 'Мастерская'],
  ['profile', 'Герой'],
  ['story', 'Сюжет'],
  ['guide', 'Справочник']
];

test.beforeEach(async ({ page }) => {
  // Explicit test-only bypass: production clients require Telegram + the online API.
  await page.addInitScript(() => {
    window.__VEK_TEST_MODE__ = true;
    localStorage.setItem('vek-demo-save', JSON.stringify({
      tutorialCompleted: true,
      tutorialStep: 0
    }));
  });

  // Telegram's SDK is not needed for browser layout/gameplay checks.
  await page.route('https://telegram.org/**', route => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: ''
  }));
});

test('game boots without uncaught JavaScript errors', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.goto('/');
  await expect(page.locator('.nav')).toBeVisible();
  await expect(page.locator('#credits')).toHaveText('100');
  await expect(page.locator('#home')).toHaveClass(/active/);
  await expect(page.locator('#tutorialOverlay')).toHaveCount(0);
  expect(pageErrors, 'uncaught browser errors').toEqual([]);
});

test('all primary screens render, navigate and fit the viewport', async ({ page }, testInfo) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.goto('/');
  const viewport=page.viewportSize();
  await expect(page.locator('.nav button')).toHaveCount(5);
  const navGeometry=await page.locator('.nav button').evaluateAll(buttons=>buttons.map(button=>{
    const rect=button.getBoundingClientRect();
    return {left:rect.left,right:rect.right,clientWidth:button.clientWidth,scrollWidth:button.scrollWidth};
  }));
  for(let i=0;i<navGeometry.length;i++){
    expect(navGeometry[i].scrollWidth, 'navigation label must fit its button').toBeLessThanOrEqual(navGeometry[i].clientWidth+1);
    if(i>0)expect(navGeometry[i-1].right, 'navigation buttons must not overlap').toBeLessThanOrEqual(navGeometry[i].left+1);
  }
  await expect(page.locator('#moreNav button[data-page]')).toHaveCount(6);

  const screenshotDir = testInfo.outputPath('screenshots');
  fs.mkdirSync(screenshotDir, { recursive: true });

  for (const [id] of navigationPages) {
    if (['shop', 'craft', 'profile', 'story', 'guide'].includes(id)) {
      await page.locator('.more-nav-trigger').click();
      await expect(page.locator('#moreNav')).toHaveClass(/open/);
      await page.locator(`#moreNav button[data-page="${id}"]`).click();
    } else {
      await page.locator(`.nav button[data-page="${id}"]`).click();
    }
    const panel = page.locator(`#${id}`);
    await expect(panel).toHaveClass(/active/);
    await expect(panel).toBeVisible();
    const visiblePanels = await page.locator('.panel').evaluateAll(nodes =>
      nodes.filter(node => getComputedStyle(node).display !== 'none').map(node => node.id)
    );
    expect(visiblePanels, `only the selected panel should be visible after opening "${id}"`).toEqual([id]);
    if(id==='home' && viewport.width>=900){
      const geometry=await page.evaluate(()=>{
        const story=document.querySelector('.story-home-gateway').getBoundingClientRect();
        const actions=document.querySelector('.command-home-actions').getBoundingClientRect();
        return {storyRight:story.right,actionsLeft:actions.left,storyTop:story.top,actionsTop:actions.top};
      });
      expect(geometry.storyRight, 'desktop story card must not overlap quick actions').toBeLessThanOrEqual(geometry.actionsLeft+1);
      expect(Math.abs(geometry.storyTop-geometry.actionsTop)).toBeLessThanOrEqual(2);
    }

    const dimensions = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth
    }));
    expect(
      dimensions.document,
      `horizontal overflow on screen "${id}" at ${dimensions.viewport}px`
    ).toBeLessThanOrEqual(dimensions.viewport + 1);

    await page.screenshot({
      path: path.join(screenshotDir, `${id}.png`),
      fullPage: true,
      animations: 'disabled'
    });
  }

  // Exercise the real map-to-expedition navigation as well as the bottom menu.
  await page.locator('.nav button[data-page="worldmap"]').click();
  await page.getByRole('button', { name: /Открыть экспедиции: Станция/ }).click();
  await expect(page.locator('#adventure')).toHaveClass(/active/);
  const visibleAfterExpeditionOpen = await page.locator('.panel').evaluateAll(nodes =>
    nodes.filter(node => getComputedStyle(node).display !== 'none').map(node => node.id)
  );
  expect(visibleAfterExpeditionOpen).toEqual(['adventure']);
  await expect(page.locator('#missionArea')).toContainText(/Станция|ОЖИДАНИЕ ВЫБОРА МАРШРУТА/);
  await page.screenshot({
    path: path.join(screenshotDir, 'adventure.png'),
    fullPage: true,
    animations: 'disabled'
  });

  expect(pageErrors, 'uncaught browser errors while navigating').toEqual([]);
});

test('visible local images load successfully', async ({ page }) => {
  await page.goto('/');
  await page.locator('.nav button[data-page="worldmap"]').click();
  await expect(page.locator('.city-map-art')).toBeVisible();
  await expect.poll(async () => page.locator('.city-map-art').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);

  const brokenImages = await page.locator('img').evaluateAll(images =>
    images
      .filter(img => img.complete && img.naturalWidth === 0)
      .map(img => img.getAttribute('src') || img.alt || '(image without source)')
  );
  expect(brokenImages, 'broken images already requested by the page').toEqual([]);
});

test('inventory and workshop filters preserve all gameplay actions', async ({ page }, testInfo) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');

  await page.locator('.nav button[data-page="inventory"]').click();
  await expect(page.locator('#inventoryToolbar')).toBeVisible();
  await page.locator('#inventoryFilters button[data-filter="equipment"]').click();
  await expect(page.locator('#inventoryFilters button[data-filter="equipment"]')).toHaveClass(/active/);

  const emptyGearSlot = page.locator('#equipmentSlots .gear-slot.empty').first();
  await expect(emptyGearSlot.locator('.gear-slot-copy b')).toHaveText('Пусто');
  await expect(emptyGearSlot.locator('.gear-slot-copy .muted')).toHaveText('Слот свободен');
  const emptyStatusGeometry = await emptyGearSlot.locator('.gear-slot-copy .muted').evaluate(node => {
    const status = node.getBoundingClientRect();
    const card = node.closest('.gear-slot').getBoundingClientRect();
    return {left: status.left, right: status.right, cardLeft: card.left, cardRight: card.right, width: status.width, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth};
  });
  expect(emptyStatusGeometry.width, 'empty-slot status must have usable width').toBeGreaterThan(20);
  expect(emptyStatusGeometry.left).toBeGreaterThanOrEqual(emptyStatusGeometry.cardLeft - 1);
  expect(emptyStatusGeometry.right).toBeLessThanOrEqual(emptyStatusGeometry.cardRight + 1);
  expect(emptyStatusGeometry.scrollWidth).toBeLessThanOrEqual(emptyStatusGeometry.clientWidth + 1);

  const starterJacket = page.locator('#inventoryList .item').filter({ hasText: 'Куртка новичка' });
  await expect(starterJacket.getByRole('button', { name: 'Надеть' })).toBeVisible();
  await starterJacket.getByRole('button', { name: 'Надеть' }).click();
  const equippedJacketSlot = page.locator('#equipmentSlots .gear-slot.gear-slot-body > .gear-slot-body').filter({ hasText: 'Куртка новичка' });
  await expect(equippedJacketSlot).toBeVisible();
  await expect(page.locator('#inventoryList .item').filter({ hasText: 'Куртка новичка' })).toHaveCount(0);
  await equippedJacketSlot.locator('.unequip-gear-btn').click();
  await expect(page.locator('#inventoryList .item').filter({ hasText: 'Куртка новичка' }).getByRole('button', { name: 'Надеть' })).toBeVisible();

  const artifactFilter = page.locator('#inventoryFilters button[data-filter="artifacts"]');
  await expect(artifactFilter).toBeVisible();
  if (testInfo.project.name === 'mobile-chromium') {
    const filterGeometry = await page.locator('#inventoryFilters').evaluate(node => ({
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
      rowLeft: node.getBoundingClientRect().left,
      rowRight: node.getBoundingClientRect().right,
      buttons: [...node.querySelectorAll('button')].map(button => {
        const rect = button.getBoundingClientRect();
        return {left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom};
      })
    }));
    expect(filterGeometry.scrollWidth, 'all inventory filters should fit without horizontal scrolling on mobile').toBeLessThanOrEqual(filterGeometry.clientWidth + 1);
    expect(new Set(filterGeometry.buttons.map(button => button.top)).size, 'mobile filters should wrap into multiple visible rows').toBeGreaterThan(1);
    for (const button of filterGeometry.buttons) {
      expect(button.left).toBeGreaterThanOrEqual(filterGeometry.rowLeft - 1);
      expect(button.right).toBeLessThanOrEqual(filterGeometry.rowRight + 1);
    }
  }
  await artifactFilter.click();
  await expect(artifactFilter).toHaveClass(/active/);
  await page.locator('#inventoryFilters button[data-filter="all"]').click();

  await page.locator('#inventorySearch').fill('no-such-item-vek');
  await expect(page.locator('#inventoryList')).toContainText('По выбранной категории предметов нет');
  await page.locator('#inventorySearch').fill('');
  await page.locator('#inventoryFilters button[data-filter="all"]').click();
  await expect(page.locator('#inventorySort')).toBeVisible();

  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="craft"]').click();
  await expect(page.locator('#craftFilters')).toBeVisible();
  await page.locator('#craftFilters button[data-filter="equipment"]').click();
  await expect(page.locator('#craftFilters button[data-filter="equipment"]')).toHaveClass(/active/);
  await expect(page.locator('#craftRecipes .recipe-card').first()).toBeVisible();
  await page.locator('#craftSearch').fill('Капюшон');
  await expect(page.locator('#craftRecipes .recipe-card')).toHaveCount(1);
  await expect(page.locator('#craftRecipes')).toContainText('Капюшон дозорного');
  await page.locator('#craftSearch').fill('');
  await page.locator('#craftFilters button[data-filter="all"]').click();
  await expect(page.locator('#craftRecipes .recipe-card').first()).toBeVisible();

  expect(pageErrors, 'uncaught errors while filtering inventory and workshop').toEqual([]);
});

test('combat HUD fixture stays readable and contained on mobile and desktop', async ({ page }, testInfo) => {
  await page.goto('/');
  await page.locator('.nav button[data-page="worldmap"]').click();
  await page.getByRole('button', { name: /Открыть экспедиции: Станция/ }).click();
  await expect(page.locator('#adventure')).toHaveClass(/active/);
  await page.locator('#missionArea').evaluate(root => {
    root.innerHTML = '<section class="combat-box"><div class="mission-head combat-topline">⚔️ БОЕВОЙ КОНТАКТ</div><div class="combat-enemy"><div class="combat-enemy-art" role="img" aria-label="Противник"></div><h3>Мародёр из тоннеля</h3><div class="combat-health-line"><span>СОСТОЯНИЕ ЦЕЛИ</span><b>64 / 90 HP</b></div><div class="combat-hp" role="progressbar" aria-label="Здоровье противника" aria-valuenow="64"><i style="width:71%"></i></div></div><section class="combat-player-panel" aria-label="Состояние персонажа"><div class="combat-player-heading"><span>ТВОЁ СОСТОЯНИЕ</span><b>72 / 100 HP</b></div><div class="combat-player-hp"><i style="width:72%"></i></div><div class="combat-vitals"><span>Сила <b>18</b></span><span>Защита <b>12</b></span><span>Ловкость <b>14</b></span></div></section><div class="combat-tactics"><div><small>КРИТИЧЕСКИЙ УДАР</small><b>12%</b></div><div><small>УКЛОНЕНИЕ</small><b>18%</b></div></div><div class="combat-energy"><div class="combat-energy-head"><span>ЭНЕРГИЯ</span><b>4 / 6</b></div><div class="bar"><i style="width:66%"></i></div></div><div class="combat-action-label">ТАКТИЧЕСКИЕ ДЕЙСТВИЯ</div><div class="combat-actions"><button class="event-choice">Обычная атака</button><button class="event-choice">Сильный удар</button><button class="event-choice retreat">Отступить</button></div></section>';
  });
  await expect(page.locator('.combat-player-panel')).toBeVisible();
  await expect(page.locator('.combat-hp[role="progressbar"]')).toHaveAttribute('aria-valuenow', '64');
  await expect(page.locator('.combat-actions .event-choice')).toHaveCount(3);
  const sizes = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth, combat: document.querySelector('.combat-box').getBoundingClientRect().width }));
  expect(sizes.document).toBeLessThanOrEqual(sizes.viewport + 1);
  expect(sizes.combat).toBeLessThanOrEqual(sizes.viewport + 1);
  if (testInfo.project.name === 'mobile-chromium') {
    const compact = await page.locator('.combat-box').evaluate(el => ({
      enemyArtHeight: el.querySelector('.combat-enemy-art').getBoundingClientRect().height,
      tacticsDisplay: getComputedStyle(el.querySelector('.combat-tactics')).display,
      actionColumns: getComputedStyle(el.querySelector('.combat-actions')).gridTemplateColumns.split(' ').length
    }));
    expect(compact.enemyArtHeight, 'mobile enemy art should stay compact').toBeLessThanOrEqual(120);
    expect(compact.tacticsDisplay, 'secondary combat percentages are hidden on mobile').toBe('none');
    expect(compact.actionColumns, 'mobile combat actions should use three columns').toBe(3);
  }
});

test('visual world interface uses real location artwork across game screens', async ({ page }, testInfo) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');

  const artwork = [
    '/assets/city-map.webp',
    '/assets/location-station.webp',
    '/assets/location-market.webp',
    '/assets/location-park.webp',
    '/assets/location-factory.webp'
  ];
  for (const asset of artwork) {
    const response = await page.request.get(asset);
    expect(response.ok(), `visual asset should load: ${asset}`).toBeTruthy();
  }

  const visualPanels = ['shelter', 'story', 'worldmap', 'adventure', 'inventory', 'shop', 'craft', 'profile', 'guide'];
  for (const id of visualPanels) {
    const panel = page.locator(`#${id}`);
    const background = await panel.evaluate(el => getComputedStyle(el, '::before').backgroundImage);
    expect(background, `visual scene banner on ${id}`).toContain('url(');
  }

  const homeBackground = await page.locator('.command-home-hero').evaluate(el => getComputedStyle(el).backgroundImage);
  expect(homeBackground).toContain('city-map.webp');

  if (testInfo.project.name === 'desktop-chromium') {
    const appWidth = await page.locator('.app').evaluate(el => el.getBoundingClientRect().width);
    expect(appWidth, 'desktop layout should use a wider game canvas').toBeGreaterThan(900);
  }

  expect(pageErrors, 'uncaught errors in visual world interface').toEqual([]);
});

test('personal character page is isolated from social systems',async({page})=>{
  await page.goto('/');
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="profile"]').click();
  await expect(page.locator('#profile')).toHaveClass(/active/);
  await expect(page.locator('#profile #socialPanel')).toHaveCount(0);
  await expect(page.locator('#profile #squadPanel')).toHaveCount(0);
  await expect(page.locator('#profile #characterPower')).toHaveCount(1);
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="network"]').click();
  await expect(page.locator('#network')).toHaveClass(/active/);
  await expect(page.locator('#network #socialPanel')).toHaveCount(1);
  await expect(page.locator('#playerprofile #publicProfileContent')).toHaveCount(1);
});


test('mobile home seal never overlaps the shelter title', async ({ page }) => {
  await page.goto('/');
  if ((page.viewportSize()?.width || 0) > 650) test.skip();
  const geometry = await page.evaluate(() => {
    const title = document.querySelector('.command-home-copy h1').getBoundingClientRect();
    const seal = document.querySelector('.command-home-seal').getBoundingClientRect();
    return {
      overlap: title.left < seal.right && title.right > seal.left &&
        title.top < seal.bottom && title.bottom > seal.top,
      titleRight: title.right, sealLeft: seal.left,
      titleWidth: title.width, sealWidth: seal.width
    };
  });
  expect(geometry.overlap, JSON.stringify(geometry)).toBeFalsy();
});

test('story chapter art uses a full district painting rather than the event atlas', async ({ page }, testInfo) => {
  await page.goto('/');
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="story"]').click();
  const art = page.locator('#storyContent .story-chapter-art');
  await expect(art).toBeVisible();
  const image = art.locator('img');
  await expect(image).toHaveAttribute('src', /assets\/location-station\.webp/);
  await expect.poll(() => image.evaluate(node => node.naturalWidth)).toBeGreaterThan(0);
  const geometry = await art.evaluate(node => {
    const panel = node.getBoundingClientRect();
    const image = node.querySelector('img').getBoundingClientRect();
    return { ratio: panel.width / panel.height, imageWidth: image.width, imageHeight: image.height, panelWidth: panel.width, panelHeight: panel.height };
  });
  expect(geometry.ratio).toBeGreaterThan(1.9);
  expect(geometry.imageWidth).toBeGreaterThanOrEqual(geometry.panelWidth - 2);
  expect(geometry.imageHeight).toBeGreaterThanOrEqual(geometry.panelHeight - 2);
  await art.screenshot({ path: testInfo.outputPath('story-district-art.png'), animations: 'disabled' });
});

test('active mobile combat compresses the district header without hiding navigation', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    show('adventure');
    window.openRegionFromMap('station');
    const area = document.getElementById('missionArea');
    const combat = document.createElement('div');
    combat.className = 'combat-box';
    combat.setAttribute('aria-hidden', 'true');
    area.appendChild(combat);
  });
  const card = page.locator('#missionArea .location-card');
  await expect(card).toBeVisible();
  const result = await card.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const art = node.querySelector('.atlas-mission').getBoundingClientRect();
    const mapButton = node.querySelector('.location-overlay .back');
    return {
      height: rect.height,
      columns: style.gridTemplateColumns,
      artHeight: art.height,
      mapButtonVisible: !!mapButton && getComputedStyle(mapButton).display !== 'none',
      mapButtonText: mapButton?.textContent || ''
    };
  });
  if ((page.viewportSize()?.width || 0) <= 600) {
    expect(result.height).toBeLessThan(150);
    expect(result.artHeight).toBeGreaterThan(0);
    expect(result.mapButtonVisible).toBeTruthy();
    expect(result.mapButtonText).toContain('карту');
  }
});


test('class portraits preserve their square atlas cells on phone and desktop', async ({ page }) => {
  await page.goto('/');
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="profile"]').click();
  const ratios = await page.locator('#profile .class-card .class-art').evaluateAll(nodes =>
    nodes.map(node => {
      const rect = node.getBoundingClientRect();
      return { width: rect.width, height: rect.height, ratio: rect.width / rect.height };
    })
  );
  expect(ratios).toHaveLength(4);
  for (const item of ratios) {
    expect(item.width).toBeGreaterThan(40);
    expect(item.height).toBeGreaterThan(40);
    expect(item.ratio).toBeGreaterThan(0.9);
    expect(item.ratio).toBeLessThan(1.1);
  }
});

test('shelter staff portraits render as four distinct local character dossiers', async ({ page }) => {
  await page.goto('/');
  await page.locator('.nav button[data-page="shelter"]').click();
  const portraits = await page.locator('#shelterStaff .shelter-staff-person > span.staff-portrait').evaluateAll(nodes =>
    nodes.map(node => {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        width: rect.width,
        height: rect.height,
        position: style.backgroundPosition,
        image: style.backgroundImage
      };
    })
  );
  expect(portraits).toHaveLength(4);
  expect(new Set(portraits.map(item => item.position)).size).toBe(4);
  for (const portrait of portraits) {
    expect(portrait.width).toBeGreaterThanOrEqual(60);
    expect(portrait.height).toBeGreaterThanOrEqual(80);
    expect(portrait.image).toContain('shelter-personnel-atlas.svg');
  }
});


test('boss combat portrait keeps a readable phase atlas beside the combat stats', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    show('adventure');
    const area = document.getElementById('missionArea');
    const art = window.combatArtMarkup({name:'Смотритель Нулевой платформы',boss:true,bossRegion:'station',phase:1,artIndex:0});
    area.innerHTML = '<section class="combat-box"><div class="combat-enemy">'+art+'<h3>Смотритель Нулевой платформы</h3><div class="combat-hint">ФАЗА 1 / 3 · Сбой системы</div><div class="combat-health-line"><span>СОСТОЯНИЕ ЦЕЛИ</span><b>100 / 100 HP</b></div><div class="combat-hp"><i style="width:100%"></i></div></div></section>';
  });
  const portrait = page.locator('#missionArea .boss-art');
  await expect(portrait).toBeVisible();
  const result = await page.evaluate(() => {
    const art = document.querySelector('#missionArea .boss-art');
    const enemy = art.parentElement;
    const rect = art.getBoundingClientRect();
    const title = enemy.querySelector('h3').getBoundingClientRect();
    const style = getComputedStyle(art);
    return {
      width: rect.width, height: rect.height,
      titleLeft: title.left, titleTop: title.top,
      artRight: rect.right,
      spriteSource: art.querySelector('img.combat-boss-sprite')?.getAttribute('src') || '',
      spriteDisplay: getComputedStyle(art.querySelector('img.combat-boss-sprite')).display,
      spriteWidthRatio: art.querySelector('img.combat-boss-sprite').getBoundingClientRect().width / rect.width,
      spriteHeightRatio: art.querySelector('img.combat-boss-sprite').getBoundingClientRect().height / rect.height,
      columns: getComputedStyle(enemy).gridTemplateColumns
    };
  });
  expect(result.spriteSource).toBe('./assets/boss-phase-atlas.svg');
  expect(result.spriteDisplay).toBe('block');
  expect(result.spriteWidthRatio).toBeGreaterThan(3.7);
  expect(result.spriteWidthRatio).toBeLessThan(4.2);
  expect(result.spriteHeightRatio).toBeGreaterThan(2.7);
  expect(result.spriteHeightRatio).toBeLessThan(3.2);
  expect(result.width).toBeGreaterThanOrEqual((page.viewportSize()?.width || 0) <= 600 ? 108 : 180);
  expect(result.height).toBeGreaterThanOrEqual((page.viewportSize()?.width || 0) <= 600 ? 108 : 180);
  if ((page.viewportSize()?.width || 0) <= 600) {
    expect(result.titleLeft).toBeGreaterThanOrEqual(result.artRight - 1);
  }
});


test('story briefing has no empty duplicate district banner above its text', async ({ page }) => {
  await page.goto('/');
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="story"]').click();
  const result = await page.locator('#storyContent .story-mission-card').evaluate(card => {
    const first = card.querySelector(':scope > small');
    const cardRect = card.getBoundingClientRect();
    const firstRect = first.getBoundingClientRect();
    return {
      topInset: firstRect.top - cardRect.top,
      pseudoDisplay: getComputedStyle(card, '::before').display,
      paddingTop: parseFloat(getComputedStyle(card).paddingTop)
    };
  });
  expect(result.topInset).toBeLessThanOrEqual(32);
  expect(result.pseudoDisplay).toBe('none');
});
