# Guia prático para uma IA que acabou de chegar

Este guia foi elaborado a partir do repositório no commit de código `81073a6`; detalhes do ambiente e serviços podem mudar. É um mapa, não prova de estado atual em produção. Em caso de conflito, prevalecem o pedido atual do usuário, as instruções aplicáveis, o código e as evidências atuais; documentos antigos são contexto histórico. Antes de qualquer ação externa, confira o alvo e a autorização. **Não há segredos neste guia.**

## Primeiros dez minutos

1. Leia [`AGENTS.md`](../AGENTS.md), este guia e o início de [`CONTINUIDADE.md`](CONTINUIDADE.md). Para trabalho web, leia também [`web/AGENTS.md`](../web/AGENTS.md).
2. Rode `git status -sb`, `git log -5 --oneline`, `git remote -v` (sem expor credenciais embutidas) e `node -v`. Verifique alterações existentes antes de editar; não restaure arquivos de terceiros por conveniência. Processos e dependências podem desaparecer entre sessões.
3. Identifique a área na tabela abaixo, leia seus arquivos reais e testes; não parta de contagens ou nomes de função de um documento antigo sem conferir.
4. Determine se o pedido é só local ou se autoriza ações externas. Nunca assuma que autorização para commit também autoriza push, merge, migração, deploy ou envio de WhatsApp.
5. Faça alteração focada, teste falha e sucesso, rode os testes pertinentes; reporte claramente o que foi verificado e o que ficou pendente.

## O produto em uma tela

```text
Pessoa no navegador ──> web/ (Next.js: páginas, ações e APIs)
                              │
                              ├──> Supabase: Auth, Postgres/RLS/RPC, Storage, Edge
                              ├──> Evolution API: chips e mensagens na nuvem
                              └──> APIs do motor local <── motor/ no aparelho do cliente
Evolution ──> cloudflare/porteiro/ ──> webhook Edge / rota web de reserva
                              │
                              └──> persistência + atendente IA, conforme regras
```

`shared/` reúne regras compartilhadas; `laboratorios/motor-novo/` é um experimento isolado. O diagrama descreve caminhos de código, não garante qual serviço está ativo agora. Na Inbox, envio manual pode registrar intenção, chamar provedor e finalizar resultado: leia a ação concreta, não presuma que uma RPC sozinha entregou a mensagem.

## Onde começar para cada pedido

| Área | Código de entrada | Testes e referências |
|---|---|---|
| Inbox, conversas e CRM | `web/src/app/(painel)/inbox/` (`page.tsx`, `painel-da-inbox.tsx`, `acoes.ts`, `crm-visoes.tsx`); `web/src/lib/dados/inbox.ts`; `web/src/lib/inbox/`; `web/src/styles/inbox.css` | `web/e2e/inbox.spec.ts`, `inbox-gestao.spec.ts`, `crm.spec.ts`, `web/test/` |
| Instâncias/chips | `web/src/app/(painel)/instancias/`, `web/src/lib/dados/instancias.ts`, `web/src/lib/evolution/` | `web/e2e/instancias.spec.ts`, `atendente.spec.ts` |
| IA, atendimento e treinamento | `web/src/lib/atendente/`, `web/src/lib/ia/`, `web/src/app/(painel)/inteligencia-artificial/`, `treinamento/` | `web/test/`, `web/e2e/motor-de-ia.spec.ts`, `treinamento.spec.ts`, `ensino.spec.ts` |
| Campanhas e segurança | `web/src/app/(painel)/campanhas/`, `seguranca/`; `web/src/lib/campanhas/` | `web/e2e/campanhas*.spec.ts`, `seguranca.spec.ts`; regras em `supabase/tests/` |
| Catálogo, áudio, PIX e simulador | `web/src/app/(painel)/catalogo/`, `audios/`, `simulador/`; `web/src/lib/recursos/`, `audio/` | `web/e2e/recursos-simulador.spec.ts`; testes web pertinentes |
| Recebimento e histórico Evolution | `web/src/lib/evolution/aviso.ts`, `processar-aviso.ts`, `historico.ts`; `web/src/app/api/webhooks/evolution/`; `supabase/functions/evolution-webhook/`; `cloudflare/porteiro/` | `web/test/historico-recuperacao.test.ts`, `supabase/tests/historico-recuperacao.test.ts`; [MOTOR-E-INTEGRACOES](MOTOR-E-INTEGRACOES.md) (histórico) |
| Motor local existente | `motor/src/`, `motor/test/`, `web/src/app/api/motor/`, `shared/src/motor/` | `npm run test:motor:existente`; `web/test/rota-da-midia-do-motor.test.ts`; `motor/LEIA-ME.md` |
| Motor novo experimental | `laboratorios/motor-novo/` e seu README; outro protótipo TS em `src/lib/motor/` | `npm run test:motor-novo`, `npm run test:motor`; não conectam automaticamente à produção |
| Banco, permissões e isolamento | `supabase/migrations/`, `supabase/tests/`; chamadas em `web/src/lib/dados/` e ações do servidor | `npm run test:db`, `isolamento.test.ts`, `permissoes.test.ts`, `esquema.test.ts` |
| Layout, navegação e tema | `web/src/components/casca/`, `web/src/components/tema/`, `web/src/lib/navegacao.ts`, `web/src/styles/` | `web/e2e/painel.spec.ts`, testes da tela, acessibilidade e celular |
| Entrada do projeto e infraestrutura | `README.md`, `docs/`, `web/.env.example`, `.github/workflows/`, `cloudflare/` | [ENGENHARIA](ENGENHARIA.md), [tests/README](../tests/README.md); validar configuração atual antes de operar |

