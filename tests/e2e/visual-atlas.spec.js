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
