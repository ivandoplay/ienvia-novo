import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  computeChecksum,
  createJournal,
  deduplicateScopeKey,
  JOURNAL_VERSION,
  MANIFEST_NAME,
  type JournalEntry,
  type JournalFaults,
} from './journal.js';

const espera = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function pasta(): string {
  return mkdtempSync(join(tmpdir(), 'journal-unit-'));
}

function limpar(directory: string): void {
  rmSync(directory, { recursive: true, force: true });
}

function linhaDoSegmento(directory: string, arquivo: string): string {
  return readFileSync(join(directory, arquivo), 'utf8').trim();
}

async function coletar<T>(journal: ReturnType<typeof createJournal<T>>): Promise<JournalEntry<T>[]> {
  const entradas: JournalEntry<T>[] = [];
  for await (const entrada of journal.replay(() => {})) entradas.push(entrada);
  return entradas;
}

test('append grava envelope v1 com checksum sha256(scope|key|payload|timestamp)[:16]', async () => {
  const directory = pasta();
  const journal = createJournal<{ valor: number }>({ directory });
  try {
    const id = await journal.append({ scope: 'pedidos', key: 'p-1', payload: { valor: 42 } });
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    const manifest = journal.getManifest();
    assert.equal(manifest.segments.length, 1);
    const entrada = JSON.parse(linhaDoSegmento(directory, manifest.segments[0]!.file)) as JournalEntry<{ valor: number }>;
    assert.equal(entrada.id, id);
    assert.equal(entrada.version, JOURNAL_VERSION);
    assert.equal(entrada.scope, 'pedidos');
    assert.equal(entrada.key, 'p-1');
    assert.deepEqual(entrada.payload, { valor: 42 });
    assert.equal(
      entrada.checksum,
      computeChecksum(entrada.scope, entrada.key, JSON.stringify(entrada.payload), entrada.timestamp),
    );
  } finally {
    await journal.close();
    limpar(directory);
  }
});

test('replay entrega todas as entradas na ordem de inserção', async () => {
  const directory = pasta();
  const journal = createJournal<number>({ directory });
  try {
    await journal.append({ scope: 's', key: 'a', payload: 1 });
    await journal.append({ scope: 's', key: 'b', payload: 2 });
    await journal.append({ scope: 's', key: 'c', payload: 3 });
    const valores: number[] = [];
    for await (const entrada of journal.replay(() => {})) valores.push(entrada.payload);
    assert.deepEqual(valores, [1, 2, 3]);
  } finally {
    await journal.close();
    limpar(directory);
  }
});

test('replay pula linha de JSON inválido sem interromper o restante', async () => {
  const directory = pasta();
  const journal = createJournal<number>({ directory });
  await journal.append({ scope: 's', key: 'a', payload: 1 });
  await journal.append({ scope: 's', key: 'b', payload: 2 });
  await journal.close();
  const original = journal.getManifest();
  appendFileSync(join(directory, original.segments[0]!.file), '{"quebrado":\n');

  const aberto = createJournal<number>({ directory });
  try {
    const entradas = await coletar(aberto);
    assert.deepEqual(entradas.map((e) => e.key), ['a', 'b']);
  } finally {
    await aberto.close();
    limpar(directory);
  }
});

test('replay descarta entrada com bit flip no payload (checksum divergente)', async () => {
  const directory = pasta();
  const journal = createJournal<{ v: number }>({ directory });
  await journal.append({ scope: 's', key: 'a', payload: { v: 1 } });
  await journal.append({ scope: 's', key: 'b', payload: { v: 2 } });
  await journal.close();
  const manifest = journal.getManifest();
  const arquivo = join(directory, manifest.segments[0]!.file);
  const conteudo = readFileSync(arquivo, 'utf8');
  writeFileSync(arquivo, conteudo.replace('"v":1', '"v":9'), 'utf8');

  const aberto = createJournal<{ v: number }>({ directory });
  try {
    const entradas = await coletar(aberto);
    assert.equal(entradas.length, 1);
    assert.equal(entradas[0]!.key, 'b');
  } finally {
    await aberto.close();
    limpar(directory);
  }
});

