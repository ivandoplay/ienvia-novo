> **Nota de atualização:** esta passagem é histórica. Comece por [GUIA-PARA-IA.md](GUIA-PARA-IA.md) e pelo topo de [CONTINUIDADE.md](CONTINUIDADE.md); há journal experimental no laboratório, e os demais estados precisam de verificação atual.

# Passagem de desenvolvimento — Ienvia

> Leia este documento antes de executar qualquer comando com efeitos externos. O objetivo é continuar sem depender do chat, não repetir operações passadas.

## Atualização prioritária

O estado de implementação e a autorização mais recentes estão no início de
[CONTINUIDADE.md](CONTINUIDADE.md) e em [ENGENHARIA.md](ENGENHARIA.md).
As seções abaixo preservam a passagem histórica: o laboratório já possui journal e
há protótipo TS separado em `src/lib/motor/`; não são o runtime `motor/`.
As branches foram integradas anteriormente em `ba98ab4`; a manutenção atual permanece
local. Auto-deploy foi desabilitado anteriormente; não reativar por inferência.
Não repetir contagens antigas como resultado atual. Não retomar operações reais.

## 1. Missão e decisão vigente

O produto é um atendimento/CRM WhatsApp multiempresa, com Inbox, mídias, campanhas, biblioteca de áudios e IA com transferência para atendimento humano.

**A decisão mais recente para o motor é começar uma implementação independente do zero**, em `laboratorios/motor-novo/`. Uma tentativa anterior de portar o motor do Zap Studio foi superada por essa decisão. Não copiar essa tentativa para o novo laboratório, não confundir uma sessão de diagnóstico com o motor novo e não substituir o runtime atual por um protótipo incompleto.

O trabalho imediato foi organizar e documentar o workspace. **Não há autorização implícita para retomar envios, reconectar contas, publicar produção ou aplicar migrações ao assumir esta tarefa.**

## 2. Ordem de leitura

1. `AGENTS.md` — regras de manutenção.
2. Este documento — decisões, estado e roteiro.
3. `docs/CONTINUIDADE.md` — resumo técnico corrente.
4. `docs/ORGANIZACAO.md` — estrutura e arquivos externos ao Git.
5. `tests/README.md` — comandos e escopo de testes.
6. `laboratorios/motor-novo/README.md` — implementação nova e limites.
7. `/home/user/operacao/ESTADO-PRIVADO.md` — quando houver operação real; NÃO publicar.
8. Documento da área antes de editar: banco, infraestrutura, Inbox, IA ou motor.

Documentos antigos de auditoria, contagens de testes e estados de conexão são históricos. O código e as fontes consultadas são a referência técnica; o banco/provedor devem ser consultados para saber estado real atual.

## 3. Repositório e branches

- Repositório: `ivandoplay/ienvia-novo`.
- Pasta canônica: `/home/user/ienvia`.
- `main`: linha de produção. Último commit de motor conhecido nesta passagem: `7a9c407` (pacote 6.4.4). Confirmar remoto antes de publicar.
- Organização e laboratório novo: `chore/organizacao-workspace-e-motor-novo`, commit inicial `528be2c`; esta documentação pode acrescentar commits na mesma branch.
- O push dessa branch não fez merge em `main`. Provedores podem produzir previews automaticamente; não confundir preview com aceite de produção.
- Configuração local do Git e processos podem desaparecer após restauração do sandbox. Não colocar token na URL do remoto. Não refazer commits/envios sem verificar o que já existe remotamente.

## 4. Mapa de implementação

| Local | Responsabilidade |
|---|---|
| `web/src/app/(painel)/inbox/acoes.ts` | Ações de envio manual e finalização no produto |
| `web/src/lib/evolution/cliente.ts` | Cliente do provedor Evolution |
| `web/src/lib/evolution/aviso.ts` | Parser de eventos e identificação de conteúdo |
| `web/src/lib/evolution/processar-aviso.ts` | Ingresso de eventos, autenticação, separação de histórico/live |
| `web/src/lib/evolution/historico.ts` | Recuperação paginada e fila exclusiva de histórico |
| `web/src/app/api/webhooks/evolution/route.ts` | Porta Next.js de webhook |
| `supabase/functions/` | Funções Edge; verificar portas principais em INFRA-E-DEPLOY |
| `web/src/app/api/motor/` | APIs do motor existente, não APIs v2 novas |
| `motor/src/sessoes.mjs` | Socket/sessões, eventos, extração e processamento de filas atuais |
| `motor/src/fila-historico.mjs` | Fila persistente do motor existente |
| `motor/src/supervisor.mjs` | Exclusão mútua e supervisão do runtime existente |
| `shared/src/motor/regras.ts` | Versão/regras do pacote do motor existente |
| `supabase/migrations/` | Histórico de esquema e funções. NÃO executar em lote na produção |
| `laboratorios/motor-novo/src/conversas.mjs` | Único módulo funcional do motor novo nesta passagem |

