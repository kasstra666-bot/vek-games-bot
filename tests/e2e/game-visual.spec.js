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
  await expect(page.locator('#moreNav button[data-page]')).toHaveCount(5);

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

test('inventory and workshop filters preserve all gameplay actions', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');

  await page.locator('.nav button[data-page="inventory"]').click();
  await expect(page.locator('#inventoryToolbar')).toBeVisible();
  await expect(page.locator('#equipmentSlots .gear-slot')).toHaveCount(6);
  const equipmentGrid = await page.locator('#equipmentSlots').evaluate(el => getComputedStyle(el).gridTemplateColumns);
  expect(equipmentGrid.split(' ').length, 'six equipment slots should render as a compact two-column grid').toBe(2);
  await page.locator('#inventoryFilters button[data-filter="equipment"]').click();
  await expect(page.locator('#inventoryFilters button[data-filter="equipment"]')).toHaveClass(/active/);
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

test('combat HUD fixture stays readable and contained on mobile and desktop', async ({ page }) => {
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
});

test('combat creature atlas maps twelve enemies to district-specific visual frames', async ({ page }) => {
  await page.goto('/');
  const atlasResponse = await page.request.get('/assets/combat-atlas.svg');
  expect(atlasResponse.ok()).toBeTruthy();
  const atlasSource = await atlasResponse.text();
  expect((atlasSource.match(/<g transform="translate\(/g) || []).length).toBe(16);

  const frames = await page.evaluate(() => {
    const regions = [
      ['enemy-station', [0, 1, 2]],
      ['enemy-market', [4, 5, 6]],
      ['enemy-park', [8, 9, 10]],
      ['enemy-factory', [12, 13, 14]]
    ];
    return regions.flatMap(([regionClass, indices]) => indices.map(index => {
      const holder = document.createElement('div');
      holder.innerHTML = window.combatArtMarkup({ name: 'Проверка атласа', artIndex: index });
      const art = holder.firstElementChild;
      return {
        index: Number(art.dataset.artIndex),
        kind: art.dataset.artKind,
        regionClass: [...art.classList].find(name => name.startsWith('enemy-')),
        position: art.style.backgroundPosition
      };
    }));
  });

  expect(frames).toHaveLength(12);
  expect(new Set(frames.map(frame => frame.position)).size).toBe(12);
  for (const frame of frames) {
    expect(frame.kind).toBe('enemy');
    expect(frame.regionClass).toBeTruthy();
  }
  expect(frames.filter(frame => frame.regionClass === 'enemy-station')).toHaveLength(3);
  expect(frames.filter(frame => frame.regionClass === 'enemy-market')).toHaveLength(3);
  expect(frames.filter(frame => frame.regionClass === 'enemy-park')).toHaveLength(3);
  expect(frames.filter(frame => frame.regionClass === 'enemy-factory')).toHaveLength(3);

  const bosses = await page.evaluate(() => [3, 7, 11, 15].map((index, i) => {
    const holder = document.createElement('div');
    holder.innerHTML = window.combatArtMarkup({
      name: 'Босс атласа', artIndex: index, boss: true,
      bossRegion: ['station', 'market', 'park', 'factory'][i], phase: 1
    });
    const art = holder.firstElementChild;
    return { kind: art.dataset.artKind, boss: art.classList.contains('boss-art') };
  }));
  expect(bosses).toEqual([
    { kind: 'boss', boss: true },
    { kind: 'boss', boss: true },
    { kind: 'boss', boss: true },
    { kind: 'boss', boss: true }
  ]);
});

test('story chapter renders its NPC dossier without changing story progression', async ({ page }) => {
  await page.goto('/');
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="story"]').click();
  await expect(page.locator('#storyContent .story-cast-strip')).toBeVisible();
  await expect(page.locator('#storyContent .story-cast-copy')).toContainText('РАДИОРАЗВЕДЧИЦА');
  await expect(page.locator('#storyContent .story-cast-portrait')).toHaveAttribute('aria-label', /Ирма/);
  await expect(page.locator('#storyContent .story-mission-card')).toBeVisible();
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
    '/assets/location-factory.webp',
    '/assets/combat-atlas.svg',
    '/assets/expedition-atlas.svg',
    '/assets/boss-phase-atlas.svg',
    '/assets/shelter-personnel-atlas.svg'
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

test('signal-room atmosphere adds layered map and combat framing with reduced-motion support', async ({ page }) => {
  await page.goto('/');
  const heroFx = await page.locator('.command-home-hero').evaluate(el => ({
    overlay: getComputedStyle(el, '::after').content,
    beacon: getComputedStyle(el.querySelector('.command-home-top b'), '::before').animationName
  }));
  expect(heroFx.overlay).not.toBe('none');
  expect(heroFx.beacon).toBe('vek-signal-pulse');

  await page.locator('.nav button[data-page="worldmap"]').click();
  const mapFx = await page.locator('.city-map').evaluate(el => getComputedStyle(el, '::after').content);
  expect(mapFx).not.toBe('none');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reducedBeacon = await page.locator('.command-home-top b').evaluate(el => getComputedStyle(el, '::before').animationName);
  expect(reducedBeacon).toBe('none');
});

test('four bosses have distinct anatomy and three visibly evolving phase designs', async ({ page }) => {
  await page.goto('/');
  const frames = await page.evaluate(async () => {
    const response = await fetch('/assets/boss-phase-atlas.svg');
    const source = await response.text();
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
    return [...doc.querySelectorAll('g[data-boss]')].map(frame => ({
      boss: frame.getAttribute('data-boss'),
      phase: Number(frame.getAttribute('data-phase')),
      anatomy: frame.querySelector('g')?.innerHTML
    }));
  });
  expect(frames).toHaveLength(12);
  const bosses = ['signal-eater', 'glass-widow', 'root-saint', 'furnace-colossus'];
  for (const boss of bosses) {
    const phases = frames.filter(frame => frame.boss === boss);
    expect(phases.map(frame => frame.phase).sort()).toEqual([1, 2, 3]);
    expect(new Set(phases.map(frame => frame.anatomy)).size).toBe(3);
  }
  expect(new Set(frames.map(frame => frame.boss)).size).toBe(4);
});

test('all twenty investigation thumbnails use distinct district and point scenes', async ({ page }) => {
  await page.goto('/');
  const frames = await page.evaluate(() => {
    const regions = ['station', 'market', 'park', 'factory'];
    const frames = [];
    for (const region of regions) {
      for (let point = 1; point <= 5; point += 1) {
        const art = document.createElement('span');
        art.className = 'mission-option-art mission-art-' + region + ' mission-point-' + point;
        document.body.appendChild(art);
        const style = getComputedStyle(art);
        frames.push({
          region,
          point,
          image: style.backgroundImage,
          x: style.backgroundPositionX,
          y: style.backgroundPositionY
        });
        art.remove();
      }
    }
    return frames;
  });
  expect(frames).toHaveLength(20);
  expect(frames.every(frame => frame.image.includes('expedition-atlas.svg'))).toBeTruthy();
  expect(new Set(frames.map(frame => frame.x + '|' + frame.y)).size).toBe(20);
  for (const region of ['station', 'market', 'park', 'factory']) {
    expect(frames.filter(frame => frame.region === region)).toHaveLength(5);
  }
});


test('trade terminal and crafting cards remain readable and tappable on narrow screens', async ({ page }) => {
  await page.goto('/');
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="shop"]').click();
  await expect(page.locator('.shop-tabs')).toBeVisible();
  await expect(page.locator('.shop-tabs .shop-tab')).toHaveCount(3);
  const tabs = await page.locator('.shop-tabs .shop-tab').evaluateAll(nodes => nodes.map(node => ({
    height: node.getBoundingClientRect().height,
    width: node.getBoundingClientRect().width
  })));
  for (const tab of tabs) {
    expect(tab.height, 'shop tabs should remain easy to tap').toBeGreaterThanOrEqual(44);
    expect(tab.width, 'shop tabs should keep a usable width').toBeGreaterThan(65);
  }

  await page.locator('#shopMarketTab').click();
  await expect(page.locator('#shopMarketPanel')).toBeVisible();
  const marketFields = await page.locator('.market-create :is(select,input)').evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }));
  for (const field of marketFields) {
    expect(field.width, 'market fields must not collapse').toBeGreaterThan(60);
    expect(field.height, 'market fields must remain touch-friendly').toBeGreaterThanOrEqual(36);
  }
  const marketWidth = await page.locator('#shopMarketPanel').evaluate(el => ({
    panel: el.getBoundingClientRect().width,
    scroll: el.scrollWidth
  }));
  expect(marketWidth.scroll, 'market panel must not create horizontal overflow').toBeLessThanOrEqual(marketWidth.panel + 1);

  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="craft"]').click();
  const firstRecipe = page.locator('#craftRecipes .recipe-card').first();
  await expect(firstRecipe).toBeVisible();
  const craftButton = firstRecipe.locator('.craft-btn');
  await expect(craftButton).toBeVisible();
  const craftButtonHeight = await craftButton.evaluate(el => el.getBoundingClientRect().height);
  expect(craftButtonHeight, 'craft action should remain easy to tap').toBeGreaterThanOrEqual(44);
});