test('kill mid-write deixa linha parcial e replay recupera apenas linhas completas', async () => {
  const directory = pasta();
  const journal = createJournal<number>({ directory });
  await journal.append({ scope: 's', key: 'completa', payload: 1 });
  await journal.close();
  const manifest = journal.getManifest();
  appendFileSync(join(directory, manifest.segments[0]!.file), '{"id":"interrompido","version":1,');

  const aberto = createJournal<number>({ directory });
  try {
    assert.equal(aberto.getManifest().totalEntries, 1);
    const entradas = await coletar(aberto);
    assert.deepEqual(entradas.map((e) => e.key), ['completa']);
  } finally {
    await aberto.close();
    limpar(directory);
  }
});

test('ENOSPC injetado falha o append sem corromper e o journal continua utilizável', async () => {
  const directory = pasta();
  let falha: NodeJS.ErrnoException | null = Object.assign(new Error('sem espaço em disco'), { code: 'ENOSPC' });
  const faults: JournalFaults = { beforeWrite: () => falha };
  const journal = createJournal<number>({ directory, faults });
  try {
    await assert.rejects(
      () => journal.append({ scope: 's', key: 'perdida', payload: 1 }),
      (error: NodeJS.ErrnoException) => error.code === 'ENOSPC',
    );
    assert.equal(journal.getManifest().totalEntries, 0);
    falha = null;
    await journal.append({ scope: 's', key: 'seguinte', payload: 2 });
    assert.equal(journal.getManifest().totalEntries, 1);
    assert.deepEqual((await coletar(journal)).map((e) => e.key), ['seguinte']);
  } finally {
    await journal.close();
    limpar(directory);
  }
});

test('rotação cria novos segmentos quando maxBytes é atingido', async () => {
  const directory = pasta();
  const journal = createJournal<{ n: number; pad: string }>({ directory, maxBytes: 320, sync: false });
  try {
    for (let i = 0; i < 12; i += 1) {
      await journal.append({ scope: 's', key: `k${i}`, payload: { n: i, pad: 'x'.repeat(80) } });
    }
    const manifest = journal.getManifest();
    assert.ok(manifest.segments.length >= 3, `esperava 3+ segmentos, veio ${manifest.segments.length}`);
    const entradas = await coletar(journal);
    assert.equal(entradas.length, 12);
    assert.deepEqual(entradas.map((e) => e.payload.n), Array.from({ length: 12 }, (_, i) => i));
  } finally {
    await journal.close();
    limpar(directory);
  }
});

test('manifesto persiste e recupera contagens ao reabrir', async () => {
  const directory = pasta();
  const journal = createJournal<number>({ directory });
  await journal.append({ scope: 's', key: 'a', payload: 1 });
  await journal.append({ scope: 's', key: 'b', payload: 2 });
  await journal.append({ scope: 's', key: 'c', payload: 3 });
  await journal.close();

  const aberto = createJournal<number>({ directory });
  try {
    const manifest = aberto.getManifest();
    assert.equal(manifest.totalEntries, 3);
    assert.equal(manifest.totalBytes > 0, true);
    assert.deepEqual((await coletar(aberto)).map((e) => e.payload), [1, 2, 3]);
  } finally {
    await aberto.close();
    limpar(directory);
  }
});

test('segmento referenciado que sumiu é removido do manifesto na abertura', async () => {
  const directory = pasta();
  const journal = createJournal<number>({ directory });
  await journal.append({ scope: 's', key: 'a', payload: 1 });
  await journal.close();
  const segmento = journal.getManifest().segments[0]!;
  unlinkSync(join(directory, segmento.file));

  const aberto = createJournal<number>({ directory });
  try {
    assert.equal(aberto.getManifest().segments.length, 0);
    assert.equal((await coletar(aberto)).length, 0);
  } finally {
    await aberto.close();
    limpar(directory);
  }
});

