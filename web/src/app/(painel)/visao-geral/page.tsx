import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icone, type NomeIcone } from '@/components/ui/icone';
import { situacaoDaIa } from '@/lib/atendente/painel';
import { carregarResumoDaIa } from '@/lib/dados/atendente';
import { carregarVisaoGeral, ETAPAS_DO_FUNIL } from '@/lib/dados/visao-geral';
import { plural } from '@/lib/formato';
import { obterSessao } from '@/lib/sessao';
import { Saudacao } from './saudacao';
import { AtualizarVisao } from './atualizar';

export const metadata: Metadata = {
  title: 'Visão geral',
};

interface Indicador {
  rota: string;
  dica: string;
  icone: NomeIcone;
  cor: 'atencao' | 'ia' | 'campanha' | 'conexao' | 'mensagem' | 'contato';
  valor: string;
  /** Texto (em vez de número) usa uma letra menor. */
  valorEhTexto?: boolean;
  rotulo: string;
  rodape: string;
}

/** Número para a tela; `null` (consulta falhou) vira um traço em vez de um valor inventado. */
function numero(valor: number | null): string {
  return valor === null ? '—' : valor.toLocaleString('pt-BR');
}

export default async function PaginaVisaoGeral() {
  const sessao = await obterSessao();
  // O layout do painel já garante sessão e workspace; isto é só para o TypeScript.
  if (!sessao?.workspaceAtivo) return null;

  const [dados, resumoDaIa] = await Promise.all([carregarVisaoGeral(sessao.workspaceAtivo.id), carregarResumoDaIa(sessao.workspaceAtivo.id)]);
  const instancias = dados.instancias;
  const ia = resumoDaIa ? situacaoDaIa(resumoDaIa) : null;

  const indicadores: Indicador[] = [
    {
      rota: '/inbox?ver=esperando',
      dica: 'Conversas em que a próxima resposta é sua',
      icone: 'kpiAtencao',
      cor: 'atencao',
      valor: numero(dados.esperandoVoce),
      rotulo: 'Esperando você',
      rodape: 'conversas para responder · abrir',
    },
    {
      rota: '/instancias',
      dica: 'Se a IA está respondendo sozinha, e em quantos chips',
      icone: 'kpiIa',
      cor: 'ia',
      valor: ia === null ? '—' : ia.rotulo,
      valorEhTexto: true,
      rotulo: 'IA respondendo',
      rodape: ia === null ? 'sem informação' : ia.detalhe,
    },
    {
      rota: '/campanhas',
      dica: 'Campanhas disparando agora',
      icone: 'kpiCampanha',
      cor: 'campanha',
      valor: numero(dados.campanhasAtivas),
      rotulo: 'Campanhas ativas',
      rodape: dados.campanhasAtivas === null ? 'sem informação' : dados.campanhasAtivas ? 'em andamento' : 'nenhuma rodando',
    },
    {
      rota: '/instancias',
      dica: 'Chips conectados — abrir o gerenciamento de instâncias',
      icone: 'instancias',
      cor: 'conexao',
      valor: numero(instancias?.conectadas ?? null),
      rotulo: 'Chips online',
      rodape: instancias === null ? 'sem informação' : `de ${plural(instancias.total, 'cadastrado', 'cadastrados')}`,
    },
    {
      rota: '/inbox',
      dica: 'Mensagens recebidas hoje',
      icone: 'kpiMensagem',
      cor: 'mensagem',
      valor: numero(dados.mensagensRecebidasHoje),
      rotulo: 'Mensagens recebidas',
      rodape:
        dados.respostasDaIaHoje === null
          ? 'hoje'
          : `hoje · ${plural(dados.respostasDaIaHoje, 'resposta da IA', 'respostas da IA')}`,
    },
    {
      rota: '/inbox',
      dica: 'Contatos guardados neste workspace',
      icone: 'contatos',
      cor: 'contato',
      valor: numero(dados.contatos),
      rotulo: 'Contatos',
      rodape: 'no seu CRM',
    },
    {
      rota: '/seguranca?secao=fila',
      dica: 'Abordagem ativa anti-bloqueio em andamento',
      icone: 'seguranca',
      cor: 'campanha',
      valor: numero(dados.naFilaSegura),
      rotulo: 'Na fila segura',
      rodape: dados.naFilaSegura === null ? 'sem informação' : dados.naFilaSegura === 0 ? 'fila vazia' : dados.filaSeguraEmAndamento === null ? 'estado indisponível' : dados.filaSeguraEmAndamento ? 'enviando em ritmo seguro' : 'aguardando retomada',
    },
  ];

  const funil = ETAPAS_DO_FUNIL.map((etapa, indice) => ({ ...etapa, quantidade: dados.funil[indice] ?? null }));
  const maiorEtapa = Math.max(1, ...funil.map((etapa) => etapa.quantidade ?? 0));
  const funilTemDados = funil.some((etapa) => (etapa.quantidade ?? 0) > 0);
  const funilFalhou = funil.every((etapa) => etapa.quantidade === null);
  const funilIncompleto = funil.some((etapa) => etapa.quantidade === null);
  const passos = [instancias === null ? null : instancias.conectadas > 0, resumoDaIa === null ? null : resumoDaIa.falta === null, resumoDaIa === null ? null : resumoDaIa.chipsComIa > 0] as const;
  const concluidos = passos.filter((feito) => feito === true).length;
  const todosConcluidos = passos.every((feito) => feito === true);
  const mensagemDeDestaque = dados.esperandoVoce !== null && dados.esperandoVoce > 0
    ? `${plural(dados.esperandoVoce, 'conversa', 'conversas')} esperando você.`
    : resumoDaIa?.pausada
      ? 'A IA está pausada em todos os chips.'
      : instancias !== null && instancias.total > instancias.conectadas
        ? `${plural(instancias.total - instancias.conectadas, 'chip desconectado', 'chips desconectados')}.`
        : 'Acompanhe sua operação em um só lugar.';
  const listaDePassos = (
    <ol className="lista-passos">
      <Passo numero={1} feito={passos[0]} rota="/instancias">
        <strong>Conecte um chip</strong><span>Use o QR Code ou código de conexão.</span>
      </Passo>
      <Passo numero={2} feito={passos[1]} rota={resumoDaIa?.falta === 'chave' ? '/inteligencia-artificial' : '/treinamento'}>
        <strong>Prepare o atendente</strong><span>Configure o treinamento e a chave de IA.</span>
      </Passo>
      <Passo numero={3} feito={passos[2]} rota="/instancias">
        <strong>Ligue a IA no chip</strong><span>Ative quando o treinamento estiver pronto.</span>
      </Passo>
    </ol>
  );

  return (
    <>
      <div className="visao-topo">
        <div className="visao-ola">
          <Saudacao />
          <p className="visao-ola-sub">{mensagemDeDestaque}</p>
        </div>
        <div className="visao-acoes">
          <Link href="/inbox?ver=esperando" className="btn btn-primary">Abrir atendimentos <span aria-hidden="true">↗</span></Link>
        </div>
      </div>

      <div className="visao-secao-topo">
        <div><h2>Resumo da operação</h2><p>Indicadores do seu workspace</p></div>
        <div className="visao-secao-meta"><span>Mensagens de hoje · Fortaleza</span><AtualizarVisao /></div>
      </div>
      <div className="visao-kpis">
        {indicadores.map((indicador) => (
          <Link
            key={indicador.rotulo}
            href={indicador.rota}
            className="visao-kpi"
            title={indicador.dica}
          >
            <span className="visao-kpi-topo">
              <span className={`visao-kpi-icone ${indicador.cor}`}>
                <Icone nome={indicador.icone} className="icon-15" />
              </span>
            </span>
            <span className={indicador.valorEhTexto ? 'visao-kpi-num visao-kpi-num--texto' : 'visao-kpi-num'}>
              {indicador.valor}
            </span>
            <span className="visao-kpi-rotulo">{indicador.rotulo}</span>
            <span className="visao-kpi-pe">{indicador.rodape}</span>
          </Link>
        ))}
      </div>

      <div className="visao-grade">
        <section className="panel" aria-labelledby="titulo-funil">
          <div className="panel-header">
            <div>
              <h2 id="titulo-funil" className="panel-title">
                Conversas por etapa
              </h2>
              <p className="panel-desc">Distribuição atual por etapa, incluindo resolvidas.</p>
            </div>
            <Link href="/inbox" className="btn btn-secondary btn-sm">
              Ver conversas
            </Link>
          </div>

          {funilFalhou ? (
            <p className="visao-vazio">Não foi possível carregar o funil agora. Atualize a página em instantes.</p>
          ) : funilTemDados || funilIncompleto ? (
            <>
            {funilIncompleto ? <p className="visao-aviso">Algumas etapas não puderam ser carregadas. Tente atualizar a página.</p> : null}
            <ul className="funil">
              {funil.map((etapa) => (
                <li key={etapa.etapa} className="funil-linha">
                  <span className="funil-rotulo">{etapa.rotulo}</span>
                  <span className="funil-trilho" aria-hidden="true">
                    {etapa.quantidade ? (
                      <span className="funil-barra" style={{ width: `${(etapa.quantidade / maiorEtapa) * 100}%` }} />
                    ) : null}
                  </span>
                  <span className="funil-numero">{numero(etapa.quantidade)}</span>
                </li>
              ))}
            </ul>
            </>
          ) : (
            <p className="visao-vazio">
              Sem conversas no funil ainda — o gráfico aparece assim que a primeira conversa entrar.
            </p>
          )}
        </section>

        <section className="panel" aria-labelledby="titulo-passos">
          <div className="panel-header">
            <div>
              <h2 id="titulo-passos" className="panel-title">
                Para começar a atender
              </h2>
              <p className="panel-desc">Os três passos até a primeira resposta automática.</p>
            </div>
          </div>
          {todosConcluidos ? (
            <details className="visao-passos-concluidos">
              <summary>✓ Configuração concluída <span>Ver etapas</span></summary>
              {listaDePassos}
            </details>
          ) : (
            <>
              <div className="visao-progresso">
                {passos.some((feito) => feito === null) ? 'Progresso indisponível no momento' : `${concluidos} de 3 etapas concluídas`}
              </div>
              {listaDePassos}
            </>
          )}
        </section>
      </div>
      <section className="visao-atalhos" aria-labelledby="titulo-atalhos">
        <div className="visao-atalhos-cabecalho"><h2 id="titulo-atalhos">Acessos rápidos</h2><p>Configure e teste seu atendimento.</p></div>
        <div className="visao-atalhos-lista">
          <Link href="/instancias"><Icone nome="instancias" /><span>Gerenciar chips</span><span aria-hidden="true">↗</span></Link>
          <Link href="/treinamento"><Icone nome="treinamento" /><span>Editar treinamento</span><span aria-hidden="true">↗</span></Link>
          <Link href="/simulador"><Icone nome="simulador" /><span>Testar no simulador</span><span aria-hidden="true">↗</span></Link>
        </div>
      </section>
    </>
  );
}

function Passo({ numero: ordem, feito, rota, children }: { numero: number; feito: boolean | null; rota: string; children: ReactNode }) {
  return (
    <li>
      <Link href={rota} className="passo-link">
        <span className={feito ? 'passo-marca feito' : 'passo-marca'} aria-hidden="true">
          {feito ? '✓' : feito === null ? '–' : ordem}
        </span>
        <span className="passo-conteudo">{children}<span className="so-leitor-de-tela"> {feito === null ? '(estado indisponível)' : feito ? '(concluído)' : '(pendente)'}</span></span>
        <span className="passo-seta" aria-hidden="true">↗</span>
      </Link>
    </li>
  );
}
