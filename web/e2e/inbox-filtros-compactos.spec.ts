import { expect, test } from '@playwright/test';
import { entrar } from './apoio/sessao';

test('filtros compactos em computador', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'computador');
  await request.post('http://127.0.0.1:54399/controle/reiniciar-inbox');
  await entrar(page, 'inbox');

  for (const [width, height] of [[1024, 768], [1280, 800], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width: width!, height: height! });
    await page.goto('/inbox');

    const busca = page.getByLabel('Buscar conversa');
    const chip = page.getByLabel('Ver por chip');
    const resumo = page.locator('.inbox-filtros-compactos > summary');
    const painel = page.locator('.inbox-filtros-compactos');

    await expect(busca).toBeVisible();
    await expect(resumo).toBeVisible();
    await expect(painel).not.toHaveAttribute('open', '');
    expect((await page.locator('.inbox-lista-topo').boundingBox())?.height).toBeLessThanOrEqual(62);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();

    if (width === 1024) {
      await resumo.focus();
      await page.keyboard.press('Enter');
    } else {
      await resumo.click();
    }
    await expect(chip).toBeVisible();

    await chip.selectOption({ label: 'Suporte' });
    await expect(page).toHaveURL(/chip=/);
    await expect(painel).not.toHaveAttribute('open', '');
    await expect(page.locator('.inbox-filtros-resumo-contador')).toHaveText('1');

    await busca.fill('carla');
    await busca.press('Enter');
    await expect(page).toHaveURL(/busca=carla/);
    await expect(page.getByRole('link', { name: /Carla Dias/ })).toBeVisible();
  }
});
