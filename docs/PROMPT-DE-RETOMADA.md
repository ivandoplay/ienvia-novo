# Prompt para entregar à próxima IA

Copie o texto abaixo para iniciar outra sessão. Não inclua `.env`, tokens ou recibos no prompt.

---

Você vai continuar o desenvolvimento do Ienvia. Não presuma que o histórico do chat esteja disponível.

Primeiro leia `AGENTS.md`, `docs/PASSAGEM-PARA-OUTRA-IA.md`, `docs/CONTINUIDADE.md`, `docs/ORGANIZACAO.md`, `tests/README.md` e `laboratorios/motor-novo/README.md`. Se o workspace privado estiver disponível, leia também `/home/user/operacao/ESTADO-PRIVADO.md`, sem publicar seu conteúdo.

O produto existente está em `web/`, `shared/`, `supabase/` e `motor/`. O motor NOVO foi solicitado do zero e está em `laboratorios/motor-novo/`. Ele contém apenas regras puras e testes; não tem conexão, journal ou APIs implementados. Não confunda esse protótipo com o motor antigo ou os diagnósticos privados. Não copie o port anterior do Zap Studio para o novo motor.

O próximo passo recomendado é implementar o journal durável com testes sintéticos de reabertura, falhas, escopo, deduplicação e confirmação persistente, antes de qualquer conexão real. Confirme primeiro se o proprietário tem outro pedido vigente.

Há operações reais antigas interrompidas: não retome envios, não execute senders históricos e não repita áudio sem reconciliar o banco e os recibos. Sucesso HTTP não comprovou arquivamento no aparelho. Recebimento/histórico ainda têm pendências; não declare resolvido por aparecer conectado.

Preserve sessões, credenciais, dados, vínculos e pausas. Não reconecte, revogue, migre banco ou publique produção apenas para testar. Use dados sintéticos nos testes. Segredos ficam fora do Git e nunca devem ser impressos.

Comece conferindo `git status`, branch e últimos commits. A organização está na branch `chore/organizacao-workspace-e-motor-novo`; não confunda com merge em `main`. Execute `npm run test:motor-novo`, `npm run test:tooling`, `npm run repo:check` e confira orçamento do workspace. Outras áreas requerem suas próprias validações.

Antes de alterar algo, apresente um resumo breve do estado que encontrou e da próxima tarefa. Ao terminar, atualize a documentação com fatos, testes, limites e próximo passo. Não diga “tudo funcionando” sem evidência específica.

---