test('skill branch stays expanded after an online-style tree refresh on upgrade', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('vek-demo-save', JSON.stringify({
      tutorialCompleted: true,
      tutorialStep: 0,
      skillPoints: 1,
      skills: {}
    }));
  });
  await page.goto('/');
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="profile"]').click();

  const assault = page.locator('#skillTree details.talent-branch[data-branch="assault"]');
  await assault.locator('summary').click();
  await expect(assault).toHaveAttribute('open', '');
  const upgrade = assault.locator('.skill-card button').first();
  await expect(upgrade).toHaveText('УЛУЧШИТЬ');
  await upgrade.click();

  await expect(assault).toHaveAttribute('open', '');
  await expect(assault.locator('.skill-card').first()).toContainText('Ур. 1/5');
  await expect(page.locator('#skillPoints')).toHaveText('0');
  await expect(assault).toHaveAttribute('open', '');
});

 
test('shelter facilities and personnel dossiers fit mobile screens', async ({ page }) => {
  await page.goto('/');
  await page.locator('.nav button[data-page="shelter"]').click();
  await expect(page.locator('#shelter')).toHaveClass(/active/);
  await expect(page.locator('#shelterFacilities .shelter-facility')).toHaveCount(4);
  await expect(page.locator('#shelterStaff .shelter-staff-card')).toHaveCount(4);
  await expect(page.locator('#shelterStaff .staff-portrait')).toHaveCount(4);
  const portraitLabels = await page.locator('#shelterStaff .staff-portrait').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('aria-label'))
  );
  expect(new Set(portraitLabels).size, 'each shelter specialist should have a distinct portrait label').toBe(4);
  const bounds = await page.locator('#shelter .shelter-section').evaluate(el => ({
    width: el.getBoundingClientRect().width,
    scroll: el.scrollWidth
  }));
  expect(bounds.scroll, 'shelter content must not overflow horizontally').toBeLessThanOrEqual(bounds.width + 1);
  const staffCard = page.locator('#shelterStaff .shelter-staff-card').first();
  await expect(staffCard.locator('.staff-portrait')).toBeVisible();
  const portrait = await staffCard.locator('.staff-portrait').evaluate(el => ({
    width: el.getBoundingClientRect().width,
    height: el.getBoundingClientRect().height
  }));
  expect(portrait.width).toBeGreaterThanOrEqual(68);
  expect(portrait.height).toBeGreaterThanOrEqual(80);
});

