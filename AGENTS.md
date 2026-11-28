# Entrada para manutenção do Ienvia

1. Leia `docs/PASSAGEM-PARA-OUTRA-IA.md`, `docs/CONTINUIDADE.md`, `docs/ORGANIZACAO.md` e `tests/README.md` antes de alterar o código.
2. Código canônico neste workspace: `/home/user/ienvia`; GitHub `ivandoplay/ienvia-novo`, `main`.
3. Segredos, contatos, sessões e recibos ficam fora do repositório. Nunca imprimir nem commitar o `.env`.
4. Há operação real em execução. Não usar campanhas/clientes como fixture, nem reenviar testes históricos.
5. Preservar sessões, vínculos de chips, dados do laboratório ativo e pausas manuais. Nada de limpeza de autenticação como atalho.
6. Testes por pacote estão indexados em `tests/README.md`; artefatos gerados vão para `.cache`, não para código.
7. Checar tipos, testes pertinentes, build e segredos; conferir orçamento do workspace antes de encerrar.
8. Atualizar o estado e as pendências documentadas; não declarar entrada de WhatsApp resolvida só porque há conexão/saída.

9. O protótipo novo está em `laboratorios/motor-novo/`; ler seu README. Não confundir protótipo, motor existente e diagnósticos privados.
10. O estado privado contém o ponto de parada dos envios; jamais retomar um sender só porque ele existe. Reconciliar idempotências e confirmar autorização vigente.
