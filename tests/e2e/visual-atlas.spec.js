const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.__VEK_TEST_MODE__ = true;
    localStorage.setItem('vek-demo-save', JSON.stringify({ tutorialCompleted: true, tutorialStep: 0 }));
  });
  await page.route('https://telegram.org/**', route => route.fulfill({
    status: 200, contentType: 'application/javascript', body: ''
  }));
});

test('illustration atlases contain the complete authored artwork', async ({ page }) => {
  await page.goto('/');
  const assets = [
    ['/assets/combat-atlas.svg', 16],
    ['/assets/expedition-atlas.svg', 20],
    ['/assets/shelter-personnel-atlas.svg', 4]
  ];
  for (const [url, expectedFrames] of assets) {
    const response = await page.request.get(url);
    expect(response.ok(), url).toBeTruthy();
    const source = await response.text();
    expect((source.match(/<g transform="translate\(/g) || []).length, url).toBe(expectedFrames);
  }
  const bossResponse = await page.request.get('/assets/boss-phase-atlas.svg');
  expect(bossResponse.ok()).toBeTruthy();
  const bossSource = await bossResponse.text();
  const frameData = await page.evaluate(source => {
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
    return [...doc.querySelectorAll('g[data-boss]')].map(frame => ({
      boss: frame.getAttribute('data-boss'),
      phase: Number(frame.getAttribute('data-phase')),
      anatomy: frame.querySelector('g')?.innerHTML
    }));
  }, bossSource);
  expect(frameData).toHaveLength(12);
  expect(new Set(frameData.map(frame => frame.boss)).size).toBe(4);
  for (const boss of new Set(frameData.map(frame => frame.boss))) {
    const phases = frameData.filter(frame => frame.boss === boss);
    expect(phases.map(frame => frame.phase).sort()).toEqual([1, 2, 3]);
    expect(new Set(phases.map(frame => frame.anatomy)).size).toBe(3);
  }
});

test('combat art selects the correct enemy region and boss phase atlas', async ({ page }) => {
  await page.goto('/');
  const mapping = await page.evaluate(() => {
    const normal = [0, 4, 8, 12].map(index => {
      const host = document.createElement('div');
      host.innerHTML = window.combatArtMarkup({ name: 'Проверка', artIndex: index });
      return [...host.firstElementChild.classList];
    });
    const boss = document.createElement('div');
    boss.innerHTML = window.combatArtMarkup({
      name: 'Босс', artIndex: 15, boss: true, bossRegion: 'factory', phase: 3
    });
    return { normal, boss: [...boss.firstElementChild.classList], phase: boss.firstElementChild.dataset.bossPhase };
  });
  for (const [i, region] of ['enemy-station', 'enemy-market', 'enemy-park', 'enemy-factory'].entries()) {
    expect(mapping.normal[i]).toContain(region);
  }
  expect(mapping.boss).toContain('boss-art');
  expect(mapping.boss).toContain('boss-factory');
  expect(mapping.boss).toContain('boss-phase-3');
  expect(mapping.phase).toBe('3');
});

test('all twenty expedition scene combinations resolve to unique atlas frames', async ({ page }) => {
  await page.goto('/');
  const frames = await page.evaluate(() => {
    const result = [];
    for (const region of ['station', 'market', 'park', 'factory']) {
      for (let point = 1; point <= 5; point += 1) {
        const art = document.createElement('span');
        art.className = 'mission-option-art mission-art-' + region + ' mission-point-' + point;
        document.body.appendChild(art);
        const style = getComputedStyle(art);
        result.push({
          image: style.backgroundImage,
          x: style.backgroundPositionX,
          y: style.backgroundPositionY
        });
        art.remove();
      }
    }
    return result;
  });
  expect(frames).toHaveLength(20);
  expect(frames.every(frame => frame.image.includes('expedition-atlas.svg'))).toBeTruthy();
  expect(new Set(frames.map(frame => frame.x + '|' + frame.y)).size).toBe(20);
});


test('survivor portrait and six equipment slots use the published local artwork', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(() => {
    window.renderCharacter?.();
    const profile = document.getElementById('profileArt');
    const inventory = document.getElementById('inventoryAvatar');
    return {
      profileClass: profile?.classList.contains('has-portrait'),
      inventoryClass: inventory?.classList.contains('has-portrait'),
      profileBackground: getComputedStyle(profile).backgroundImage,
      inventoryBackground: getComputedStyle(inventory).backgroundImage,
      equipmentSlots: document.querySelectorAll('#inventory .gear-slot:not(.artifact-gear-slot)').length
    };
  });
  expect(result.profileClass).toBeTruthy();
  expect(result.inventoryClass).toBeTruthy();
  expect(result.profileBackground).toContain('survivor-operative.webp');
  expect(result.inventoryBackground).toContain('survivor-operative.webp');
  expect(result.equipmentSlots).toBe(6);
});


test('normal combat enemy atlas backgrounds resolve and render for all sixteen cells', async ({ page }, testInfo) => {
  const failedRequests = [];
  page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const atlasUrl = new URL('./assets/combat-atlas.svg', location.href).href;
    const response = await fetch(atlasUrl, { cache: 'no-store' });
    const source = await response.text();
    const image = new Image();
    image.src = atlasUrl;
    await image.decode();

    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let opaque = 0;
    let luminanceMin = 255;
    let luminanceMax = 0;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] > 0) {
        opaque += 1;
        const luminance = Math.round(pixels[i - 1] * .2126 + pixels[i - 2] * .7152 + pixels[i - 3] * .0722);
        luminanceMin = Math.min(luminanceMin, luminance);
        luminanceMax = Math.max(luminanceMax, luminance);
      }
    }

    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:-10000px;top:0;width:180px;display:grid;grid-template-columns:repeat(4,180px);';
    const cells = [];
    for (let index = 0; index < 16; index += 1) {
      const art = document.createElement('div');
      art.className = 'combat-enemy-art enemy-art-' + index + (index < 4 ? ' enemy-station' : index < 8 ? ' enemy-market' : index < 12 ? ' enemy-park' : ' enemy-factory');
      art.dataset.artIndex = String(index);
      host.appendChild(art);
      const style = getComputedStyle(art);
      const rect = art.getBoundingClientRect();
      cells.push({
        index,
        backgroundImage: style.backgroundImage,
        backgroundSize: style.backgroundSize,
        backgroundRepeat: style.backgroundRepeat,
        width: rect.width,
        height: rect.height
      });
    }
    document.body.appendChild(host);
    return {
      status: response.status,
      contentType: response.headers.get('content-type'),
      sourceHasSvg: source.trimStart().startsWith('<svg'),
      imageWidth: image.naturalWidth,
      imageHeight: image.naturalHeight,
      opaquePixels: opaque,
      luminanceRange: luminanceMax - luminanceMin,
      cells
    };
  });

  expect(result.status, 'combat atlas HTTP status').toBe(200);
  expect(result.contentType || '').toMatch(/image\/svg\+xml|text\/xml|application\/xml/);
  expect(result.sourceHasSvg).toBeTruthy();
  expect(result.imageWidth).toBe(1200);
  expect(result.imageHeight).toBe(1200);
  expect(result.opaquePixels).toBeGreaterThan(100000);
  expect(result.luminanceRange, 'atlas must contain visible tonal detail, not a blank black image').toBeGreaterThan(30);
  expect(result.cells).toHaveLength(16);
  for (const cell of result.cells) {
    expect(cell.backgroundImage, 'enemy cell ' + cell.index + ' must use the local atlas').toContain('combat-atlas.svg');
    expect(cell.backgroundSize, 'enemy cell ' + cell.index + ' must scale the 4x4 atlas').toBe('400% 400%');
    expect(cell.backgroundRepeat).toBe('no-repeat');
    expect(cell.width).toBeGreaterThan(0);
    expect(cell.height).toBeGreaterThan(0);
  }
  expect(failedRequests.filter(request => request.url.includes('combat-atlas.svg')), 'combat atlas requests must not fail').toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('combat-atlas-cells.png'), fullPage: false });
});