test('operative dossier social, arena and squad controls stay usable on mobile', async ({ page }) => {
  await page.goto('/');
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="profile"]').click();

  await expect(page.locator('#socialPanel')).toBeVisible();
  await expect(page.locator('#pvpPanel')).toBeVisible();
  await expect(page.locator('#squadPanel')).toBeVisible();
  await expect(page.locator('#friendCodeInput')).toBeVisible();
  await expect(page.locator('#pvpQueueJoin')).toBeVisible();

  const profile = await page.locator('#profile').evaluate(el => ({
    width: el.clientWidth,
    scroll: el.scrollWidth
  }));
  expect(profile.scroll, 'operative dossier must not overflow horizontally').toBeLessThanOrEqual(profile.width + 1);

  const controls = await page.locator('#socialPanel .social-add-row input, #socialPanel .social-add-row button, #pvpPanel button, #pvpPanel select, #squadPanel button, #squadPanel input').evaluateAll(nodes =>
    nodes.filter(node => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' &&
        rect.width > 0 && rect.height > 0;
    }).map(node => ({
      name: node.id || node.tagName,
      width: node.getBoundingClientRect().width,
      height: node.getBoundingClientRect().height
    }))
  );
  expect(controls.length).toBeGreaterThanOrEqual(7);
  for (const control of controls) {
    expect(control.width, control.name + ' must remain wide enough to tap').toBeGreaterThanOrEqual(44);
    expect(control.height, control.name + ' must remain touch-friendly').toBeGreaterThanOrEqual(40);
  }
});

test('city map district controls remain distinct, reachable and touch-friendly', async ({ page }) => {
  await page.goto('/');
  await page.locator('.nav button[data-page="worldmap"]').click();
  const map = page.locator('#worldmap .city-map');
  await expect(map).toBeVisible();
  await expect(map.locator('.map-sector')).toHaveCount(4);

  const sectors = await map.locator('.map-sector').evaluateAll(nodes => {
    const mapRect = document.querySelector('#worldmap .city-map').getBoundingClientRect();
    return nodes.map(node => {
      const rect = node.getBoundingClientRect();
      return {
        label: node.getAttribute('aria-label'),
        width: rect.width,
        height: rect.height,
        insideMap: rect.left >= mapRect.left && rect.right <= mapRect.right + 1 &&
          rect.top >= mapRect.top && rect.bottom <= mapRect.bottom + 1
      };
    });
  });
  expect(new Set(sectors.map(sector => sector.label)).size).toBe(4);
  for (const sector of sectors) {
    expect(sector.label, 'each district needs an accessible name').toBeTruthy();
    expect(sector.width, sector.label + ' must be wide enough to tap').toBeGreaterThanOrEqual(44);
    expect(sector.height, sector.label + ' must be tall enough to tap').toBeGreaterThanOrEqual(44);
    expect(sector.insideMap, sector.label + ' must stay inside the map artwork').toBeTruthy();
  }

  const firstSector = map.locator('.map-sector').first();
  await firstSector.focus();
  await expect(firstSector).toBeFocused();
  await expect(firstSector).toHaveAttribute('aria-label', /Открыть экспедиции/);
});