test('manifesto corrompido é reconstruído a partir dos segmentos; ausente inicia fresco', async () => {
  const corrompido = pasta();
  const ausente = pasta();
  try {
    const a = createJournal<number>({ directory: corrompido });
    await a.append({ scope: 's', key: 'a', payload: 1 });
    await a.close();
    const geracaoAntiga = a.getManifest().generation;
    writeFileSync(join(corrompido, MANIFEST_NAME), '{nao-e-json', 'utf8');
    const abertoA = createJournal<number>({ directory: corrompido });
    assert.equal(abertoA.getManifest().generation, geracaoAntiga);
    assert.equal(abertoA.getManifest().totalEntries, 1);
    assert.deepEqual((await coletar(abertoA)).map((e) => e.key), ['a']);
    await abertoA.append({ scope: 's', key: 'b', payload: 2 });
    await abertoA.close();
    const reaberto = createJournal<number>({ directory: corrompido });
    assert.deepEqual((await coletar(reaberto)).map((e) => e.key), ['a', 'b']);
    await reaberto.close();

    const b = createJournal<number>({ directory: ausente });
    await b.append({ scope: 's', key: 'b', payload: 2 });
    await b.close();
    unlinkSync(join(ausente, MANIFEST_NAME));
    const abertoB = createJournal<number>({ directory: ausente });
    assert.equal(abertoB.getManifest().segments.length, 0);
    assert.equal(abertoB.getManifest().totalEntries, 0);
    await abertoB.close();
  } finally {
    limpar(corrompido);
    limpar(ausente);
  }
});

test('manifesto válido não pode apontar para arquivo fora da geração', async () => {
  const directory = pasta();
  try {
    const j = createJournal<number>({ directory });
    await j.append({ scope: 's', key: 'a', payload: 1 });
    await j.close();
    const m = j.getManifest();
    writeFileSync(join(directory, MANIFEST_NAME), JSON.stringify({
      ...m,
      segments: [...m.segments, { file: '../fora.log', bytes: 10, entries: 1, firstTimestamp: 1, lastTimestamp: 1 }],
    }));
    const aberto = createJournal<number>({ directory });
    assert.equal(aberto.getManifest().segments.length, 1);
    assert.deepEqual((await coletar(aberto)).map((e) => e.key), ['a']);
    await aberto.close();
  } finally {
    limpar(directory);
  }
});

test('erro no handler de replay não interrompe as entradas seguintes', async () => {
  const directory = pasta();
  const journal = createJournal<number>({ directory });
  try {
    await journal.append({ scope: 's', key: 'a', payload: 1 });
    await journal.append({ scope: 's', key: 'b', payload: 2 });
    await journal.append({ scope: 's', key: 'c', payload: 3 });
    let chamadas = 0;
    let entregues = 0;
    for await (const _entrada of journal.replay((entrada) => {
      chamadas += 1;
      if (entrada.key === 'b') throw new Error('falha simulada do consumidor');
    })) entregues += 1;
    assert.equal(chamadas, 3);
    assert.equal(entregues, 3);
  } finally {
    await journal.close();
    limpar(directory);
  }
});

test('trim por idade remove segmentos vencidos', async () => {
  const directory = pasta();
  const journal = createJournal<number>({ directory, maxAgeMs: 25 });
  await journal.append({ scope: 's', key: 'antigo-1', payload: 1 });
  await journal.append({ scope: 's', key: 'antigo-2', payload: 2 });
  await journal.close();
  await espera(60);

  const aberto = createJournal<number>({ directory, maxAgeMs: 25 });
  try {
    await aberto.append({ scope: 's', key: 'novo', payload: 3 });
    const removidos = await aberto.trim();
    assert.ok(removidos > 0);
    assert.deepEqual((await coletar(aberto)).map((e) => e.key), ['novo']);
  } finally {
    await aberto.close();
    limpar(directory);
  }
});