As páginas e ações têm padrões semelhantes, mas **não são todas iguais**. Leia o fluxo específico antes de modificar. `(painel)` e `(plataforma)` são grupos de rotas Next, não aparecem na URL.

## Contratos de segurança e negócio

- **Multiempresa:** IDs vindos do cliente não provam pertencimento. Valide usuário, workspace, autorização e RLS/RPC em toda leitura/escrita; teste tentativa entre empresas e acesso sem permissão.
- **Chaves e contexto:** service role não equivale a usuário autenticado: `auth.uid()` pode ser nulo. Não leve segredo ao navegador, ao Git ou ao output. Funções privilegiadas precisam de escopo e permissões adequadas; confira `search_path` nas `security definer`.
- **Mensagens:** histórico, eventos ao vivo, não lidas e pendências são conceitos diferentes. Não disparar IA por recuperação de histórico, nem inferir entrega por conexão. Timeout depois de envio é incerto: reconciliar antes de qualquer repetição. Opt-out, supressão e pausas prevalecem.
- **Identidade:** não associar LID/telefone só por nome ou foto. Deduplique usando identificadores e escopo confiáveis; evite sobrescrever dados de outra empresa.
- **Sessões:** preservar credenciais e vínculos; não apagar sessão para contornar um problema. Não iniciar campanhas, pareamento ou testes reais sem autorização específica. Dublês nunca são prova de comportamento WhatsApp real.
- **Banco:** migração aplicada é imutável. Crie uma nova, verifique sequência, teste upgrade, concorrência e privilégios. Não execute automaticamente histórico de migrações no banco real. Compare o estado remoto antes de uma ação autorizada e trate registro de migrações/retrato de esquema com cuidado.
- **Mídia e entrada externa:** valide tipo, tamanho, permissões e limites antes de processar; não exponha Storage privado. Tenha cuidado com ZIP, streaming e payloads grandes.

## Fluxos que costumam dar trabalho

### Receber, recuperar e enviar

Para entrada Evolution, comece pelo webhook e pelo parser/processador; diferencie evento histórico de evento ao vivo e acompanhe a persistência, não apenas HTTP 200. A recuperação em `historico.ts` usa reserva e conclusão controladas pelo banco; a migração `20261128170000_history_recovery_lease.sql` define esse contrato. A reserva expira e só o proprietário válido conclui, evitando que outro worker sobrescreva o cursor. Teste concorrência, expiração e recomeço. A migração foi aplicada ao projeto documentado em continuidade; confirme que ela está instalada no alvo **antes** de usar esse código remotamente.

No envio, verifique registro, chamada ao provedor, confirmação e estado persistido. Reconciliar um resultado incerto é diferente de reenviar. Para diagnóstico local, prefira dublês; não dispare cron genérico sobre produção para recuperar histórico, pois pode ter outros efeitos.

### Inbox no celular

