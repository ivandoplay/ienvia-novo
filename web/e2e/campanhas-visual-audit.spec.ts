import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { entrar } from './apoio/sessao';

const SUPABASE = 'http://127.0.0.1:54399';

test.beforeEach(async ({ request }) => {
  await request.post(`${SUPABASE}/controle/reiniciar-inbox`);
  await request.post(`${SUPABASE}/controle/reiniciar-fase5`);
});

test('captura estados principais da aba Campanhas para revisão visual', async ({ page }, testInfo) => {
  const pastaCapturas = testInfo.outputPath('capturas');
  mkdirSync(pastaCapturas, { recursive: true });
  const perfil = testInfo.project.name;
  const captura = (estado: string) => join(pastaCapturas, `${perfil}-${estado}.png`);
  if (perfil === 'celular') await page.setViewportSize({ width: 320, height: 780 });

  await entrar(page, 'inbox');
  await page.goto('/campanhas');
  if (perfil === 'celular') {
    await expect(page.getByText('Deslize para ver mais abas')).toBeVisible();
    const abas = page.getByRole('tablist', { name: 'Seções de Campanhas' });
    expect(await abas.evaluate((elemento) => elemento.scrollWidth > elemento.clientWidth)).toBeTruthy();
  }
  await page.screenshot({ path: captura('lista') });

  await page.getByRole('tab', { name: /Montar campanha/ }).click();
  if (perfil === 'celular') {
    await expect(page.getByText('Deslize para ver mais etapas')).toBeVisible();
    expect(await page.locator('.f5-etapas').evaluate((elemento) => elemento.scrollWidth > elemento.clientWidth)).toBeTruthy();
  }
  await page.screenshot({ path: captura('criador') });
  await page.getByRole('link', { name: /Ir para a etapa 3/ }).click();
  await expect(page.getByLabel('Mensagem')).toBeVisible();
  await page.screenshot({ path: captura('mensagens') });

  await page.getByLabel('Nome da campanha').fill('Revisão visual');
  await page.getByLabel('Ou cole uma lista (Nome;Telefone;Cidade...)').fill('Nome;Telefone\nAna Costa;86999110077');
  await page.getByLabel('Mensagem').fill('Olá {{primeiro_nome}}, confira esta oferta.');
  await page.getByRole('button', { name: 'Salvar rascunho e gerar prévia' }).click();
  await expect(page.getByText('Prévia obrigatória antes do disparo')).toBeVisible();
  await page.locator('.f5-card-previa').scrollIntoViewIfNeeded();
  await page.screenshot({ path: captura('previa') });

  await page.getByRole('button', { name: 'Confirmar e iniciar disparo' }).click();
  await expect(page.getByText('Campanha confirmada e iniciada em ritmo seguro.')).toBeVisible();
  await page.locator('.f5-destinatarios').scrollIntoViewIfNeeded();
  await page.screenshot({ path: captura('detalhes') });

  await page.getByRole('tab', { name: /Pastas de mídia/ }).click();
  await page.getByLabel('Nome da pasta').fill('Revisão visual');
  await page.getByLabel('Tipo da pasta').selectOption('audio');
  await page.getByRole('button', { name: 'Criar pasta' }).click();
  await expect(page.getByText('Pasta "Revisão visual" criada.')).toBeVisible();
  await page.getByLabel('Adicionar arquivos na pasta').setInputFiles({
    name: 'audio-teste.ogg',
    mimeType: 'audio/ogg',
    buffer: Buffer.from('OggS-audio-ficticio'),
  });
  await expect(page.getByRole('button', { name: /Ouvir áudio: audio-teste/ })).toBeVisible();
  await expect(page.locator('.f5-upload-global')).toHaveCount(0);
  await page.screenshot({ path: captura('midias') });
});
