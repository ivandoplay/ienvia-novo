# Journal durável — motor novo

Journal append-only em arquivos JSONL, isolado em `laboratorios/motor-novo/`. Não usa banco, não fala com WhatsApp e não altera o motor existente.

## Formato no disco

```text
<directory>/
  manifest.json                         # geração, segmentos, contadores
  journal-<geração>-<ts>-<pid>-<rand>.log
```

Cada linha é um envelope versionado:

```json
{
  "id": "uuid-v4",
  "version": 1,
  "scope": "messages",
  "key": "wamid.ABC",
  "payload": { "texto": "oi" },
  "timestamp": 1795129652000,
  "checksum": "sha256(scope|key|payload|timestamp)[:16]"
}
```

- `checksum` usa o JSON compacto do payload: `JSON.stringify(payload)`.
- `manifest.json` tem `generation`, `segments[]`, `totalBytes` e `totalEntries`.
- O segmento ativo é registrado no manifesto **antes** da primeira linha (write-ahead). Assim um crash no meio da escrita deixa o arquivo rastreável.
- Cada entrada é escrita inteira com uma chamada `write`; com `sync: true`, o arquivo recebe `fsync` antes de `append` resolver.

## API

```ts
import { createJournal, deduplicateScopeKey } from './journal.js';

const journal = createJournal<MinhaPayload>({
  directory: '.runtime/journal',
  maxBytes: 50 * 1024 * 1024, // default
  maxAgeMs: 7 * 24 * 60 * 60 * 1000, // default
  sync: true, // default; false acelera testes/cargas
});

const id = await journal.append({ scope: 'messages', key: 'wamid.ABC', payload: { texto: 'oi' } });

for await (const entrada of journal.replay(async (e) => {
  // consumidor idempotente: use e.scope + e.key
})) {
  // opcional: a entrada também é devolvida pelo iterador
}

const removidos = await journal.trim(); // bytes apagados por idade/tamanho
await journal.close();
```

`getManifest()` devolve uma cópia com a geração e os segmentos conhecidos. `deduplicateScopeKey(entries)` mantém a entrada mais recente por `scope:key` (empate: a última lida).

`createJournal` é síncrono: a abertura, a recuperação e a leitura do manifesto acontecem na chamada; `append`, `replay`, `trim` e `close` são assíncronos.

## Recuperação

- **Manifesto corrompido ou ausente:** começa com uma geração nova e manifesto vazio. Segmentos da geração antiga ficam ignorados no disco — nada é apagado automaticamente.
- **Segmento referenciado ausente:** é retirado do manifesto na abertura.
- **Crash após o manifesto apontar o segmento:** as linhas completas são recuperadas; a contagem é recalculada lendo o arquivo.
- **Corte no meio de uma linha:** JSON inválido ou checksum divergente é pulado; as demais linhas seguem.
- **Dois/mais journals no mesmo diretório:** segmentos da mesma geração são descobertos e reconciliados na abertura. O manifesto é atualizado por escrita atômica (`tmp` + `rename`).
- **Rotação:** quando `bytes + próxima linha > maxBytes`, o segmento ativo é fechado e outro é aberto. Entradas maiores que `maxBytes` ocupam um segmento sozinhas.
- **Trim:** remove segmentos inteiros por idade (`lastTimestamp`) e por tamanho, sempre mantendo pelo menos um segmento e nunca o ativo.

## Uso no motor

O adaptador do motor pode gravar cada evento recebido com `scope` lógico (`messages`, `receipts`, `state`) e `key` idempotente (`wamid`, id do recibo). No replay, use `deduplicateScopeKey` para reconstruir o estado final antes de reenviar ao painel:

```ts
const entradas = [];
for await (const e of journal.replay(() => {})) entradas.push(e);
const estado = deduplicateScopeKey(entradas.filter((e) => e.scope === 'messages'));
```

O journal não implementa autorização, vínculo de chip, transporte nem retry HTTP. Essas camadas ficam acima dele no motor novo.
