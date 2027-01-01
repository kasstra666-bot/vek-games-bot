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
      return {
        classes: [...host.firstElementChild.classList],
        src: host.firstElementChild.querySelector('img')?.getAttribute('src') || ''
      };
    });
    const boss = document.createElement('div');
    boss.innerHTML = window.combatArtMarkup({
      name: 'Босс', artIndex: 15, boss: true, bossRegion: 'factory', phase: 3
    });
    return { normal, boss: [...boss.firstElementChild.classList], phase: boss.firstElementChild.dataset.bossPhase };
  });
  for (const [i, region] of ['enemy-station', 'enemy-market', 'enemy-park', 'enemy-factory'].entries()) {
    expect(mapping.normal[i].classes).toContain(region);
  }
  expect(mapping.normal.map(item => item.src)).toEqual([
    './assets/enemies/enemy-01.svg',
    './assets/enemies/enemy-05.svg',
    './assets/enemies/enemy-09.svg',
    './assets/enemies/enemy-13.svg'
  ]);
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


test('all sixteen individual combat creature illustrations load and render', async ({ page }, testInfo) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const host=document.createElement('div');
    host.id='enemy-atlas-visual-check';
    host.style.cssText='position:fixed;left:0;top:0;z-index:999999;width:100vw;height:100vh;overflow:auto;background:#080d0b;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;padding:12px;box-sizing:border-box';
    document.body.appendChild(host);
    const records=[];
    for(let index=0;index<16;index+=1){
      const frame=document.createElement('div');
      frame.style.cssText='height:190px;min-width:0;border:1px solid #777;border-radius:10px;overflow:hidden;background:#101914';
      const image=document.createElement('img');
      image.src='./assets/enemies/enemy-'+String(index+1).padStart(2,'0')+'.svg';
      image.alt='Enemy '+(index+1);
      image.style.cssText='width:100%;height:100%;object-fit:contain';
      frame.appendChild(image);host.appendChild(frame);
      await image.decode();
      const canvas=document.createElement('canvas');
      canvas.width=300;canvas.height=300;
      const context=canvas.getContext('2d',{willReadFrequently:true});
      context.drawImage(image,0,0,300,300);
      const pixels=context.getImageData(0,0,300,300).data;
      let paintedPixels=0;
      for(let offset=3;offset<pixels.length;offset+=4){if(pixels[offset]>0)paintedPixels+=1;}
      records.push({index,src:image.getAttribute('src'),width:image.naturalWidth,height:image.naturalHeight,complete:image.complete,paintedPixels});
    }
    return records;
  });
  expect(result).toHaveLength(16);
  for(const item of result){
    expect(item.complete).toBeTruthy();
    expect(item.width).toBe(600);
    expect(item.height).toBe(600);
    expect(item.paintedPixels, 'enemy illustration '+(item.index+1)+' must paint visible pixels').toBeGreaterThan(1000);
    expect(item.src).toContain('/assets/enemies/enemy-');
  }
  await page.locator('#enemy-atlas-visual-check').screenshot({path:testInfo.outputPath('combat-atlas-cells.png'),animations:'disabled'});
});


test('district hero panels use the full-resolution local paintings', async ({ page }) => {
  await page.goto('/');
  const regions = ['station', 'market', 'park', 'factory'];
  const styles = await page.evaluate(regions => regions.map(region => {
    const node = document.createElement('div');
    node.className = 'atlas-mission ' + region;
    document.querySelector('#adventure')?.appendChild(node);
    const style = getComputedStyle(node);
    const result = { region, image: style.backgroundImage, size: style.backgroundSize };
    node.remove();
    return result;
  }), regions);
  for (const item of styles) {
    expect(item.image).toContain('location-' + item.region + '.webp');
    expect(item.size).toBe('cover');
    const response = await page.request.get('/assets/location-' + item.region + '.webp');
    expect(response.ok(), item.region + ' district painting').toBeTruthy();
  }
});


test('live combat markup maps each enemy to its unique authored local portrait', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const records = [];
    for (let index = 0; index < 16; index += 1) {
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-10000px;top:0;width:120px;height:120px;overflow:hidden';
      host.innerHTML = window.combatArtMarkup({ name: 'Тест', artIndex: index });
      document.body.appendChild(host);
      const image = host.querySelector('img.combat-enemy-sprite');
      await image.decode();
      records.push({
        index,
        src: image.getAttribute('src'),
        width: image.naturalWidth,
        height: image.naturalHeight
      });
      host.remove();
    }
    return records;
  });
  expect(result).toHaveLength(16);
  expect(new Set(result.map(item => item.src)).size).toBe(16);
  for (const item of result) {
    expect(item.src).toBe('./assets/enemies/enemy-' + String(item.index + 1).padStart(2, '0') + '.svg');
    expect(item.width).toBe(600);
    expect(item.height).toBe(600);
  }
});

