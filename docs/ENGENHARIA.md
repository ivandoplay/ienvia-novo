# Guia de engenharia — implementação e limites

Este guia descreve contratos locais, não certifica produção. Para operações reais,
ler AGENTS.md e o estado privado. Não publicar dados, sessões, recibos ou credenciais.

## Fontes de verdade

- Node **24.x**: `.nvmrc` e manifests; instalar versões fixadas pelos lockfiles.
- Dependências: raiz (shared/web), `motor/` e `laboratorios/motor-novo/` têm instalação separada.
- `motor/` é o runtime WhatsApp existente, pacote 6.4.4. Versão do arquivo não prova instalação no aparelho.
- `src/lib/motor/` é `@ienvia/motor-experimental`, protótipo TypeScript; depende do journal do laboratório. Não há integração comprovada com o runtime existente.
- `laboratorios/motor-novo/` contém regras MJS e journal TypeScript. Não conecta WhatsApp.
- Estado local de referência antes desta manutenção: commit `ba98ab4`. Mudanças de manutenção locais, com commit autorizado; sem push/deploy.
- Documentos de fases e contagens anteriores são históricos. Validar o comando atual antes de repetir uma conclusão.

## Instalação e desenvolvimento

```sh
nvm use
npm ci
npm ci --prefix motor
npm ci --prefix laboratorios/motor-novo
npm run dev
```

Preparar variáveis apenas em ambiente privado, com projeto de desenvolvimento isolado;
consultar os exemplos existentes e `INFRA-E-DEPLOY.md`. Nunca reutilizar credenciais de
produção em testes. Não executar `motor` start, reconnect, campanhas ou migrações ao instalar.
As instalações desta manutenção usaram `--ignore-scripts`; as suítes listadas foram executadas depois.

## Arquitetura conservadora

```mermaid
flowchart TD
  UI[Componentes e hooks Inbox] --> A[Server Actions autenticadas]
  A --> S[Cliente de sessão / RPCs com autorização]
  S --> DB[(Postgres / RLS)]
  E[Evolution] --> W[Porteiro Cloudflare]
  W --> N[Next webhook ou Supabase Edge]
  N --> P[Parser e processamento Evolution]
  P --> DB
  P --> IA[Atendente: turno, contexto, provedores, entrega]
  IA --> DB
  IA --> PR[Gemini / OpenRouter / NVIDIA / Groq]
  M[motor/ Baileys existente] --> API[API motor: identidade, eventos, mídia, recibos]
  API --> DB
  X[src/lib/motor experimental] --> J[laboratorios/motor-novo/journal.ts]
```

Não criar uma camada genérica de serviços para tudo. Preservar vocabulário do domínio,
rotas e fachadas existentes. Ações validam entrada/sessão; módulos de dados não substituem
as regras do banco; o uso de service role exige autorização explícita antes da chamada.

### Estúdio

`web/src/lib/ia/estudio.ts` continua a fachada pública: normalização, validação,
seleção de contexto e importação/exportação. `estudio/tipos.ts`, `limites.ts` e `zip.ts`
isolam contratos e o codec ZIP puro. Sem banco ou dependências Node nessas unidades.
Manter o import map Deno da Edge Function sincronizado ao extrair módulos.

### IA

O atendente orquestra obtenção do turno, histórico pendente, treinamento, anexo,
provedores, envio e encerramento. Não responder a histórico como se fosse inbound live.
A transcrição Groq/Gemini recebe o orçamento restante do turno, descontada a reserva
para entrega. Cada fallback usa apenas o tempo ainda disponível; consultas ao banco
não ganharam cancelamento global nesta manutenção. O atendente ainda precisa de
extrações graduais para contexto, transcrição e entrega; não foi reescrito.

### WhatsApp e integrações

Separar conexão, captura, persistência e confirmação do provedor. Timeout após envio
é resultado incerto, não autorização para reenviar. Preservar sessão, pausas, identidade
PN/LID e idempotência operacional. Histórico `MESSAGES_SET` passa pelo Porteiro sem
ser convertido em `MESSAGES_UPSERT`; o backend continua responsável pela classificação.
O Bearer na borda não equivale a autenticar um workspace: a validação efetiva é no destino.
A leitura do Porteiro para acima de 4.000.000 bytes, inclusive sem Content-Length.
O ingresso compartilhado Next/Edge também limita bytes via `http/corpo.ts`. As demais
entradas do motor ainda precisam de revisão de streaming.