Para o mapa ampliado, consultar `docs/MAPA-DO-CODIGO.md`; confirmar os caminhos no filesystem, pois alguns documentos são históricos.

## 5. Estado real por frente

| Frente | Comprovado | Não comprovado / pendência |
|---|---|---|
| Motor existente | Pacote 6.4.4 publicado anteriormente; correções locais testadas | Recebimento no Termux não foi encerrado como resolvido |
| Sessão local de diagnóstico | Recebeu áudio real autorizado; houve lote pequeno de histórico em observação posterior | Não há cópia completa de todo o WhatsApp; não é motor novo integrado |
| Evolution | Snapshot de conversas/mensagens recuperado; identidades verificadas por IDs reais | Cobertura global e estado atual da conexão não são garantidos pelo snapshot |
| Arquivamento WhatsApp | API retornou sucesso em tentativas | Usuário informou que não apareceu; teste por telefone também não funcionou no aparelho. NÃO declarar resolvido |
| Respostas de apresentação | Cinco envios anteriores e um novo foram confirmados nos recibos | Rodada interrompida por desconexão; não foi completada |
| Motor novo | Regras puras e oito testes sintéticos | Sem journal, conexão, persistência de sessão, APIs, mídias ou envio |
| Organização | Código novo no Git, testes separados, referências arquivadas e estado documentado | Não implica homologação do produto inteiro ou correção dos incidentes |

Os números de atendimento e seus detalhes ficam no estado privado. Não usar a lista de pendentes como verdade permanente nem inferir pendência por unreadCount.

## 6. Regras de negócio a preservar

- Separar conta/workspace, aparelho/executor, chip/instância, contato e conversa. Nunca acessar dados de outro workspace por IDs passados pelo cliente.
- Histórico não é evento novo para IA. Importação/recuperação não deve gerar respostas automáticas ou alterar arbitrariamente o status da campanha.
- Mensagem não lida, conversa cuja última mensagem veio do contato e atendimento pendente são conceitos diferentes.
- Respostas automáticas de clientes contam como resposta no escopo de follow-up autorizado.
- Não enviar o mesmo áudio duas vezes ao mesmo cliente. Opt-out e supressão têm precedência.
- IDs de mensagem são necessários para deduplicação. Nome/foto não confirmam vínculo LID/telefone; somente evidência explícita e sem conflitos.
- WhatsApp arquivado é estado do próprio WhatsApp, não stage/arquivo local da Inbox. HTTP 2xx sozinho não prova que sincronizou no aparelho.
- Preservar mensagens, sessões, credenciais, vínculos, backups e pausas manuais. Não limpar autenticação para mascarar falha.
- O motor deve suportar áudio normal e voz nativa; ter duração ou arquivo OGG não prova reprodução no player web.
- Não usar clientes reais para verificar correções. Números de teste autorizados estão no estado privado.

## 7. Lições técnicas que não devem se perder

### Baileys

Foi lida a fonte oficial da versão 7.0.0-rc14. `fetchMessageHistory(50, keyReal, timestampOriginal)` pagina uma conversa a partir de uma âncora real. Isso não é um método para enumerar toda a conta. `syncFullHistory` e `shouldSyncHistoryMessage` habilitam recepção/processamento, não garantem reenvio do bootstrap de uma sessão já vinculada.

O diagnóstico local foi inicialmente pareado com histórico desativado por erro de configuração do teste. Isso não prova a causa da falha de produção, onde o histórico estava habilitado.

Uma operação de baixo nível `FULL_HISTORY_SYNC_ON_DEMAND`, trazida do fluxo antigo, retornou código 5 `ERROR_HOSTED_DEVICE_NOT_CONNECTED` mesmo após o usuário abrir o aplicativo principal. Não tratar isso como prova de internet desligada, nem repetir esse pedido indefinidamente. A paginação oficial posteriormente teve um lote pequeno observado; não equivale a recuperar a conta inteira.

### Evolution e persistência

A versão de servidor observada foi 2.3.8. O webhook já separa `MESSAGES_SET` do fluxo ao vivo e há rotinas de histórico existentes. Antes de criar outra integração, ler essas rotinas. Invocar cron geral para recuperar histórico pode também processar campanhas; preferir porta exclusiva e revisar efeitos antes de executar.