test('trim por tamanho remove os segmentos mais antigos e devolve os bytes', async () => {
  const directory = pasta();
  const journal = createJournal<{ pad: string }>({ directory, maxBytes: 900, sync: false });
  try {
    for (let i = 0; i < 24; i += 1) {
      await journal.append({ scope: 's', key: `k${i}`, payload: { pad: 'y'.repeat(90) } });
    }
    const antes = journal.getManifest().totalBytes;
    assert.ok(antes > 900);
    const removidos = await journal.trim();
    assert.ok(removidos > 0);
    const depois = journal.getManifest();
    assert.ok(depois.totalBytes <= 900 || depois.segments.length === 1);
    assert.equal(depois.segments.length >= 1, true);
    const entradas = await coletar(journal);
    assert.equal(entradas.at(-1)?.key, 'k23');
  } finally {
    await journal.close();
    limpar(directory);
  }
});

test('trim mantém pelo menos um segmento mesmo quando todos estão vencidos', async () => {
  const directory = pasta();
  const journal = createJournal<number>({ directory, maxAgeMs: 1 });
  await journal.append({ scope: 's', key: 'a', payload: 1 });
  await journal.append({ scope: 's', key: 'b', payload: 2 });
  await journal.close();
  await espera(10);

  const aberto = createJournal<number>({ directory, maxAgeMs: 1 });
  try {
    const removidos = await aberto.trim();
    assert.equal(removidos, 0);
    assert.equal(aberto.getManifest().segments.length, 1);
    assert.equal((await coletar(aberto)).length, 2);
  } finally {
    await aberto.close();
    limpar(directory);
  }
});

test('close é idempotente e bloqueia novos appends', async () => {
  const directory = pasta();
  const journal = createJournal<number>({ directory });
  await journal.close();
  await journal.close();
  await assert.rejects(() => journal.append({ scope: 's', key: 'x', payload: 1 }), /closed/i);
  limpar(directory);
});

test('appends concorrentes recebem ids únicos e são todos gravados', async () => {
  const directory = pasta();
  const journal = createJournal<number>({ directory });
  try {
    const ids = await Promise.all(
      Array.from({ length: 40 }, (_, i) => journal.append({ scope: 'concorrente', key: `k${i}`, payload: i })),
    );
    assert.equal(new Set(ids).size, 40);
    const entradas = await coletar(journal);
    assert.equal(entradas.length, 40);
    assert.deepEqual(entradas.map((e) => e.payload), Array.from({ length: 40 }, (_, i) => i));
  } finally {
    await journal.close();
    limpar(directory);
  }
});

test('deduplicateScopeKey mantém o mais recente por scope:key', () => {
  const base: Omit<JournalEntry<number>, 'id' | 'checksum'> = {
    version: JOURNAL_VERSION,
    scope: 's',
    key: 'k',
    payload: 0,
    timestamp: 0,
  };
  const entradas: JournalEntry<number>[] = [
    { ...base, id: '1', payload: 1, timestamp: 100, checksum: 'a' },
    { ...base, id: '2', payload: 2, timestamp: 200, checksum: 'b' },
    { ...base, id: '3', scope: 'outro', payload: 3, timestamp: 150, checksum: 'c' },
    { ...base, id: '4', payload: 4, timestamp: 200, checksum: 'd' },
  ];
  const resultado = deduplicateScopeKey(entradas);
  assert.equal(resultado.length, 2);
  assert.equal(resultado.find((e) => e.scope === 's')?.payload, 4);
  assert.equal(resultado.find((e) => e.scope === 'outro')?.payload, 3);
});

test('getManifest devolve uma cópia independente do estado interno', async () => {
  const directory = pasta();
  const journal = createJournal<number>({ directory });
  try {
    await journal.append({ scope: 's', key: 'a', payload: 1 });
    const primeira = journal.getManifest();
    primeira.totalEntries = 999;
    primeira.segments[0]!.entries = 999;
    const segunda = journal.getManifest();
    assert.equal(segunda.totalEntries, 1);
    assert.equal(segunda.segments[0]!.entries, 1);
  } finally {
    await journal.close();
    limpar(directory);
  }
});

