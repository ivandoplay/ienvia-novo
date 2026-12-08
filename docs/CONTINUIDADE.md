# Continuidade — ponto de retomada obrigatório

Este arquivo descreve o trabalho atual. Relatórios antigos não são prova do estado corrente de produção. Identificadores de clientes, credenciais, recibos e comandos operacionais reais ficam **fora do Git**.

Guia ampliado: [passagem para outra IA](PASSAGEM-PARA-OUTRA-IA.md). Texto de abertura: [prompt de retomada](PROMPT-DE-RETOMADA.md).

## Atualização de engenharia local (prevalece sobre os estados históricos abaixo)

O usuário autorizou correções locais e commit, sem push/merge/deploy. Deploy na Vercel
somente mediante novo pedido explícito. Referência anterior: `ba98ab4`. Preservar fora do
commit os cinco modos executáveis já modificados antes desta manutenção.

### Validação mais recente

- Node 24; suíte principal completa com dois workers: **1.182 testes passaram**, 73 arquivos.
- Motor existente: **138 passaram**. Protótipo TS: **21 passaram**.
- Laboratório: **8 regras, 21 journal e 9 stress passaram**.
- Segurança no navegador após correção dos alertas e atualização do contrato do dublê:
  **4 E2E passaram**, desktop e celular. Enfileirado não é entregue.
- Tipos/lints e build Webpack passaram na rodada final antes do commit. CI remoto ainda não rodou.
- Histórico de E2E amplo: 183 passaram, 32 falharam, 9 ignorados, 1 interrompido e
  237 não rodaram. Recorte celular anterior: 12 passaram e 1 falhou (barra fixed vs static).
  Esses conjuntos NÃO foram integralmente homologados. Não chamar de produto aprovado.
- O build Turbopack anterior foi encerrado com código 137. A alternativa Webpack passou.

### Implementação

Replay/retensão limitada e ordem de segmentos no protótipo; encaminhamento MESSAGES_SET;
limites de bytes no Porteiro e no ingresso Evolution Next/Edge; orçamento compartilhado de
transcrição; extração de tipos/limites/ZIP com import map Deno; remoção de bindings mortos;
CI e guias. Alertas agora retornam resultado, checam erro na finalização, aceitam o telefone
em dígitos da RPC e não afirmam sucesso quando só houve fila ou falha.

Banco: a divergência foi isolada à edição histórica de `phase3_crm` (commit 7b3c85d).
Restaurado o conteúdo original, igual ao commit do retrato remoto 23e3e36. Nova migração
`20261128160000_contacts_directory_tag_filter.sql` contém a evolução, com overload de
sete argumentos obrigatórios e fachada de seis argumentos/defaults. Testado upgrade da
assinatura intermediária, reaplicação, filtro manual, etiqueta e isolamento entre empresas.
O retrato remoto mantém todos os hashes anteriores; ganhou apenas proveniência e cutoff.
O teste compara o prefixo histórico ao retrato; as regras de segurança e CRM validam o
esquema mais recente. **A nova migração não foi aplicada em produção.**

### Pendências de aceite global

E2E amplos, revisão exaustiva das entradas privilegiadas, checkpoint/corrupção/multiwriter
do journal, limites das demais entradas e extração gradual Inbox/atendente. Runtime Deno
remoto e WhatsApp real não foram executados. O commit é um marco de manutenção validada,
não conclusão de todas as fases ou autorização para publicar. Ver [ENGENHARIA.md](ENGENHARIA.md).

## Onde trabalhar

- Repositório canônico: `ivandoplay/ienvia-novo`, pasta `/home/user/ienvia`.
- `main` é a linha de produção. Esta organização foi preparada na branch `chore/organizacao-workspace-e-motor-novo`; não implica merge nem publicação de produção.
- Painel em `web/`; regras em `shared/`; motor existente em `motor/`.
- Pacote do motor existente: **6.4.4**, ver `motor/package.json`. Isso não prova versão instalada ou conexão em qualquer aparelho.
- Projeto novo iniciado do zero: **`laboratorios/motor-novo/`**. É experimental e não conecta ao WhatsApp. Não substituir o motor de produção por ele.
- Estado detalhado de operações: `/home/user/operacao/ESTADO-PRIVADO.md`.

## O que está comprovado

### Motor existente e recebimento

Foram publicadas correções 6.4.3/6.4.4 de reconexão, preservação de mensagens sem conteúdo e processamento de filas com sessão ativa. Testes locais dessas versões não encerraram a falha de entrada relatada pelo usuário. **Conectado, envio aceito e captura visual de uma saída não provam recebimento ou recuperação de histórico.**

