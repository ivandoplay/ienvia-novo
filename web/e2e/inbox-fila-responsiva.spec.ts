import { expect, test } from '@playwright/test';
import { entrar } from './apoio/sessao';

test('fila e navegação em tamanhos diferentes', async ({ page, request }, info) => {
  await request.post('http://127.0.0.1:54399/controle/reiniciar-inbox');
  await entrar(page, 'inbox');

  const tamanhos =
    info.project.name === 'celular'
      ? ([['celular', 390, 844], ['estreito', 320, 740]] as const)
      : ([['desktop', 1440, 900], ['notebook', 1024, 768]] as const);

  for (const [, width, height] of tamanhos) {
    await page.setViewportSize({ width, height });
    await page.goto('/inbox');
    await expect(page.getByRole('heading', { name: 'Fila de atendimento' })).toBeVisible();
    await expect(page.locator('.inbox-lista-cabecalho-dir > span')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();

    if (width === 320) {
      const primeiro = page.getByRole('link', { name: 'Ativas', exact: true });
      const esperando = page.getByRole('link', { name: /Esperando você/ });
      await expect(esperando).toBeVisible();
      expect((await primeiro.boundingBox())?.y).toBe((await esperando.boundingBox())?.y);
    }

    if (width <= 900) {
      for (const filtro of await page.locator('.inbox-filtro').all()) {
        expect((await filtro.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      }
      const cortina = page.locator('.inbox-crm-completo');
      await expect(cortina).not.toHaveAttribute('open', '');
      await expect(cortina.locator('summary')).toHaveAccessibleName('CRM e ferramentas, aba Conversas');
      expect(await cortina.locator('.inbox-crm-resumo-aba').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
      await cortina.locator('summary').click();
      await expect(page.getByRole('navigation', { name: 'Modos do CRM' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Nova conversa' })).toBeVisible();
      await cortina.locator('summary').click();

      if (width === 320) {
        await cortina.locator('summary').click();
        await page.getByRole('navigation', { name: 'Modos do CRM' }).getByRole('link', { name: 'Contatos' }).click();
        await expect(cortina.locator('summary')).toHaveAccessibleName('CRM e ferramentas, aba Contatos');
        await page.goto('/inbox');
      }
    }

    const resumoFiltros = page.locator('.inbox-filtros-compactos > summary');
    const linkNaoLidas = page.getByRole('link', { name: /Não lidas/ });
    if (await resumoFiltros.isVisible()) {
      await resumoFiltros.click();
      await linkNaoLidas.click();
      await expect(resumoFiltros).toContainText('Não lidas');
    } else {
      await linkNaoLidas.click();
      await expect(linkNaoLidas).toHaveAttribute('aria-current', 'true');
    }

    await page.getByRole('button', { name: 'Selecionar', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Concluir' })).toBeVisible();
  }
});
