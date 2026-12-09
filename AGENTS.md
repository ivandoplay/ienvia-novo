# Ienvia — instruções para agentes e mantenedores

Este é um CRM multiempresa com atendimento por WhatsApp, painel Next.js, Supabase, Evolution e motor local. Leia este arquivo primeiro; depois use [docs/GUIA-PARA-IA.md](docs/GUIA-PARA-IA.md) como mapa operacional e [docs/CONTINUIDADE.md](docs/CONTINUIDADE.md) para o último estado registrado. Não trate relatórios antigos como retrato de produção. Confirme código, Git e serviços antes de concluir.

## Antes de mexer

1. Entenda o pedido e seu alcance; rode `git status -sb`, `git log -5 --oneline` e `node -v`. Preserve alterações que não são suas. A raiz do repositório é a pasta contendo este arquivo; caminhos absolutos em guias antigos são específicos de um ambiente.
2. Consulte o guia da área, a implementação e os testes existentes antes de criar novos caminhos. Em `web/`, leia também [web/AGENTS.md](web/AGENTS.md) e a documentação Next instalada quando pertinente.
3. Node 24 conforme `.nvmrc`. Comandos, dublês, mapa de testes e diagnóstico estão no [guia para IA](docs/GUIA-PARA-IA.md) e no [índice de testes](tests/README.md).
4. Segredos, sessões, dados reais, recibos e contatos ficam fora do Git, de logs e respostas. Não imprima `.env`; não exponha tokens em URLs, comandos visíveis ou documentação. Use apenas exemplos e dados sintéticos.
5. Produção pode ter operação real: não envie mensagens, reinicie campanhas, limpe autenticação, revogue aparelhos ou faça alterações destrutivas para testar. Alterações externas, migrações, merge e deploy dependem do pedido e da autorização aplicáveis; push, merge, migração e deploy são coisas diferentes.
6. Preserve isolamento por workspace, autenticação, RLS, pausas manuais, vínculos e idempotência. Histórico não é mensagem nova para a IA. Resultado de envio incerto não autoriza reenvio automático. Não altere migrações já aplicadas: crie outra e teste upgrade e permissões.
7. `motor/` é o motor existente; `laboratorios/motor-novo/` e `src/lib/motor/` são iniciativas distintas, não substitutos em produção. Leia os respectivos testes e README.
8. Ao terminar: rode verificações proporcionais, informe exatamente o que passou, falhou ou não foi executado e os limites de dublês; revise diff/segredos. Atualize continuidade quando o estado relevante mudar. Nunca afirme que um serviço real foi validado com base apenas em teste local.

## Acesso rápido

- Visão por tarefa, fluxos e comandos: [docs/GUIA-PARA-IA.md](docs/GUIA-PARA-IA.md).
- Última passagem registrada, riscos e pendências: [docs/CONTINUIDADE.md](docs/CONTINUIDADE.md).
- Índice de testes: [tests/README.md](tests/README.md). Regras de engenharia: [docs/ENGENHARIA.md](docs/ENGENHARIA.md).
- Mapa detalhado histórico: [docs/MAPA-DO-CODIGO.md](docs/MAPA-DO-CODIGO.md). Confirme nomes/contagens no código; o mapa pode envelhecer.
- Banco e migrações: [docs/BANCO-DE-DADOS.md](docs/BANCO-DE-DADOS.md), com cautela sobre instruções históricas de produção.
- Motor experimental: [laboratorios/motor-novo/README.md](laboratorios/motor-novo/README.md).
