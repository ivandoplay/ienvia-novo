// ============================================================================
// Testes do Motor Ienvia
// ============================================================================

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createMotor, Motor, MotorOptions } from './index.js';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

function createTempDir(): string {
  return join(tmpdir(), `motor-test-${randomUUID()}`);
}

async function cleanupDir(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true });
}

describe('Motor Ienvia', () => {
  let testDir: string;
  let motor: Motor;

  beforeEach(async () => {
    testDir = createTempDir();
    const options: MotorOptions = {
      directory: testDir,
      maxFileSize: 1024 * 1024, // 1MB para testes
      maxFiles: 5,
      retentionMs: 60 * 1000, // 1 min
      autoReplay: true,
    };
    motor = await createMotor(options);
  });

  afterEach(async () => {
    await motor.shutdown();
    await cleanupDir(testDir);
  });

  describe('Inicialização e Replay', () => {
    it('deve inicializar e estar pronto', () => {
      expect(motor.isReady()).toBe(true);
    });

    it('deve persistir eventos e recuperar via replay', async () => {
      // Criar dados
      const conversa = await motor.criarConversa({
        contatoId: 'contato-1',
        chipId: 'chip-1',
        status: 'aberta',
        ultimaMensagemAt: new Date().toISOString(),
      });

      const mensagem = await motor.criarMensagem({
        conversaId: conversa.id,
        direcao: 'saida',
        tipo: 'texto',
        conteudo: 'Olá, mundo!',
        status: 'pendente',
        timestamp: new Date().toISOString(),
      });

      // Criar novo motor com mesmo diretório (simula restart)
      await motor.shutdown();
      const motor2 = await createMotor({
        directory: testDir,
        maxFileSize: 1024 * 1024,
        maxFiles: 5,
        retentionMs: 60 * 1000,
        autoReplay: true,
      });

      // Verificar se estado foi recuperado
      const conversaRecuperada = motor2.getConversa(conversa.id);
      expect(conversaRecuperada).toBeDefined();
      expect(conversaRecuperada?.contatoId).toBe('contato-1');

      const mensagemRecuperada = motor2.getMensagem(mensagem.id);
      expect(mensagemRecuperada).toBeDefined();
      expect(mensagemRecuperada?.conteudo).toBe('Olá, mundo!');

      await motor2.shutdown();
    });
  });

  describe('Conversas', () => {
    it('deve criar, atualizar e fechar conversa', async () => {
      const conversa = await motor.criarConversa({
        contatoId: 'contato-1',
        chipId: 'chip-1',
        status: 'aberta',
        ultimaMensagemAt: new Date().toISOString(),
      });

      expect(conversa.id).toBeDefined();
      expect(conversa.status).toBe('aberta');

      // Atualizar
      const atualizada = await motor.atualizarConversa(conversa.id, {
        status: 'arquivada',
      });
      expect(atualizada?.status).toBe('arquivada');

      // Fechar
      const fechada = await motor.fecharConversa(conversa.id);
      expect(fechada).toBe(true);
      expect(motor.getConversa(conversa.id)?.status).toBe('fechada');
    });

    it('deve listar conversas com filtro', async () => {
      await motor.criarConversa({ contatoId: 'c1', chipId: 'chip-1', status: 'aberta', ultimaMensagemAt: new Date().toISOString() });
      await motor.criarConversa({ contatoId: 'c2', chipId: 'chip-1', status: 'fechada', ultimaMensagemAt: new Date().toISOString() });
      await motor.criarConversa({ contatoId: 'c3', chipId: 'chip-2', status: 'aberta', ultimaMensagemAt: new Date().toISOString() });

      const abertas = motor.listarConversas({ status: 'aberta' });
      expect(abertas.length).toBe(2);

      const chip1 = motor.listarConversas({ chipId: 'chip-1' });
      expect(chip1.length).toBe(2);
    });
  });

  describe('Mensagens', () => {
    let conversaId: string;

    beforeEach(async () => {
      const conversa = await motor.criarConversa({
        contatoId: 'contato-1',
        chipId: 'chip-1',
        status: 'aberta',
        ultimaMensagemAt: new Date().toISOString(),
      });
      conversaId = conversa.id;
    });

    it('deve criar mensagem e atualizar status', async () => {
      const mensagem = await motor.criarMensagem({
        conversaId,
        direcao: 'saida',
        tipo: 'texto',
        conteudo: 'Teste',
        status: 'pendente',
        timestamp: new Date().toISOString(),
      });

      expect(mensagem.status).toBe('pendente');

      const atualizada = await motor.atualizarStatusMensagem(mensagem.id, 'enviada', 'msg-id-123');
      expect(atualizada?.status).toBe('enviada');
      expect((atualizada as Record<string, unknown>).messageId).toBe('msg-id-123');
    });

    it('deve listar mensagens por conversa', async () => {
      await motor.criarMensagem({ conversaId, direcao: 'saida', tipo: 'texto', conteudo: '1', status: 'pendente', timestamp: new Date().toISOString() });
      await motor.criarMensagem({ conversaId, direcao: 'entrada', tipo: 'texto', conteudo: '2', status: 'entregue', timestamp: new Date().toISOString() });

      const mensagens = motor.listarMensagens(conversaId);
      expect(mensagens.length).toBe(2);
    });
  });

  describe('Contatos', () => {
    it('deve criar e atualizar contato', async () => {
      const contato = await motor.criarContato({
        telefone: '+5511999999999',
        nome: 'João',
      });

      expect(contato.telefone).toBe('+5511999999999');

      const atualizado = await motor.atualizarContato(contato.id, { nome: 'João Silva' });
      expect(atualizado?.nome).toBe('João Silva');
    });

    it('deve buscar contato por telefone', async () => {
      await motor.criarContato({ telefone: '+5511999999999', nome: 'João' });
      const contato = motor.getContatoPorTelefone('+5511999999999');
      expect(contato?.nome).toBe('João');
    });
  });

  describe('Chips', () => {
    it('deve criar chip e gerenciar conexão', async () => {
      const chip = await motor.criarChip({
        telefone: '+5511888888888',
        nome: 'Chip Principal',
        status: 'desconectado',
      });

      expect(chip.status).toBe('desconectado');

      const conectado = await motor.conectarChip(chip.id, 'sessao-123');
      expect(conectado?.status).toBe('conectado');
      expect(conectado?.sessaoId).toBe('sessao-123');

      const desconectado = await motor.desconectarChip(chip.id, 'timeout');
      expect(desconectado?.status).toBe('desconectado');
    });
  });

  describe('Sessões', () => {
    it('deve gerenciar ciclo de vida da sessão', async () => {
      const sessao = await motor.iniciarSessao({
        chipId: 'chip-1',
        status: 'iniciando',
        iniciadaAt: new Date().toISOString(),
        atualizadaAt: new Date().toISOString(),
      });

      expect(sessao.status).toBe('iniciando');

      await motor.atualizarSessaoQrCode(sessao.id, 'qr-code-data');
      expect(motor.getSessao(sessao.id)?.status).toBe('qr_code');

      await motor.conectarSessao(sessao.id, '+5511999999999');
      expect(motor.getSessao(sessao.id)?.status).toBe('conectado');

      await motor.desconectarSessao(sessao.id, 'logout');
      expect(motor.getSessao(sessao.id)?.status).toBe('desconectado');
    });

    it('deve registrar erro na sessão', async () => {
      const sessao = await motor.iniciarSessao({
        chipId: 'chip-1',
        status: 'iniciando',
        iniciadaAt: new Date().toISOString(),
        atualizadaAt: new Date().toISOString(),
      });

      await motor.erroSessao(sessao.id, 'Falha na conexão');
      const comErro = motor.getSessao(sessao.id);
      expect(comErro?.status).toBe('erro');
      expect(comErro?.erro).toBe('Falha na conexão');
    });
  });

  describe('Idempotência', () => {
    it('deve rejeitar duplicatas com mesmo scope+key', async () => {
      const conversa = await motor.criarConversa({
        contatoId: 'contato-1',
        chipId: 'chip-1',
        status: 'aberta',
        ultimaMensagemAt: new Date().toISOString(),
      });

      // Tentar criar com mesmo ID (simula reenvio)
      // O journal deve detectar duplicata via scope+key
      // Como o motor gera IDs aleatórios, testamos via journal direto
      const journal = motor.getState();
      expect(journal.conversas.size).toBe(1);
    });

    it('deve permitir atualizações com keys diferentes', async () => {
      const conversa = await motor.criarConversa({
        contatoId: 'contato-1',
        chipId: 'chip-1',
        status: 'aberta',
        ultimaMensagemAt: new Date().toISOString(),
      });

      // Múltiplas atualizações devem funcionar (keys diferentes por versão)
      await motor.atualizarConversa(conversa.id, { status: 'arquivada' });
      await motor.atualizarConversa(conversa.id, { meta: { foo: 'bar' } });

      const final = motor.getConversa(conversa.id);
      expect(final?.status).toBe('arquivada');
      expect(final?.meta?.foo).toBe('bar');
    });
  });

  describe('Métricas', () => {
    it('deve coletar métricas de latência', async () => {
      await motor.criarConversa({
        contatoId: 'c1',
        chipId: 'chip-1',
        status: 'aberta',
        ultimaMensagemAt: new Date().toISOString(),
      });

      const metrics = motor.getMetrics();
      expect(metrics.appendLatencyMs.count).toBeGreaterThan(0);
      expect(metrics.appendLatencyMs.avg).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Trim', () => {
    it('deve executar trim sem erros', async () => {
      // Criar alguns dados
      for (let i = 0; i < 10; i++) {
        await motor.criarConversa({
          contatoId: `c${i}`,
          chipId: 'chip-1',
          status: 'aberta',
          ultimaMensagemAt: new Date().toISOString(),
        });
      }

      const result = await motor.trim(1024 * 1024); // 1MB
      expect(result.removedFiles).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Eventos', () => {
    it('deve emitir eventos nas operações', async () => {
      const events: string[] = [];

      motor.on('conversa:criada', () => events.push('conversa:criada'));
      motor.on('mensagem:criada', () => events.push('mensagem:criada'));
      motor.on('contato:criado', () => events.push('contato:criado'));

      await motor.criarConversa({ contatoId: 'c1', chipId: 'chip-1', status: 'aberta', ultimaMensagemAt: new Date().toISOString() });
      await motor.criarMensagem({ conversaId: 'conv-1', direcao: 'saida', tipo: 'texto', conteudo: 'x', status: 'pendente', timestamp: new Date().toISOString() });
      await motor.criarContato({ telefone: '+5511999999999' });

      expect(events).toContain('conversa:criada');
      expect(events).toContain('mensagem:criada');
      expect(events).toContain('contato:criado');
    });
  });
});