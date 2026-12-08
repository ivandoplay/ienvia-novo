import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMotor, type Motor } from './index.js';
import { MotorJournal } from './journal-adapter.js';

const diretorios: string[] = [];
const recursos: Array<{ shutdown(): Promise<void> } | { close(): Promise<void> }> = [];
afterEach(async () => {
  for (const recurso of recursos.splice(0)) {
    if ('shutdown' in recurso) await recurso.shutdown(); else await recurso.close();
  }
  for (const dir of diretorios.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function pasta() {
  const dir = await mkdtemp(join(tmpdir(), 'ienvia-regressao-'));
  diretorios.push(dir);
  return dir;
}
async function abrir(directory: string): Promise<Motor> {
  const motor = await createMotor({ directory, autoReplay: true });
  recursos.push(motor);
  return motor;
}
const mensagem = {
  id: 'mensagem-sintetica', conversaId: 'conversa-sintetica', direcao: 'saida' as const,
  tipo: 'texto' as const, conteudo: 'Fixture sem destinatário', status: 'pendente' as const,
  timestamp: '2026-01-01T00:00:00.000Z',
};

describe('contrato de persistência do protótipo (sem WhatsApp)', () => {
  it.each(['entregue', 'lida'] as const)('preserva status %s, ID do provedor e timestamp após restart', async (status) => {
    const dir = await pasta();
    const motor = await abrir(dir);
    await motor.criarMensagem(mensagem);
    await motor.atualizarStatusMensagem(mensagem.id, status, 'provedor-sintetico');
    const antes = structuredClone(motor.getMensagem(mensagem.id));
    await motor.shutdown();
    const reiniciado = await abrir(dir);
    expect(reiniciado.getMensagem(mensagem.id)).toEqual(antes);
  });

  it('lê journals antigos sem rebaixar leitura nem trocar data de criação', async () => {
    const dir = await pasta();
    const journal = new MotorJournal({ directory: dir });
    await journal.open();
    recursos.push(journal);
    await journal.append('mensagem.criada', mensagem);
    await journal.append('mensagem.atualizada', { id: mensagem.id, status: 'lida' });
    await journal.append('mensagem.enviada', { id: mensagem.id, messageId: 'legado', timestamp: '2026-02-01T00:00:00.000Z' });
    await journal.close();
    const motor = await abrir(dir);
    expect(motor.getMensagem(mensagem.id)).toMatchObject({ status: 'lida', messageId: 'legado', timestamp: mensagem.timestamp });
  });

  it('não perde criação ao rotacionar/limpar e recusa crescimento além do limite', async () => {
    const dir = await pasta();
    const journal = new MotorJournal({ directory: dir, maxFileSize: 600, maxFiles: 4, retentionMs: -1 });
    await journal.open();
    recursos.push(journal);
    await journal.append('mensagem.criada', mensagem);
    await journal.append('mensagem.atualizada', { id: mensagem.id, status: 'lida' });
    expect((await journal.trim()).removedFiles).toBe(0);
    let recusou = false;
    for (let i = 0; i < 30; i++) {
      try { await journal.append('mensagem.atualizada', { id: mensagem.id, status: 'lida' }); }
      catch (erro) { expect(String(erro)).toContain('limite total'); recusou = true; break; }
    }
    expect(recusou).toBe(true);
    await journal.close();
    const motor = await abrir(dir);
    expect(motor.getMensagem(mensagem.id)?.status).toBe('lida');
  });

  it('preserva transições repetidas de arquivar/desarquivar no replay', async () => {
    const dir = await pasta();
    const motor = await abrir(dir);
    const conversa = await motor.criarConversa({ contatoId: 'fixture', chipId: 'fixture', status: 'aberta', ultimaMensagemAt: mensagem.timestamp });
    for (const arquivado of [true, false, true, false]) await motor.arquivarConversa(conversa.id, arquivado);
    await motor.shutdown();
    const reiniciado = await abrir(dir);
    expect(reiniciado.getConversa(conversa.id)?.status).toBe('aberta');
  });
});
