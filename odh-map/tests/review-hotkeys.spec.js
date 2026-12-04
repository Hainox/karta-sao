import {test,expect} from '@playwright/test';
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=','base64');
async function district(page,mode='playgrounds',delayDecision){
 const decisions=[],points=[1,2].map(n=>({point_id:'p-'+n,source_point_id:'s-'+n,park_id:'park-1',photo_id:'f-'+n,label:'Точка '+n,district:'Коптево',kind:'dp',heading:0}));
 const base={playgrounds:'/playgrounds',parks:'/parks',stairs:'/stairs/district','yard-paths':'/yard-paths/district'}[mode];
 await page.addInitScript(()=>sessionStorage.setItem('odh-map-api-user-v1',JSON.stringify({role:'prefecture_admin'})));
 await page.route('**/api/object-photo-points/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith(base+(mode==='parks'?'/review/queue':'/queue'))){
   const pending=points.filter(p=>!decisions.some(d=>d.point===p.point_id));
   return route.fulfill({json:{counts:{total:2,pending:pending.length,accepted:decisions.filter(d=>d.decision==='accepted').length,rework:0,empty:0},pending,rework:[],accepted:[],empty:[],parks:[{id:'park-1',name:'Парк',district:'Коптево',asu_ids:[]}]}});
  }
  if(path.endsWith('/review')&&route.request().method()==='POST'){
   decisions.push({point:path.split('/').at(mode==='playgrounds'?-2:-4),...route.request().postDataJSON()});if(delayDecision)await delayDecision;return route.fulfill({json:{}});
  }
  if(path.endsWith('/photo')||path.endsWith('/preview')||path.includes('/photos/'))return route.fulfill({contentType:'image/png',body:PNG});
  return route.fulfill({json:{points:[],reasons:[],counts:{total:0,pending:0,rework:0,empty:0,accepted:0},pending:[],rework:[]}});
 });
 await page.goto('http://127.0.0.1:8766/districts/review.html#'+mode);
 await page.locator('#list .object-row').first().click();
 await expect(page.locator('#objectTitle')).toContainText('Точка 1');
 return decisions;
}
for(const mode of ['playgrounds','yard-paths','stairs','parks'])test(`горячие клавиши ${mode}: пропуск без решения и A/D в русской раскладке`,async({page},testInfo)=>{
 if(mode==='parks')await page.setViewportSize({width:390,height:844});
 const decisions=await district(page,mode);
 await page.screenshot({path:testInfo.outputPath('hotkeys-'+mode+'.png'),fullPage:true});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.locator('#objectTitle').click();await page.keyboard.press('Space');
 await expect(page.locator('#objectTitle')).toContainText('Точка 2');expect(decisions).toEqual([]);
 await page.keyboard.press('KeyA');
 await expect(page.getByLabel('Частые причины возврата')).toBeFocused();await page.keyboard.press('Tab');
 await expect(page.locator('.reject-form textarea')).toBeFocused();
 await page.keyboard.type('Комментарий A D F');expect(decisions).toEqual([]);
 await page.locator('#objectTitle').click();
 await page.keyboard.press('KeyA');
 await expect.poll(()=>decisions.length).toBe(1);expect(decisions[0].decision).toBe('rejected');
 await expect(page.locator('#objectTitle')).toContainText('Точка 1');
 await page.dispatchEvent('body','keydown',{code:'KeyD',key:'в'});
 await expect.poll(()=>decisions.length).toBe(2);expect(decisions[1].decision).toBe('accepted');
});
test('горячие клавиши: одиночный левый Ctrl, увеличение и защита модального окна',async({page})=>{
 const decisions=await district(page);
 await expect(page.locator('#slotGrid .photo img')).toBeVisible();
 await page.locator('#objectTitle').click();
 await page.keyboard.press('ControlLeft+c');
 await expect(page.locator('#slotGrid .photo-angle')).toHaveText('0°');
 await page.keyboard.press('ControlRight');
 await expect(page.locator('#slotGrid .photo-angle')).toHaveText('0°');
 await page.keyboard.press('ControlLeft');
 await expect(page.locator('#slotGrid .photo-angle')).toHaveText('90°');
 await page.keyboard.press('KeyF');await expect(page.locator('#photoViewer')).toBeVisible();await page.locator('#photoViewerTitle').click();
 await page.keyboard.press('KeyD');await page.keyboard.press('Space');expect(decisions).toEqual([]);
 await page.keyboard.press('KeyF');await expect(page.locator('#photoViewer')).not.toBeVisible();
 await page.dispatchEvent('body','keydown',{code:'KeyD',key:'d',repeat:true});expect(decisions).toEqual([]);
});

