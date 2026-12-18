import { expect, test } from '@playwright/test';
import { entrar } from './apoio/sessao';

test('cabeçalho e filtros funcionam em resoluções de computador', async ({ page, request }, info) => {
  test.skip(info.project.name !== 'computador');
  await request.post('http://127.0.0.1:54399/controle/reiniciar-inbox');
  await entrar(page, 'inbox');

  for (const [width, height] of [[1024, 768], [1280, 800], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width: width!, height: height! });
    await page.goto('/inbox');
    await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();

    const busca = page.getByLabel('Buscar conversa');
    const resumoFiltros = page.locator('.inbox-filtros-compactos > summary');
    const painelFiltros = page.locator('.inbox-filtros-compactos');
    await expect(busca).toBeVisible();
    await expect(resumoFiltros).toBeVisible();
    await expect(painelFiltros).not.toHaveAttribute('open', '');
    expect((await page.locator('.inbox-lista-topo').boundingBox())?.height).toBeLessThanOrEqual(62);

    await resumoFiltros.click();
    const nav = page.getByRole('navigation', { name: 'Modos do CRM' });
    await expect(nav.getByRole('link', { name: 'Conversas' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Contatos' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Kanban' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Etiquetas & respostas' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Nova conversa' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();

    if (width === 1024) {
      const ativas = page.getByRole('link', { name: 'Ativas', exact: true });
      const esperando = page.getByRole('link', { name: /Esperando você/ });
      expect((await ativas.boundingBox())?.y).toBe((await esperando.boundingBox())?.y);
    }

    await page.getByRole('link', { name: /Não lidas/ }).click();
    await expect(resumoFiltros).toContainText('Não lidas');
    await expect(painelFiltros).not.toHaveAttribute('open', '');
  }
});
