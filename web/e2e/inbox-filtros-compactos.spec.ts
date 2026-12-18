import {test,expect} from '@playwright/test';
import {entrar} from './apoio/sessao';
test('filtros compactos em computador',async({page,request},info)=>{
 test.skip(info.project.name!=='computador');
 await request.post('http://127.0.0.1:54399/controle/reiniciar-inbox');
 await entrar(page,'inbox');
 for(const [width,height] of [[1024,768],[1280,800],[1440,900],[1920,1080]]){
  await page.setViewportSize({width:width!,height:height!}); await page.goto('/inbox');
  const search=page.getByLabel('Buscar conversa'); const chip=page.getByLabel('Ver por chip');
  await expect(search).toBeVisible(); await expect(chip).toBeVisible();
  expect((await search.boundingBox())?.y).toBe((await chip.boundingBox())?.y);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await chip.selectOption({label:'Suporte'});
  await expect(page).toHaveURL(/chip=/);
  await search.fill('carla'); await search.press('Enter'); await expect(page).toHaveURL(/busca=carla/);
  await expect(page.getByRole('link',{name:/Carla Dias/})).toBeVisible();
 }
});