O menu `CRM e ferramentas` é uma cortina: no celular inicia fechado para não cobrir filtros; no computador permanece aberto. Os menus `Mais`, `Opções da mensagem` e `Abrir ferramentas de envio` escondem ações no celular: testes devem abri-los como uma pessoa faria. Não use `force: true` para mascarar interceptação de clique. Teste computador e celular, navegação por teclado, foco, overflow e acessibilidade quando relevantes.

### Motor existente x experimentos

`motor/` é um pacote separado com seu próprio lockfile e testes. `laboratorios/motor-novo/` tem regras e journal experimentais, mas não substitui o motor existente nem possui integração WhatsApp completa. `src/lib/motor/` é outro protótipo TypeScript. Não conecte, publique ou migre um experimento por inferência. Consulte também [ENGENHARIA](ENGENHARIA.md).

## Preparar e verificar localmente

Na raiz, Node **24.x** (`.nvmrc`):

```bash
node -v
npm ci
(cd motor && npm ci)                        # se usar o motor existente
(cd laboratorios/motor-novo && npm ci)       # se usar o laboratório
# Para executar o painel, copie web/.env.example para web/.env.local e configure em privado.
npm run check
npm run lint
npm test
npm run test:db
npm run test:tooling
npm run check:motor && npm run test:motor
npm run check:motor-novo && npm run test:motor-novo
npm run test:motor:existente
npm run build
npm run repo:check
```

`npm run verificar` é uma sequência fail-fast definida no `package.json`; veja o script atual antes de presumir o que ele cobre. `npm test` usa projetos Vitest configurados em `vitest.config.ts`. Testes de banco usam banco em memória/migrações, não provam estado remoto. Comandos de desenvolvimento/configuração podem apontar para serviços reais se você fornecer credenciais reais: confira o ambiente primeiro.

### Navegador (Playwright)

```bash
cd web
npx playwright install chromium  # em Linux pode precisar de --with-deps e privilégios
IENVIA_E2E_WEBPACK=1 npx playwright test
# recorte (seletores são exemplos; confirme os nomes atuais):
IENVIA_E2E_WEBPACK=1 npx playwright test e2e/inbox.spec.ts --project=celular
```

A configuração em `web/playwright.config.ts` monta Next e inicia dublês, usando uma execução serial. Portas locais: painel 3100; Supabase falso 54399; Evolution falsa 54398; IA falsa 54397. `reuseExistingServer: false`: porta ocupada impede a suíte; identifique o dono antes de parar algo. Builds E2E ficam em `web/.cache/next-e2e`; falhas e traces em `web/test-results/`, ignorados pelo Git. Em ambiente restrito, Webpack pode evitar estouro de memória; isso não comprova Turbopack. Para falha leia mensagem, snapshot e trace; corrija contrato ou produto, não apenas seletor.

### Escolha mínima por alteração

- UI/Inbox: tipos, lint e E2E da área em ambos os projetos; build se o componente/fluxo mudou.
- Banco/RLS/RPC: `npm run test:db` mais testes específicos de isolamento, privilégios e migração; verifique integração que chama a RPC.
- Webhook/IA/mídia: testes unitários de parser/limites/erros, banco quando houver persistência, e E2E pertinente; Deno check da Edge se alterada (comando no workflow).
- Motor: testes e check do pacote correto, e contratos da API afetada. O laboratório e o motor existente não são intercambiáveis.
- Só documentação: conferir links relativos, comandos e diff; registrar que nenhum teste funcional foi executado se for o caso.

## Publicação e continuidade

O repositório identificado é `ivandoplay/ienvia-novo`; confirme remoto e branch em cada sessão. `main` e a branch de trabalho podem divergir. Faça commit apenas dos arquivos pretendidos, sem credenciais nem artefatos. Push a uma branch não significa merge, aplicação de migração ou deploy. Verifique configurações atuais de Git/CI/hospedagem antes de publicar; não suponha que push nunca dispara automação externa. Não faça merge, deploy ou operação real sem a autorização adequada.

Ao encerrar uma tarefa significativa, atualize o início de `CONTINUIDADE.md` com referência verificável, alterações, resultados exatos, limites e próximo passo. Separe fatos locais de remotos e de planos. Não grave números de clientes, tokens, sessões, recibos ou dados privados no documento. Links históricos servem para entender decisões, não para assumir estado corrente.