A confirmação de envio deve ser reconciliada pelo ID do provedor e estado persistido. Um timeout após despacho é resultado incerto: parar, não reenviar. O fluxo manual existente prepara a mensagem por `start_my_workspace_resource_message`, chama o provedor e finaliza por `finish_my_text_message`; não chamar apenas o primeiro passo para Evolution achando que ele já enviou.

## 8. Limites do módulo novo atual

O estado é apenas em memória. Cada instância do estado ainda pressupõe uma única conta/chip; essa separação terá que ser explícita no serviço. Timestamp precisa ter unidade definida no futuro contrato. Não há fusão PN/LID. Deduplicação simples por JID/ID ainda não enriquece um stub previamente registrado. Empates de direção com mesmo timestamp são indicados como indeterminados. Ainda não há fila, protocolo de confirmação ou envio.

Não conectar esse módulo ao WhatsApp nem usá-lo para totais de atendimento sem implementar e testar essas limitações.

## 9. Próxima entrega recomendada: journal durável

Implementar primeiro dentro do laboratório, com dados sintéticos:

- Envelope versionado: accountScope, instanceScope, eventID, providerID, source, capturedAt, occurredAt com unidade, tipo e dados normalizados.
- Append durável antes de processar; confirmar remoção/ack somente após recibo persistente verificado.
- Dedup por escopo e ID, atualização/enriquecimento sem duplicação, replay após crash e corrupção preservada com erro explícito.
- Limites de disco e de lote, gravação atômica, permissões privadas, proteção contra symlinks e duas instâncias sobre a mesma sessão.
- Exclusão de visualização única e de protocolos com material criptográfico das projeções/logs.
- Métricas separadas: socket, eventos capturados, persistidos, sincronização de histórico e dados efetivamente gravados no servidor.

Aceite: os testes passam após falhas simuladas antes/depois de escrita e ack; nenhum evento confirmado some; nenhum envio é executado; não usa credenciais reais.

Só depois implementar adaptador, APIs isoladas, integração Inbox, mídias e migração reversível. Mudar versão fixada da biblioteca requer revisar compatibilidade e documentação, não usar automaticamente a mais nova.

## 10. Validação e publicação

Comandos na raiz, Node 24:

```bash
npm run test:motor-novo
npm run test:tooling
npm run repo:check
npm run workspace:check -- /home/user
```

Esses comandos não testam o produto inteiro. Se alterar produto/banco: executar check, lint, testes pertinentes e build; mudanças de UI exigem Playwright real desktop/mobile. Testes de banco em memória não autorizam migrações em produção. Não reexecutar ferramentas de envio/publicação presentes na operação como forma de testar.

Antes de commit: diff, caminhos privados, segredos reais, arquivos grandes e branch. Antes de merge/deploy de produção: autorização e evidências da área afetada. Guardar recibos fora do Git; atualizar este documento e continuidade quando o estado mudar.

## 11. Dados privados e backup

No workspace, `/home/user/operacao/ESTADO-PRIVADO.md` contém IDs e caminhos dos recibos, sem precisar imprimir tokens. `.env` está fora do Git. Referências históricas foram arquivadas com manifesto e hash em `/home/user/arquivo/`.

Um ZIP completo foi solicitado pelo proprietário e inclui `.env`, sessões e dados locais. Ele é **sensível, sem senha e não pode ser publicado**. Fica em `.cache/exportacoes/`; deve ser baixado porque cache não tem persistência garantida. Backup de arquivos não restaura serviços externos ou processos, nem é snapshot transacional de arquivos que estavam sendo alterados.

Ao restaurar: tratar extração e dependências com cuidado, revisar scripts, configurar Node 24, restaurar arquivos privados com permissões restritas e não iniciar processos automaticamente. Links absolutos e caminhos `/home/user` precisam ser ajustados fora desse ambiente.

## 12. Primeiros 15 minutos de outra IA

1. Ler os documentos na ordem e o estado privado, sem exibir segredos.
2. Conferir branch/commit/diff, versões de Node e dependências. Não presumir processos vivos.
3. Identificar o pedido ativo e se exige autorização adicional para efeitos externos.
4. Rodar os testes seguros acima e anotar qualquer divergência.
5. Trabalhar no journal do laboratório se o pedido continuar sendo o motor novo; não misturar com campanha, arquivamento ou port antigo.
6. Ao parar, registrar arquivos alterados, testes executados, estado comprovado, pendências e próximo passo. Nunca escrever apenas “funcionando” sem dizer o que foi verificado.
