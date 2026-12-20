import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { entrar } from './apoio/sessao';

const SUPABASE = 'http://127.0.0.1:54399';

async function conferirSemOverflow(page: import('@playwright/test').Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBeTruthy();
}

test.describe('Usabilidade de Campanhas', () => {
  test.beforeEach(async ({ request }) => {
    await request.post(`${SUPABASE}/controle/reiniciar-inbox`);
    await request.post(`${SUPABASE}/controle/reiniciar-fase5`);
  });

  test('abas acessíveis por teclado e formulários sem rolagem horizontal', async ({ page }) => {
    await entrar(page, 'inbox');
    await page.goto('/campanhas');
    await page.setViewportSize({ width: 320, height: 780 });
    await expect(page.getByRole('heading', { level: 1, name: 'Campanhas' })).toBeVisible();
    await conferirSemOverflow(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    const lista = page.getByRole('tab', { name: /^Campanhas/ });
    await lista.focus();
    await lista.press('ArrowRight');
    const montar = page.getByRole('tab', { name: /Montar campanha/ });
    await expect(montar).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('navigation', { name: 'Etapas para montar a campanha' })).toBeVisible();
    await page.getByRole('link', { name: /Ir para a etapa 4/ }).click();
    await expect(page.getByRole('heading', { name: /Ritmo de envio e janela de horário/ })).toBeVisible();
    await conferirSemOverflow(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    await page.getByRole('tab', { name: /Pastas de mídia/ }).click();
    await expect(page.getByRole('heading', { name: 'Pastas de imagens e áudios' })).toBeVisible();
    await conferirSemOverflow(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

  test('paginação de destinatários permanece legível no celular e no computador', async ({ page }) => {
    await entrar(page, 'inbox');
    await page.goto('/campanhas');
    if (test.info().project.name === 'celular') await page.setViewportSize({ width: 320, height: 780 });
    await page.getByRole('tab', { name: /Montar campanha/ }).click();
    await page.getByLabel('Nome da campanha').fill('E2E paginação');
    const destinatarios = Array.from({ length: 51 }, (_, indice) =>
      `Contato ${indice + 1};8699911${String(indice).padStart(4, '0')}`,
    );
    await page.getByLabel('Ou cole uma lista (Nome;Telefone;Cidade...)').fill(`Nome;Telefone\n${destinatarios.join('\n')}`);
    await page.getByLabel('Mensagem').fill('Olá {{primeiro_nome}}, esta é uma mensagem de teste.');
    await page.getByRole('button', { name: 'Salvar rascunho e gerar prévia' }).click();
    await expect(page.getByText('51 contato(s) pronto(s) para receber')).toBeVisible();
    await page.getByRole('button', { name: 'Confirmar e iniciar disparo' }).click();
    await expect(page.getByText('Campanha confirmada e iniciada em ritmo seguro.')).toBeVisible();

    const tabela = page.getByRole('table', { name: 'Destinatários e status da campanha' });
    await expect(tabela).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Paginação dos destinatários' })).toContainText('Página 1 de 2');
    await expect(page.getByText('Contato 1', { exact: true })).toBeVisible();
    await expect(page.getByText('Contato 51', { exact: true })).toHaveCount(0);
    await conferirSemOverflow(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    await page.getByRole('button', { name: 'Próxima página dos destinatários' }).click();
    await expect(page.getByRole('navigation', { name: 'Paginação dos destinatários' })).toContainText('Página 2 de 2');
    await expect(page.getByText('Contato 51', { exact: true })).toBeVisible();
    await expect(page.getByText('Contato 1', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Próxima página dos destinatários' })).toBeDisabled();
    await conferirSemOverflow(page);
  });

  test('mantém o agendamento futuro no fuso local e confirma a campanha como agendada', async ({ page }) => {
    await entrar(page, 'inbox');
    await page.goto('/campanhas');
    await page.getByRole('tab', { name: /Montar campanha/ }).click();
    await page.getByLabel('Nome da campanha').fill('E2E agendada');
    await page.getByLabel('Ou cole uma lista (Nome;Telefone;Cidade...)').fill('Nome;Telefone\nAna Costa;86999110077');
    await page.getByLabel('Mensagem').fill('Olá {{primeiro_nome}}, esta é uma mensagem de teste.');
    const agendamentoFuturo = await page.evaluate(() => {
      const data = new Date(Date.now() + 5 * 60_000);
      return new Date(data.getTime() - data.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    });
    await page.getByLabel('Agendar início (opcional)').fill(agendamentoFuturo);
    await page.getByRole('button', { name: 'Salvar rascunho e gerar prévia' }).click();
    await expect(page.getByText('Prévia obrigatória antes do disparo')).toBeVisible();
    await page.getByRole('button', { name: 'Confirmar e agendar campanha' }).click();
    await expect(page.getByText('Campanha confirmada e agendada com sucesso.')).toBeVisible();
    await expect(page.getByText('Status: Agendada')).toBeVisible();
    await conferirSemOverflow(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

  test('invalida prévias antigas, filtra campanhas e pede confirmação para cancelar ou excluir', async ({ page }) => {
    await entrar(page, 'inbox');
    await page.goto('/campanhas');
    await page.getByRole('tab', { name: /Montar campanha/ }).click();
    await page.getByLabel('Nome da campanha').fill('E2E UX celular');
    await page.getByLabel('Ou cole uma lista (Nome;Telefone;Cidade...)').fill('Nome;Telefone\nAna Costa;86999110077');
    await page.getByLabel('Mensagem').fill('Olá {{primeiro_nome}}, esta é uma mensagem de teste.');

    await page.getByRole('button', { name: 'Salvar rascunho e gerar prévia' }).click();
    await expect(page.getByText('Prévia obrigatória antes do disparo')).toBeVisible();
    await conferirSemOverflow(page);

    const horarioPassado = await page.evaluate(() => {
      const data = new Date(Date.now() - 2 * 60_000);
      return new Date(data.getTime() - data.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    });
    await page.getByLabel('Agendar início (opcional)').fill(horarioPassado);
    await expect(page.getByText('Prévia obrigatória antes do disparo')).toHaveCount(0);
    await page.getByRole('button', { name: 'Salvar rascunho e gerar prévia' }).click();
    await expect(page.locator('.f5-aviso-topo[role="alert"]')).toContainText('pelo menos um minuto no futuro');

    await page.getByLabel('Agendar início (opcional)').fill('');
    await page.getByRole('button', { name: 'Salvar rascunho e gerar prévia' }).click();
    await expect(page.getByText('Prévia obrigatória antes do disparo')).toBeVisible();

    await page.getByRole('tab', { name: /^Campanhas/ }).click();
    await page.getByLabel('Buscar campanha').fill('E2E UX');
    await expect(page.getByRole('heading', { name: 'E2E UX celular' })).toBeVisible();
    await page.getByLabel('Status').selectOption('awaiting_confirmation');
    await expect(page.getByRole('heading', { name: 'E2E UX celular' })).toBeVisible();
    await page.getByLabel('Status').selectOption('running');
    await expect(page.getByRole('heading', { name: 'Nenhuma campanha encontrada' })).toBeVisible();
    await page.getByRole('button', { name: 'Limpar busca e filtros' }).click();
    await expect(page.getByRole('heading', { name: 'E2E UX celular' })).toBeVisible();

    await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Cancelar campanha?' })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByRole('button', { name: 'Voltar' }).click();
    await expect(page.getByRole('heading', { name: 'E2E UX celular' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await page.getByRole('button', { name: 'Cancelar campanha', exact: true }).click();
    await expect(page.getByText('Campanha cancelada.')).toBeVisible();

    await page.getByRole('button', { name: 'Excluir', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Excluir rascunho?' })).toBeVisible();
    await page.getByRole('button', { name: 'Excluir rascunho', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Nenhuma campanha criada ainda' })).toBeVisible();
    await conferirSemOverflow(page);
  });
});
