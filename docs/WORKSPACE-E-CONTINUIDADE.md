# Organização e continuidade entre agentes

## Fonte de código
Este repositório é a árvore canônica do produto. Contas/clientes são registros de dados, não diretórios onde se mantém código compartilhado.

- `web/`: aplicação e integrações do painel.
- `shared/`: regras compartilhadas.
- `motor/`: runtime existente.
- `laboratorios/motor-novo/`: laboratório e journal; verificar README e testes atuais.
- `src/lib/motor/`: implementação e adaptador de journal adicionados na branch; não confundir automaticamente com o runtime `motor/`.
- `supabase/`: migrações e funções; não reaplicar migrações históricas manualmente.
- `docs/`, `tests/`: documentação e verificações.

## Workspace privado do operador
Quando existir o workspace `/home/user`, iniciar por seu COMECE-AQUI.md, AGENTS.md e gestao/ESTADO-ATUAL.md. São documentos privados, não distribuídos neste repositório.

Estrutura recomendada:
- `ferramentas/manutencao/`: utilitários genéricos com parâmetros explícitos e simulação por padrão.
- `operacao/registros/<workspace-id>/`: snapshots e recibos por conta.
- `downloads/`: entregáveis.
- `arquivo/`: histórico que não deve ser executado automaticamente.
- `seguranca/`: política; nunca publicar os segredos.

Não versionar `.env`, sessões, chaves, listas de clientes, exportações de treinamento comercial privado ou backups de credenciais. Um alias com nome antigo não cria outra fonte canônica. Não mover laboratórios com autenticação apenas por estética.

## Fluxo para outra IA
1. Consultar estado do Git e documentação atual, não assumir que um snapshot está atualizado.
2. Preservar alterações locais e buscar a branch remota antes de desenvolver.
3. Ler AGENTS.md aplicável ao diretório e as passagens técnicas.
4. Confirmar objetivo, escopo e ambiente antes de qualquer operação real.
5. Ler scripts históricos sem executá-los. Podem escrever em produção ou enviar mensagens.
6. Registrar testes executados e limitações. Configuração salva não comprova integração funcionando.
7. Atualizar documentação e publicar somente arquivos revisados, nunca `git add .` no workspace inteiro.

A reorganização do workspace não altera automaticamente o deploy nem as configurações comerciais no banco. Essas mudanças precisam de evidências e autorizações próprias.