test('МАФ: клавиши управляют выбранной площадкой и фото, ввод причины безопасен',async({page})=>{
 const decisions=[],sites=[1,2].map(n=>({point_id:'site-'+n,source_id:'asu-'+n,address:'Площадка '+n,district:'Аэропорт',kind:'dp'}));
 await page.addInitScript(()=>localStorage.setItem('saoPhotoToken','test-only'));
 await page.route('https://obhod-sao.ru/photo-api/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path.endsWith('/auth/me'))return route.fulfill({json:{user:{role:'prefecture_admin'}}});
  if(path.endsWith('/review/reasons'))return route.fulfill({json:{reasons:[]}});
  if(path.endsWith('/dictionaries'))return route.fulfill({json:{types:[],districts:[]}});
  if(path.endsWith('/workflow/sites'))return route.fulfill({json:{sites:sites.filter(s=>!decisions.some(d=>d.id===s.point_id))}});
  if(path.endsWith('/decision')){decisions.push({id:path.split('/').at(-2),...route.request().postDataJSON()});return route.fulfill({json:{}});}
  if(/\/photos\/photo-/.test(path))return route.fulfill({contentType:'image/png',body:PNG});
  const id=path.split('/').at(-1);
  if(path.includes('/workflow/sites/'))return route.fulfill({json:{workflow:{state:'submitted'},photos:[{id:'photo-'+id,photo_filename:'Обзор.png'}]}});
  return route.fulfill({json:{site:sites.find(s=>s.point_id===id),items:[]}});
 });
 await page.goto('http://127.0.0.1:8766/dp-sp-review/');await page.locator('.item').first().click();
 await page.locator('#detail h2').click();await page.keyboard.press('Space');
 await expect(page.locator('#detail h2')).toHaveText('Площадка 2');expect(decisions).toEqual([]);
 await expect(page.locator('.site-image')).toHaveJSProperty('naturalWidth',1);
 await page.locator('#detail h2').click();await page.keyboard.press('ControlLeft');
 await expect(page.locator('.site-image')).toHaveAttribute('data-review-angle','90');
 await page.keyboard.press('KeyF');await expect(page.locator('#viewer')).toBeVisible();
 await page.keyboard.press('KeyD');expect(decisions).toEqual([]);await page.keyboard.press('KeyF');
 await page.keyboard.press('KeyA');await expect(page.getByLabel('Частые причины возврата')).toBeFocused();await page.keyboard.press('Tab');await expect(page.locator('.review-text')).toBeFocused();
 await page.keyboard.type('Переснять A D F');expect(decisions).toEqual([]);
 await page.keyboard.press('Control+Enter');
 await expect.poll(()=>decisions.length).toBe(1);expect(decisions[0]).toMatchObject({id:'site-2',decision:'rework'});
 await expect(page.locator('#detail h2')).toHaveText('Площадка 1');
 await expect(page.locator('.site-image')).toHaveJSProperty('naturalWidth',1);
 await page.locator('#detail h2').click();await page.keyboard.press('KeyD');
 await expect.poll(()=>decisions.length).toBe(2);expect(decisions[1]).toMatchObject({id:'site-1',decision:'accepted'});
});


test('горячие клавиши: повтор и другие действия во время сохранения не отправляют второй запрос',async({page})=>{
 let release;const delay=new Promise(resolve=>{release=resolve;});
 const decisions=await district(page,'playgrounds',delay);
 await page.locator('#objectTitle').click();await page.keyboard.press('KeyD');
 await expect.poll(()=>decisions.length).toBe(1);
 await page.keyboard.press('KeyD');await page.keyboard.press('KeyA');await page.keyboard.press('Space');
 expect(decisions).toHaveLength(1);
 release();await expect(page.locator('#objectTitle')).toContainText('Точка 2');expect(decisions).toHaveLength(1);
 await page.dispatchEvent('body','keydown',{code:'KeyD',key:'d',repeat:true});expect(decisions).toHaveLength(1);
});

