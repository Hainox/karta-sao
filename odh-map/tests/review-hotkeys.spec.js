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
 await page.keyboard.press('KeyA');await expect(page.locator('.review-text')).toBeFocused();
 await page.keyboard.type('Переснять A D F');expect(decisions).toEqual([]);
 await page.locator('#detail h2').click();await page.keyboard.press('KeyA');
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
