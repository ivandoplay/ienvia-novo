import { expect, test } from '@playwright/test';
import { entrar } from './apoio/sessao';

test('total da fila e não lidas ficam legíveis sem estourar a tela', async ({ page, request }, info) => {
  await request.post('http://127.0.0.1:54399/controle/reiniciar-inbox');
  await entrar(page, 'inbox');

  const tamanhos =
    info.project.name === 'celular'
      ? ([['celular', 390, 844], ['estreito', 320, 740]] as const)
      : ([['notebook', 1024, 768], ['monitor', 1440, 900]] as const);

  for (const [, width, height] of tamanhos) {
    await page.setViewportSize({ width, height });
    await page.goto('/inbox');

    const total = page.locator('.inbox-total-conversas');
    const quantidade = total.locator('strong');
    const naoLidas = page.locator('.inbox-titulo-contador');

    await expect(page.getByRole('heading', { level: 2, name: 'Fila de atendimento' })).toBeVisible();
    await expect(total).toHaveText('7 conversas');
    await expect(quantidade).toHaveText('7');
    await expect(naoLidas).toHaveText('4');

    const totalBox = await total.boundingBox();
    const naoLidasBox = await naoLidas.boundingBox();
    expect(totalBox?.height).toBeGreaterThanOrEqual(28);
    expect(naoLidasBox?.width).toBeGreaterThanOrEqual(24);
    expect(naoLidasBox?.height).toBeGreaterThanOrEqual(24);

    const tamanhoNumero = await quantidade.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
    const pesoNumero = await quantidade.evaluate((el) => Number.parseInt(getComputedStyle(el).fontWeight, 10));
    expect(tamanhoNumero).toBeGreaterThanOrEqual(14);
    expect(pesoNumero).toBeGreaterThanOrEqual(700);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();

    if (width === 1024 || width === 1440 || width === 390) {
      await page.screenshot({ path: `/home/user/inbox-contadores-${width}.png` });
    }
  }
});