test('all twelve boss phase portraits render one correctly cropped atlas cell', async ({ page }, testInfo) => {
  await page.goto('/');
  await page.evaluate(() => show('adventure'));
  const result = await page.evaluate(async () => {
    const host = document.createElement('section');
    host.id = 'boss-phase-visual-check';
    host.style.cssText = 'position:fixed;inset:0;z-index:999999;overflow:auto;background:#080d0b;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;padding:12px;box-sizing:border-box;align-content:start';
    document.querySelector('#adventure').appendChild(host);
    const records = [];
    const expectedColumn = {station:0,market:1,park:2,factory:3};
    for (const [region, bossName] of [['station','Нулевой сигнал'],['market','Стеклянная вдова'],['park','Корневой святой'],['factory','Колосс печи']]) {
      for (let phase = 1; phase <= 3; phase += 1) {
        const card = document.createElement('article');
        card.style.cssText = 'min-width:0;padding:6px;border:1px solid #6b765d;border-radius:8px;background:#172019;color:#eee8d4;font:10px system-ui';
        const title = document.createElement('b');
        title.textContent = region.toUpperCase() + ' · ФАЗА ' + phase;
        title.style.cssText = 'display:block;margin-bottom:5px';
        card.appendChild(title);
        const markup = document.createElement('div');
        markup.innerHTML = window.combatArtMarkup({name:bossName,boss:true,bossRegion:region,phase,artIndex:0});
        const art = markup.firstElementChild;
        art.style.cssText += ';width:100%;height:auto;min-height:0;aspect-ratio:1/1';
        card.appendChild(art);
        host.appendChild(card);
        const sprite=art.querySelector('img.combat-boss-sprite');
        await sprite.decode();
        const rect=art.getBoundingClientRect(),imageRect=sprite.getBoundingClientRect(),style=getComputedStyle(sprite);
        records.push({
          region,phase,
          src:sprite.getAttribute('src'),
          naturalWidth:sprite.naturalWidth,naturalHeight:sprite.naturalHeight,
          display:style.display,
          imageWidthRatio:imageRect.width/rect.width,
          imageHeightRatio:imageRect.height/rect.height,
          offsetX:parseFloat(sprite.style.getPropertyValue('--boss-x')),
          offsetY:parseFloat(sprite.style.getPropertyValue('--boss-y')),
          expectedX:-expectedColumn[region]*25,
          expectedY:-(phase-1)*100/3,
          frameArea:Math.round(rect.width*rect.height)
        });
      }
    }
    return records;
  });
  expect(result).toHaveLength(12);
  for (const item of result) {
    expect(item.src).toBe('./assets/boss-phase-atlas.svg');
    expect(item.naturalWidth).toBe(1200);
    expect(item.naturalHeight).toBe(900);
    expect(item.display).toBe('block');
    expect(item.imageWidthRatio).toBeGreaterThan(3.7);
    expect(item.imageWidthRatio).toBeLessThan(4.2);
    expect(item.imageHeightRatio).toBeGreaterThan(2.7);
    expect(item.imageHeightRatio).toBeLessThan(3.2);
    expect(item.offsetX).toBeCloseTo(item.expectedX,2);
    expect(item.offsetY).toBeCloseTo(item.expectedY,2);
    expect(item.frameArea).toBeGreaterThan(5000);
  }
  await page.locator('#boss-phase-visual-check').screenshot({
    path:testInfo.outputPath('boss-phase-atlas-12-portraits.png'),
    animations:'disabled'
  });
});


test('the 360-piece equipment catalog renders illustrated gear and a visible equipped rig', async ({ page }) => {
  await page.goto('/');
  await page.locator('.more-nav-trigger').click();
  await page.locator('#moreNav button[data-page="profile"]').click();
  const result = await page.evaluate(() => {
    window.renderCharacter?.();
    const art = gearCatalog.map(item => gearIllustration(itemInfo[item.id], item.id));
    const avatar = document.querySelector('#profileArt .character-silhouette');
    const avatarStyle = avatar ? getComputedStyle(avatar) : null;
    return {
      catalogCount: gearCatalog.length,
      uniqueIds: new Set(gearCatalog.map(item => item.id)).size,
      svgCount: art.filter(markup => markup.includes('<svg')).length,
      distinctArtwork: new Set(art).size,
      avatarOpacity: Number(avatarStyle?.opacity || 0),
      avatarWidth: avatar?.getBoundingClientRect().width || 0,
      portraitWidth: document.getElementById('profileArt')?.getBoundingClientRect().width || 0
    };
  });
  expect(result.catalogCount).toBe(360);
  expect(result.uniqueIds).toBe(360);
  expect(result.svgCount).toBe(360);
  expect(result.distinctArtwork).toBe(360);
  expect(result.avatarOpacity).toBeGreaterThanOrEqual(0.7);
  expect(result.avatarWidth).toBeGreaterThan(result.portraitWidth * 0.4);
});