test('меню доработки: A → цифра → Ctrl+Enter, Esc отменяет без решения',async({page})=>{
 const decisions=await district(page,'yard-paths');
 await page.locator('#objectTitle').click();await page.keyboard.press('KeyA');
 const picker=page.getByLabel('Частые причины возврата');
 await expect(picker).toBeFocused();
 const reason=await picker.locator('option').nth(2).getAttribute('value');
 await expect(picker.locator('option').nth(2)).toContainText('2 —');
 await page.keyboard.press('Digit2');
 const comment=page.locator('.reject-form textarea');await expect(comment).toHaveValue(reason);await expect(comment).toBeFocused();
 await page.keyboard.type(' Участок 123');await page.keyboard.press('Control+Enter');
 await expect.poll(()=>decisions.length).toBe(1);expect(decisions[0]).toMatchObject({decision:'rejected',comment:reason+' Участок 123'});
 await expect(page.locator('#objectTitle')).toContainText('Точка 2');
 await page.locator('#objectTitle').click();await page.keyboard.press('KeyA');
 await expect(picker).toBeFocused();await page.keyboard.press('Escape');
 await expect(page.locator('.reject-form')).toBeHidden();expect(decisions).toHaveLength(1);
});

test('меню доработки: цифры в тексте обычные, пустой комментарий не отправляется',async({page})=>{
 const decisions=await district(page);await page.locator('#objectTitle').click();await page.keyboard.press('KeyA');
 await page.keyboard.press('Control+Enter');expect(decisions).toEqual([]);
 const comment=page.locator('.reject-form textarea');await expect(comment).toBeFocused();
 await page.keyboard.type('Дом 123, участок 9');await expect(comment).toHaveValue('Дом 123, участок 9');
 await page.keyboard.press('Escape');await expect(page.locator('.reject-form')).toBeHidden();
 await expect(comment).toHaveValue('Дом 123, участок 9');expect(decisions).toEqual([]);
 await expect(page.locator('#objectTitle')).toBeFocused();await page.keyboard.press('Space');await expect(page.locator('#objectTitle')).toContainText('Точка 2');expect(decisions).toEqual([]);
});

test('меню доработки: удержание цифры и Ctrl+Enter не дублирует текст и запрос',async({page})=>{
 let release;const delay=new Promise(resolve=>{release=resolve;});const decisions=await district(page,'playgrounds',delay);
 await page.locator('#objectTitle').click();await page.keyboard.press('KeyA');
 const reason=await page.getByLabel('Частые причины возврата').locator('option').nth(1).getAttribute('value');
 await page.keyboard.down('Digit1');await page.keyboard.down('Digit1');await page.keyboard.up('Digit1');
 await expect(page.locator('.reject-form textarea')).toHaveValue(reason);
 await page.keyboard.press('Control+Enter');await expect.poll(()=>decisions.length).toBe(1);
 await page.keyboard.press('Control+Enter');expect(decisions).toHaveLength(1);
 release();await expect(page.locator('#objectTitle')).toContainText('Точка 2');expect(decisions).toHaveLength(1);
});

test('меню доработки: поздняя история не меняет номера начатого выбора',async({page})=>{
 let release;const delay=new Promise(resolve=>{release=resolve;});
 await page.route('**/review/reasons?*',async route=>{await delay;await route.fulfill({json:{reasons:[{text:'Новая частая причина',count:10}]}});});
 await district(page);await page.locator('#objectTitle').click();await page.keyboard.press('KeyA');
 const picker=page.getByLabel('Частые причины возврата'),before=await picker.locator('option').allTextContents();
 const response=page.waitForResponse('**/review/reasons?*');release();await(await response).finished();
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 expect(await picker.locator('option').allTextContents()).toEqual(before);
 const second=await picker.locator('option').nth(2).getAttribute('value');
 await picker.dispatchEvent('keydown',{code:'Numpad2',key:'2'});await expect(page.locator('.reject-form textarea')).toHaveValue(second);
});
