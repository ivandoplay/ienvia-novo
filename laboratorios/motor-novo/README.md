# Motor novo — laboratório independente

Implementação iniciada do zero, isolada do motor de produção. **Não conecta ao WhatsApp, não tem APIs implementadas e não substitui `motor/`.** Nenhum código dos motores anteriores foi copiado para este laboratório.

## Estrutura

```text
src/                 Regras e futuras implementações do protótipo
  conversas.mjs      Classificação individual e projeção de pendências
journal.ts           Journal experimental e persistência segmentada
journal*.test.ts     Contratos sintéticos de persistência e stress
tests/               Testes automatizados com dados sintéticos
package.json         Comandos próprios; Node.js 24 ou superior
```

Futuros dados locais devem ficar em `private/` ou `.runtime/`, ambos ignorados pelo Git. Nunca usar clientes reais como fixtures.

## Executar

Na raiz do repositório:

```bash
npm run test:motor-novo
```

Ou nesta pasta: `npm test`. Não há comando `start`: conexão WhatsApp não existe. Há journal experimental; não equivale a persistência completa de sessão.

`npm test` roda regras, journal e stress. Instalar dependências com `npm ci` nesta pasta.
Limites de segurança e distinção do protótipo TS: [guia de engenharia](../../docs/ENGENHARIA.md).

## Decisões aprovadas

- Desenvolver primeiro no workspace; ele não é hospedagem 24/7.
- Testes reais somente entre os dois números autorizados, mantidos na operação privada.
- Conversas individuais, incluindo arquivadas; excluir grupos, canais e status da Inbox.
- Sem resposta: última mensagem útil observada veio do contato, mesmo se automática ou já lida.
- Histórico incompleto não pode ser apresentado como total da conta.
- Não apagar credenciais, alterar produção, iniciar campanhas ou conectar uma segunda instância à mesma sessão durante testes.

## Implementado

`src/conversas.mjs` oferece classificação de JID, deduplicação, projeção por timestamp e indicação de cobertura parcial. Empate temporal entre sentidos opostos é indeterminado. Não resolve pares PN/LID, não calcula não lidas e não confirma totais globais.

## Próximas etapas e aceite

1. Journal durável com confirmação explícita, reabertura, limites de disco, deduplicação e testes de falha.
2. Adaptador Baileys por versão fixada e documentação oficial; credenciais privadas, exclusão mútua da sessão e reconexão sem limpeza automática.
3. Recebimento real de texto/voz e captura de histórico; paginação somente por âncoras reais. Separar novo, histórico, protocolo e conteúdo indisponível.
4. APIs novas em ambiente isolado: autenticação por aparelho, vínculo autorizado de chip e recibo por evento. Não implementar esses endpoints em produção nesta etapa.
5. Integração com Inbox e mídias, testes desktop/mobile e regressão. Histórico nunca deve disparar IA.
6. Só depois: envios idempotentes, campanhas, atualização assinada e migração reversível.

Fluxo proposto: adaptador → journal privado → normalização → projeções → fila de eventos → API autenticada → recibo durável → confirmação local.

Propostas de APIs, ainda inexistentes: `POST /api/motor-v2/pair`, `POST /api/motor-v2/heartbeat`, `POST /api/motor-v2/events/batch`. Workspace e chip são resolvidos pelo servidor a partir do vínculo autenticado, não aceitos livremente do cliente.

Estado geral: [continuidade](../../docs/CONTINUIDADE.md). Experimentos antigos e evidências reais ficam fora do Git; eles não são parte deste protótipo.
