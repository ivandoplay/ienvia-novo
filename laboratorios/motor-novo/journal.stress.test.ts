import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createJournal, type JournalEntry } from './journal.js';

function pasta(): string {
  return mkdtempSync(join(tmpdir(), 'journal-stress-'));
}

async function coletar<T>(journal: ReturnType<typeof createJournal<T>>): Promise<JournalEntry<T>[]> {
  const entradas: JournalEntry<T>[] = [];
  for await (const entrada of journal.replay(() => {})) entradas.push(entrada);
  return entradas;
}

test('carga: 5.000 entradas gravadas e lidas na ordem', async () => {
  const directory = pasta();
  const journal = createJournal<{ seq: number }>({ directory, sync: false, maxBytes: 2 * 1024 * 1024 });
  try {
    for (let i = 0; i < 5000; i += 1) {
      await journal.append({ scope: 'carga', key: `k${i}`, payload: { seq: i } });
    }
    const entradas = await coletar(journal);
    assert.equal(entradas.length, 5000);
    assert.equal(entradas[0]!.payload.seq, 0);
    assert.equal(entradas[4999]!.payload.seq, 4999);
    for (let i = 1; i < entradas.length; i += 1) {
      assert.equal(entradas[i]!.payload.seq, entradas[i - 1]!.payload.seq + 1);
    }
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('carga: rotação mantém todos os registros legíveis', async () => {
  const directory = pasta();
  const journal = createJournal<{ data: string }>({ directory, sync: false, maxBytes: 8 * 1024 });
  try {
    for (let i = 0; i < 2000; i += 1) {
      await journal.append({ scope: 'rotacao', key: `k${i}`, payload: { data: 'x'.repeat(100) } });
    }
    const manifest = journal.getManifest();
    assert.ok(manifest.segments.length > 5, `esperava vários segmentos, veio ${manifest.segments.length}`);
    assert.equal((await coletar(journal)).length, 2000);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('carga: 5 escritores concorrentes na mesma instância', async () => {
  const directory = pasta();
  const journal = createJournal<{ escritor: number; seq: number }>({ directory, sync: false });
  try {
    const escritores = 5;
    const porEscritor = 200;
    await Promise.all(
      Array.from({ length: escritores }, (_, w) =>
        Promise.all(
          Array.from({ length: porEscritor }, (_, s) =>
            journal.append({ scope: 'concorrente', key: `w${w}-${s}`, payload: { escritor: w, seq: s } }),
          ),
        ),
      ),
    );
    const entradas = await coletar(journal);
    assert.equal(entradas.length, escritores * porEscritor);
    assert.equal(new Set(entradas.map((e) => e.key)).size, escritores * porEscritor);
    for (let w = 0; w < escritores; w += 1) {
      const minhas = entradas.filter((e) => e.payload.escritor === w);
      assert.equal(minhas.length, porEscritor);
      assert.deepEqual(minhas.map((e) => e.payload.seq), Array.from({ length: porEscritor }, (_, i) => i));
    }
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('carga: 5 journals independentes no mesmo diretório recuperam tudo', async () => {
  const directory = pasta();
  const escritores = 5;
  const porEscritor = 100;
  const journals = Array.from({ length: escritores }, () =>
    createJournal<{ escritor: number; seq: number }>({ directory, sync: false }),
  );
  try {
    await Promise.all(
      journals.map((journal, w) =>
        Promise.all(
          Array.from({ length: porEscritor }, (_, s) =>
            journal.append({ scope: 'multiprocesso', key: `w${w}-${s}`, payload: { escritor: w, seq: s } }),
          ),
        ),
      ),
    );
    await Promise.all(journals.map((journal) => journal.close()));

    const verificador = createJournal<{ escritor: number; seq: number }>({ directory, sync: false });
    try {
      const entradas = await coletar(verificador);
      assert.equal(entradas.length, escritores * porEscritor);
      assert.equal(new Set(entradas.map((e) => e.key)).size, escritores * porEscritor);
      // Cada escritor grava em sequência: a ordem relativa dele precisa sobreviver mesmo com
      // segmentos criados por processos diferentes e relógio empatado.
      for (let w = 0; w < escritores; w += 1) {
        const dele = entradas.filter((e) => e.payload.escritor === w).map((e) => e.payload.seq);
        assert.deepEqual(dele, Array.from({ length: porEscritor }, (_, i) => i));
      }
    } finally {
      await verificador.close();
    }
  } finally {
    await Promise.allSettled(journals.map((journal) => journal.close()));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('carga: 20 ciclos de crash-restart preservam as entradas confirmadas', async () => {
  const directory = pasta();
  const ciclos = 20;
  const porCiclo = 25;
  try {
    for (let ciclo = 0; ciclo < ciclos; ciclo += 1) {
      const journal = createJournal<number>({ directory, sync: false });
      for (let i = 0; i < porCiclo; i += 1) {
        await journal.append({ scope: 'crash', key: `c${ciclo}-${i}`, payload: ciclo * porCiclo + i });
      }
      await journal.close();
      const reaberto = createJournal<number>({ directory, sync: false });
      await reaberto.close();
    }

    const verificador = createJournal<number>({ directory, sync: false });
    try {
      const entradas = await coletar(verificador);
      assert.equal(entradas.length, ciclos * porCiclo);
      assert.deepEqual(entradas.map((e) => e.payload), Array.from({ length: ciclos * porCiclo }, (_, i) => i));
    } finally {
      await verificador.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('carga: 300 payloads de 10 KB são preservados inteiros', async () => {
  const directory = pasta();
  const journal = createJournal<{ data: string }>({ directory, sync: false, maxBytes: 1024 * 1024 });
  const texto = 'z'.repeat(10 * 1024);
  try {
    for (let i = 0; i < 300; i += 1) {
      await journal.append({ scope: 'grande', key: `k${i}`, payload: { data: texto } });
    }
    let total = 0;
    for await (const entrada of journal.replay(() => {})) {
      total += entrada.payload.data.length;
    }
    assert.equal(total, 300 * texto.length);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('carga: trim por tamanho sob escrita deixa o journal consistente', async () => {
  const directory = pasta();
  const journal = createJournal<{ pad: string }>({ directory, sync: false, maxBytes: 50 * 1024 });
  try {
    for (let i = 0; i < 600; i += 1) {
      await journal.append({ scope: 'trim', key: `k${i}`, payload: { pad: 'y'.repeat(200) } });
    }
    const antes = journal.getManifest().totalBytes;
    assert.ok(antes > 50 * 1024);
    const removidos = await journal.trim();
    const depois = journal.getManifest();
    assert.ok(removidos > 0);
    assert.ok(depois.totalBytes <= 50 * 1024 || depois.segments.length === 1);
    const entradas = await coletar(journal);
    assert.equal(entradas.at(-1)?.key, 'k599');
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('carga: memória estável ao ler 10.000 entradas em streaming', async () => {
  const directory = pasta();
  const journal = createJournal<{ seq: number }>({ directory, sync: false, maxBytes: 4 * 1024 * 1024 });
  try {
    for (let i = 0; i < 10000; i += 1) {
      await journal.append({ scope: 'memoria', key: `k${i}`, payload: { seq: i } });
    }
    const inicio = process.memoryUsage().heapUsed;
    let total = 0;
    for await (const _entrada of journal.replay(() => {})) total += 1;
    const crescimento = process.memoryUsage().heapUsed - inicio;
    assert.equal(total, 10000);
    assert.ok(crescimento < 64 * 1024 * 1024, `heap cresceu ${(crescimento / 1024 / 1024).toFixed(1)} MB`);
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('carga: 100 ciclos rápidos de abrir, gravar e fechar', async () => {
  const directory = pasta();
  try {
    for (let i = 0; i < 100; i += 1) {
      const journal = createJournal<number>({ directory, sync: false });
      await journal.append({ scope: 'rapido', key: `k${i}`, payload: i });
      await journal.close();
    }
    const verificador = createJournal<number>({ directory, sync: false });
    try {
      const entradas = await coletar(verificador);
      assert.equal(entradas.length, 100);
      assert.deepEqual(entradas.map((e) => e.payload), Array.from({ length: 100 }, (_, i) => i));
    } finally {
      await verificador.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