test('entrada inválida é rejeitada antes de qualquer gravação', async () => {
  const directory = pasta();
  const journal = createJournal<unknown>({ directory });
  try {
    await assert.rejects(() => journal.append({ scope: '', key: 'k', payload: 1 }), /scope/i);
    await assert.rejects(() => journal.append({ scope: 's', key: '', payload: 1 }), /key/i);
    await assert.rejects(() => journal.append({ scope: 's', key: 'k', payload: 1n }), /serializável/i);
    assert.equal(journal.getManifest().totalEntries, 0);
    assert.equal(journal.getManifest().segments.length, 0);
    await journal.append({ scope: 's', key: 'ok', payload: { fine: true } });
    assert.equal(journal.getManifest().totalEntries, 1);
  } finally {
    await journal.close();
    limpar(directory);
  }
});

test('sync:false ainda entrega os dados depois de close e reabertura', async () => {
  const directory = pasta();
  const journal = createJournal<number>({ directory, sync: false });
  await journal.append({ scope: 's', key: 'a', payload: 1 });
  await journal.append({ scope: 's', key: 'b', payload: 2 });
  await journal.close();

  const aberto = createJournal<number>({ directory, sync: false });
  try {
    assert.deepEqual((await coletar(aberto)).map((e) => e.payload), [1, 2]);
  } finally {
    await aberto.close();
    limpar(directory);
  }
});


test('ordem de segmentos com o mesmo timestamp sobrevive ao restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'journal-ordem-'));
  const original = Date.now;
  try {
    Date.now = () => 1_800_000_000_000;
    const journal = createJournal<number>({ directory: dir, maxBytes: 200, sync: false, preserveSegments: true });
    for (let i = 0; i < 20; i++) await journal.append({ scope: 'fixture', key: String(i), payload: i });
    await journal.close();
    const reiniciado = createJournal<number>({ directory: dir, maxBytes: 200, sync: false, preserveSegments: true });
    const resultado: number[] = [];
    for await (const entry of reiniciado.replay(() => undefined)) resultado.push(entry.payload);
    assert.deepEqual(resultado, Array.from({ length: 20 }, (_, i) => i));
    await reiniciado.close();
  } finally {
    Date.now = original;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('replay segue a ordem de criação mesmo quando o relógio regride', async () => {
  const directory = pasta();
  const j = createJournal<number>({ directory, maxBytes: 120, sync: false });
  try {
    await j.append({ scope: 's', key: 'a', payload: 1 });
    await j.append({ scope: 's', key: 'b', payload: 2 });
    await j.close();
    const original = Date.now;
    try {
      // Relógio "para trás": a ordem de captura não pode ser trocada.
      Date.now = () => original() - 60_000;
      const j2 = createJournal<number>({ directory, maxBytes: 120, sync: false });
      await j2.append({ scope: 's', key: 'c', payload: 3 });
      await j2.append({ scope: 's', key: 'd', payload: 4 });
      await j2.close();
    } finally {
      Date.now = original;
    }
    const reaberto = createJournal<number>({ directory });
    assert.deepEqual((await coletar(reaberto)).map((e) => e.key), ['a', 'b', 'c', 'd']);
    await reaberto.close();
  } finally {
    limpar(directory);
  }
});

test('dois journals no mesmo diretório respeitam a quota total, mesmo com manifesto defasado', async () => {
  const directory = pasta();
  const a = createJournal<{ pad: string }>({ directory, maxTotalBytes: 900, sync: false });
  const b = createJournal<{ pad: string }>({ directory, maxTotalBytes: 900, sync: false });
  try {
    const payload = { pad: 'x'.repeat(500) };
    let aceitos = 0;
    const tentar = async (j: typeof a) => { try { await j.append({ scope: 's', key: `k${aceitos}`, payload }); aceitos += 1; } catch { /* limite atingido */ } };
    await tentar(a);
    await tentar(b);
    await Promise.all([a.close(), b.close()]);
    const bytesNoDisco = readdirSync(directory)
      .filter((n) => n.endsWith('.log'))
      .reduce((total, n) => total + statSync(join(directory, n)).size, 0);
    assert.equal(aceitos, 1);
    assert.ok(bytesNoDisco <= 900, `disco tem ${bytesNoDisco} bytes`);
  } finally {
    limpar(directory);
  }
});