### Correções locais do motor (28/11/2026, não publicadas)

O pacote continua **6.4.4**; nada foi publicado nem validado com chip real. Alterações testadas localmente: comando de conexão antigo não derruba sessão nova; mídia acima de 25 MB é marcada como `too_large` (com aviso ao painel) em vez de travar a fila; mídia expirada usa `reuploadRequest` do Baileys; leituras pendentes são podadas após 7 dias; `receivedPendingNotifications`/`isLatest` marcam sincronização; página local ganhou Host restrito, comparação de token em tempo constante, CSP e novo visual; o painel do terminal foi redesenhado. Verificação: 137 testes do motor e 1.152 do painel passando, `check` e `lint` limpos. Ainda **não há prova de recebimento real**.

### Recuperação com Evolution

A recuperação operacional obteve registros de conversas/mensagens e identificou contatos por evidências de IDs reais de mensagens. Uma lista privada de pendências foi produzida, com cobertura parcial explícita. Não usar esses registros como fixtures nem considerar a lista permanentemente atualizada. Grupos, eventos de protocolo, conversas não lidas e conversas sem resposta são coisas diferentes.

Houve confirmação de API para arquivamento, mas o usuário informou que as conversas não apareceram arquivadas no aparelho. O teste alternativo também não foi confirmado pelo usuário. **Arquivamento não resolvido; não repetir em lote nem afirmar concluído.**

### Respostas autorizadas

O usuário autorizou uma rodada finita da apresentação da biblioteca para respondentes da campanha, incluindo respostas automáticas, excluindo duplicados e opt-outs. A rodada parou quando a instância Evolution ficou desconectada, após um envio novo confirmado como entregue. Havia cinco apresentações anteriores confirmadas. Recibos, números e estado por destinatário estão no diretório operacional privado.

**Não retomar scripts antigos automaticamente.** Reconciliar banco, registros do provedor, chaves de idempotência e ledger antes de uma continuação. O pedido atual é organização do projeto, não continuação dos envios.

### Motor novo

Apenas regras puras de classificação de conversas, deduplicação e projeção de pendências foram implementadas; oito testes sintéticos. Ainda faltam journal, adaptador, APIs, integração, mídia, envios e migração. Ver [README do laboratório](../laboratorios/motor-novo/README.md).

## Próximo trabalho técnico

1. Consolidar journal durável e testes de falha do motor novo, sem produção.
2. Adaptador Baileys baseado na fonte/documentação da versão fixada. `fetchMessageHistory` pagina por conversa com chave real; não garante bootstrap global de uma sessão reconectada.
3. Persistência e APIs isoladas com deduplicação e confirmação por evento; nada de reenvio de histórico pelo fluxo de IA ao vivo.
4. Entrada real e mídias na Inbox precisam de validação ponta a ponta, desktop/mobile, antes de declarar correção ou publicar código funcional.
5. Arquivamento WhatsApp continua sem resultado confirmado no aparelho.

## Restrições obrigatórias

- Não executar migrações históricas, scripts de publicação ou envio para recuperar contexto.
- Não apagar autenticação, revogar aparelhos ou iniciar pareamento sem autorização específica.
- Não alterar campanhas, pausas manuais, estado de IA ou contatos como efeito colateral de testes/organização.
- Não repetir áudio para reparar visibilidade nem fabricar mensagens recebidas ou status de respondido.
- Não colocar credenciais, sessões, IDs operacionais, conversas ou telefones reais em código/documentação pública.
- Processos de sandbox podem parar entre turnos; consultar liveness antes de dizer que algo continua ativo. Não prometer monitoramento 24/7.

## Roteiro para retomar sem o chat

1. Ler este arquivo, `docs/ORGANIZACAO.md`, `tests/README.md` e `laboratorios/motor-novo/README.md`.
2. Conferir `git status`, branch e `git log -5 --oneline`.
3. Se envolver operação real, ler o estado privado e recibos; consultar estado atual antes de escrever ou enviar.
4. Alterar somente o componente pertinente; manter testes sintéticos separados de evidências reais.
5. Executar testes pertinentes, `npm run repo:check` e `npm run workspace:check -- /home/user`.
6. Antes de commit, revisar diff e segredos. Antes de produção, validar testes e UI pertinentes, com autorização de publicação.
7. Atualizar a continuidade e o estado privado com resultado comprovado, pendências e próximo passo.