### Journal experimental

Recibo não rebaixa mensagem lida/entregue nem troca o timestamp de criação no replay.
Novas atualizações persistem status e ID do provedor numa única entrada; eventos antigos
continuam legíveis. Segmentos empatados em timestamp preservam a ordem do manifesto.
Arquivos órfãos sem ordem registrada e relógio regressivo ainda exigem contrato mais forte.

Sem checkpoint, o adaptador não apaga segmentos ao fazer trim: preserva o estado e
recusa novos appends ao atingir `maxFileSize * maxFiles`. Isso é proteção contra perda,
não compactação pronta para produção. O journal genérico mantém sua política original
quando `preserveSegments` não está habilitado. Scope/key são metadados: append não
garante deduplicação; descartar toda repetição apagaria transições legítimas recorrentes.
Continuam pendentes isolamento multiwriter, corrupção fail-closed e checkpoint validado.

## Banco, migrações e segurança

Não alterar migração histórica para atualizar banco já instalado. Uma correção de assinatura
RPC precisa de migração incremental, compatibilidade com chamadas antigas, grants,
search_path fixo e testes de isolamento antes de aprovação operacional.
A divergência do retrato foi isolada à edição posterior da migração histórica phase3_crm.
Seu conteúdo foi restaurado exatamente ao commit 23e3e36 (origem do retrato). Os hashes
remotos não mudaram. O retrato passou a declarar o cutoff das migrações existentes naquele
commit, `20261128150000_campaign_rhythm_visibility.sql`; o teste reconstrói esse prefixo.

A evolução está em `20261128160000_contacts_directory_tag_filter.sql`: nova assinatura
com sete argumentos obrigatórios e fachada de seis com defaults, evitando overload
ambíguo. Inclui filtro manual e por etiqueta, mantendo workspace obrigatório e RLS.
O DROP é restrito e transacional, sem CASCADE: dependências desconhecidas bloqueiam a
migração em vez de serem apagadas. O upgrade da assinatura intermediária e a reaplicação
passam em PGlite; revisar dependências reais e backup antes de qualquer aplicação remota.
Esta migração **não foi aplicada em produção**. Não há garantia de paridade com o estado
remoto atual só porque o retrato histórico foi reproduzido.

RLS não protege service role. Para cada entrada privilegiada verificar: sessão/token,
workspace derivado no servidor, recurso pertencente ao workspace, papel necessário,
validação de tamanho/estrutura e resultado da RPC. As suítes não são certificação exaustiva.

## Convenções, contribuição e decisões

1. Mudança pequena e reversível, com teste que caracteriza o contrato. Sem renomeação em massa.
2. Preservar fachada enquanto os consumidores migram; extrair por responsabilidade real.
3. Não editar snapshots ou afrouxar asserções só para passar. Distinguir falha prévia de regressão.
4. Não commitar artefatos, segredos, sessões ou instalações; confirmar `git diff --check` e `repo:check`.
5. Tipos → lint → testes pertinentes → banco isolado → build → navegador desktop/celular.
6. Publicação é decisão separada: nunca push/merge/deploy ou migração por inferência.

Decisões desta manutenção: manter arquitetura existente; distinguir os três motores;
preferir falha explícita a apagar journal sem checkpoint; preservar a fachada do Estúdio;
CI sem segredos/deploy. Reversão: desfazer somente os hunks desta manutenção, preservando
mudanças anteriores e os dados locais. Não usar reset/clean nem apagar journals como rollback.

## Validação e entrega

O índice de comandos é `tests/README.md`. O workflow `.github/workflows/verificacao.yml`
foi preparado localmente; ainda não foi executado no GitHub. Jobs não publicam e não usam
segredos de produção. Falhas conhecidas dos E2E continuam bloqueando o aceite global; os testes de banco
não dependem mais de uma migração histórica editada. Validação visual parcial não equivale a aceite integral desktop/mobile.
