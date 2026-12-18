'use client';
import { FaixaDaIaNaConversa } from './faixa-da-ia';
import { ViewportDaConversa } from './viewport-da-conversa';
import { TranscricaoDoAudio } from './transcricao-do-audio';

import { createClient } from '@supabase/supabase-js';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { formatarDuracaoAudio } from '@ienvia/shared/recursos';
import { Dialogo } from '@/components/ui/dialogo';
import { Icone } from '@/components/ui/icone';
import type { RecursosParaInbox } from '@/lib/dados/recursos';
import { formatarDataHoraCurta, resumoDaCitacao, trechoEmLinha } from '@/lib/inbox/regras';
import type {
  ArquivoDaMensagem,
  CartaoDoKanban,
  CatalogosDoCrm,
  ChipDaInbox,
  ContatoDoDiretorio,
  ConversaAberta,
  EtiquetaDoCrm,
  FiltrosDaInbox,
  AchadoNasConversas,
  ListaDaInbox,
  MensagemDaConversa,
  PessoaDoWorkspace,
  RespostaRapida,
} from '@/lib/dados/inbox';
import { plural } from '@/lib/formato';
import { mensagensQueEnsinam, sugerirEnsino, type SugestaoDeEnsino } from '@/lib/ia/ensino';
import {
  LEGENDA_MAXIMA,
  LIMITE_DE_DOCUMENTO,
  avaliarArquivo,
  depositoDizQueEhGrandeDemais,
  depositoDizQueJaExiste,
  tamanhoLegivel,
  tamanhoNoBalao,
  type TipoDeEnvio,
} from '@/lib/inbox/arquivos';
import {
  ABAS_DO_CRM,
  BUSCA_MAXIMA,
  ETAPAS_DO_KANBAN,
  TEXTO_MAXIMO,
  VISOES,
  descreverEtapa,
  enderecoDaInbox,
  formatarReais,
  deInputDateTimeLocal,
  NOVIDADES_EM_RITMO_LENTO_APOS,
  horaDaMensagem,
  intervaloDeNovidades,
  lerBusca,
  proximoLimite,
  proximoLimiteDeMensagens,
  type AbaDoCrm,
  type FiltroDeNegocio,
  type SituacaoDoEnvio,
} from '@/lib/inbox/regras';
import { descreverEstado } from '@/lib/instancias/regras';
import {
  aplicarAcaoEmLote,
  apagarConversasSelecionadas,
  atualizarNegocioConversa,
  buscarArquivo,
  cancelarMensagemAgendada,
  decidirEnvio,
  enviarArquivo,
  enviarAudioEstrategicoNaConversa,
  enviarItemCatalogoNaConversa,
  enviarMensagem,
  enviarPixNaConversa,
  lembrarEmLote,
  lerEquipe,
  editarMensagemAgendada,
  mudarConversa,
  pedirRascunhoDaIA,
  prepararEnvioDeArquivo,
  procurarNaConversa,
  procurarNasMensagens,
  silenciarConversa,
  transferirConversa,
  type AutomacaoDaEtapa,
  type ResultadoDoEnvio,
} from './acoes';
import { DialogoDeTransferencia, DialogoLembrete, MenuMais } from './conversa-topo';
import { ModalAgendarMensagem, ModalCatalogosCrm, ModalNovaConversa } from './crm-modais';
import { AgendaDeContatos, CartaoCrmDoContato, QuadroKanban } from './crm-visoes';
import { JanelaDeEnsino } from './janela-de-ensino';

interface Props {
  workspaceId: string;
  /** Muda quando qualquer conversa ou chip da empresa muda. `null` quando não deu para ler. */
  versao: string | null;
  /** Canal privado de Broadcast no Supabase Realtime (opaco, sem o ID da empresa). `null` ativa o modo reserva por consulta. */
  canalRealtime?: string | null;
  /** Chave pública do Supabase para assinar o Realtime sem ler nenhum cookie de sessão. */
  supabasePublico?: { url: string; chavePublica: string } | null;
  /** Access token JWT da sessão, para autenticar o WebSocket do Realtime em canal privado. */
  accessTokenSupabase?: string | null;
  aba?: AbaDoCrm;
  filtros: FiltrosDaInbox;
  lista: ListaDaInbox;
  chips: ChipDaInbox[];
  catalogos?: CatalogosDoCrm;
  recursos?: RecursosParaInbox;
  contatosDir?: { contatos: ContatoDoDiretorio[]; total: number; falhou: boolean };
  kanban?: { cartoes: CartaoDoKanban[]; falhou: boolean };
  /** O que acontece sozinho ao entrar em cada etapa do funil (aba Kanban). */
  automacoes?: AutomacaoDaEtapa[];
  /** Conversa pedida no endereço (?c=...). */
  conversaId: string | null;
  aberta: { conversa: ConversaAberta | null; falhou: boolean } | null;
  limiteDeMensagens: number;
  ehDono: boolean;
  evolutionConfigurada: boolean;
}

/**
 * Mensagem que a pessoa acabou de mandar e que o servidor ainda não devolveu.
 *   enviando     — esperando a resposta do painel;
 *   recusada     — o painel não aceitou (nada foi criado nem enviado);
 *   sem_resposta — a conexão caiu antes de a resposta chegar.
 */
interface Pendente {
  chave: string;
  conversaId: string;
  /** O texto; com arquivo, é a legenda. */
  texto: string;
  hora: string;
  criadaEm: number;
  fase: 'enviando' | 'recusada' | 'sem_resposta';
  erro?: string;
  /** O arquivo que vai junto, quando há. */
  anexo?: Anexo;
  /** Enquanto o arquivo sobe para o painel: quanto já subiu, de 0 a 100. Fora disso, `null`. */
  progresso?: number | null;
  /** Preenchido quando o painel respondeu; a partir daí a mensagem que vem do banco assume o lugar. */
  mensagemId?: string;
  situacao?: SituacaoDoEnvio;
}

interface Aviso {
  tipo: 'erro' | 'atencao' | 'ok';
  texto: string;
}

/** Um arquivo que a pessoa escolheu para enviar (foto, vídeo, áudio ou documento). */
interface Anexo {
  arquivo: File;
  tipo: TipoDeEnvio;
  /** Tipo de conteúdo com que o arquivo sobe ("image/jpeg"). */
  conteudo: string;
  nomeNoDeposito: string;
  /** "Vai como foto", "Vai como documento"... */
  comoVai: string;
  tamanho: string;
  /** Endereço local para mostrar a foto antes de ela subir. */
  previa: string | null;
  largura: number | null;
  altura: number | null;
  duracao: number | null;
}

/** Uma foto aberta em tamanho maior. */
interface FotoAberta {
  endereco: string;
  enderecoParaBaixar: string | null;
  legenda: string;
}

const soltarPrevia = (anexo: Anexo | null | undefined): void => {
  if (anexo?.previa) URL.revokeObjectURL(anexo.previa);
};

/** Tamanho da foto, ou duração do áudio e do vídeo, lidos no próprio navegador antes de enviar. Sem pressa: se não der, vai sem. */
async function medirArquivo(arquivo: File, tipo: TipoDeEnvio): Promise<Pick<Anexo, 'largura' | 'altura' | 'duracao'>> {
  const nada = { largura: null, altura: null, duracao: null };
  try {
    if (tipo === 'image') {
      const imagem = await createImageBitmap(arquivo);
      const medidas = { largura: imagem.width || null, altura: imagem.height || null, duracao: null };
      imagem.close();
      return medidas;
    }
    if (tipo === 'audio' || tipo === 'video') {
      return await new Promise((resolver) => {
        const endereco = URL.createObjectURL(arquivo);
        const elemento = document.createElement(tipo);
        const terminar = (medidas: Pick<Anexo, 'largura' | 'altura' | 'duracao'>) => {
          clearTimeout(relogio);
          URL.revokeObjectURL(endereco);
          resolver(medidas);
        };
        const relogio = setTimeout(() => terminar(nada), 4_000);
        elemento.preload = 'metadata';
        elemento.onloadedmetadata = () => {
          const video = elemento instanceof HTMLVideoElement ? elemento : null;
          terminar({
            largura: video?.videoWidth || null,
            altura: video?.videoHeight || null,
            duracao: Number.isFinite(elemento.duration) && elemento.duration >= 0 ? Math.round(elemento.duration) : null,
          });
        };
        elemento.onerror = () => terminar(nada);
        elemento.src = endereco;
      });
    }
  } catch {
    // Formato que o navegador não abre: o arquivo vai do mesmo jeito, só sem as medidas.
  }
  return nada;
}

/**
 * Sobe o arquivo do navegador direto para o depósito, no endereço de uso único que o painel assinou.
 * O arquivo não passa pelo servidor do painel.
 */
function subirArquivo(
  endereco: string,
  anexo: Anexo,
  aoProgredir: (porcento: number) => void,
): Promise<'ok' | 'grande_demais' | 'falhou'> {
  return new Promise((resolver) => {
    const pedido = new XMLHttpRequest();
    pedido.open('PUT', endereco);
    pedido.setRequestHeader('content-type', anexo.conteudo);
    pedido.setRequestHeader('cache-control', 'max-age=3600');
    pedido.setRequestHeader('x-upsert', 'false');
    pedido.upload.onprogress = (evento) => {
      if (evento.lengthComputable && evento.total > 0) aoProgredir(Math.min(99, Math.round((evento.loaded / evento.total) * 100)));
    };
    pedido.onload = () => {
      if (pedido.status >= 200 && pedido.status < 300) return resolver('ok');
      let corpo: Record<string, unknown> | null = null;
      try {
        corpo = JSON.parse(pedido.responseText) as Record<string, unknown>;
      } catch {
        corpo = null;
      }
      // "Já existe": o mesmo envio subiu este arquivo antes (a pessoa tentou de novo). Está tudo certo.
      if (depositoDizQueJaExiste(corpo)) return resolver('ok');
      resolver(depositoDizQueEhGrandeDemais(corpo) || pedido.status === 413 ? 'grande_demais' : 'falhou');
    };
    pedido.onerror = () => resolver('falhou');
    pedido.onabort = () => resolver('falhou');
    pedido.ontimeout = () => resolver('falhou');
    pedido.send(anexo.arquivo);
  });
}

/** O que a pessoa estava escrevendo em cada conversa, para não perder ao trocar de conversa. */
const rascunhos = new Map<string, string>();

/**
 * Quantos pedidos ao servidor (enviar, resolver, marcar como lida...) estão no meio do caminho.
 * Enquanto houver algum, a tela não pede recarga por conta própria: a resposta de cada pedido já traz
 * os dados novos, e as recargas pedidas no meio ficariam na fila para rodar todas de uma vez no final.
 */
let pedidosEmAndamento = 0;

async function pedir<T>(pedido: () => Promise<T>): Promise<T> {
  pedidosEmAndamento += 1;
  try {
    return await pedido();
  } finally {
    pedidosEmAndamento -= 1;
  }
}

/** Chave única de um envio. Repetir o pedido com a mesma chave nunca manda a mensagem duas vezes. */
function novaChave(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Mantém a Inbox atualizada em tempo real via Supabase Realtime Broadcast (sem gastar chamadas HTTP
 * periódicas no servidor do painel). Se o Realtime estiver indisponível ou cair, volta sozinho
 * para a conferência periódica em `/api/inbox/versao` enquanto a aba estiver visível.
 */
function useNovidades(
  workspaceId: string,
  versao: string | null,
  canalRealtime: string | null = null,
  supabasePublico: { url: string; chavePublica: string } | null = null,
  accessTokenSupabase: string | null = null,
): void {
  const router = useRouter();
  const versaoNaTela = useRef(versao);
  /** Hora em que a tela pediu uma recarga que ainda não chegou (0 = nenhuma pendente). */
  const recargaPedidaEm = useRef(0);
  const supabaseUrl = supabasePublico?.url ?? null;
  const supabaseChave = supabasePublico?.chavePublica ?? null;
  const accessToken = accessTokenSupabase ?? null;

  useEffect(() => {
    // Chegaram dados novos: a recarga pedida (se havia) foi atendida.
    versaoNaTela.current = versao;
    recargaPedidaEm.current = 0;
  }, [versao]);

  useEffect(() => {
    let desmontado = false;
    let perguntando = false;
    let pausadoAte = 0;
    let ultimaAtividade = Date.now();
    let relogio: ReturnType<typeof setTimeout> | undefined;
    let atrasoRealtime: ReturnType<typeof setTimeout> | undefined;
    let realtimeAtivo = false;
    let mudouNoSilencio = false;

    function pedirRecargaAgora() {
      if (desmontado || document.visibilityState !== 'visible') return;
      if (pedidosEmAndamento > 0) {
        mudouNoSilencio = true;
        clearTimeout(atrasoRealtime);
        atrasoRealtime = setTimeout(() => {
          if (!desmontado && mudouNoSilencio && pedidosEmAndamento === 0) {
            mudouNoSilencio = false;
            pedirRecargaAgora();
          }
        }, 600);
        return;
      }
      const desdeOPedido = Date.now() - recargaPedidaEm.current;
      if (recargaPedidaEm.current !== 0 && desdeOPedido < 15_000) return;
      recargaPedidaEm.current = Date.now();
      ultimaAtividade = Date.now();
      router.refresh();
    }

    async function conferir() {
      if (desmontado || perguntando || document.visibilityState !== 'visible' || Date.now() < pausadoAte) return;
      // Com um pedido em andamento, quem traz os dados novos é a resposta dele.
      if (pedidosEmAndamento > 0) return;
      perguntando = true;
      try {
        const resposta = await fetch(`/api/inbox/versao?w=${encodeURIComponent(workspaceId)}`, { cache: 'no-store' });
        if (desmontado) return;
        if (resposta.status === 401) {
          // A sessão acabou: recarregar leva para a tela de login.
          pausadoAte = Date.now() + 30_000;
          router.refresh();
          return;
        }
        if (!resposta.ok) return;
        const corpo = (await resposta.json()) as { versao?: unknown };
        if (desmontado || typeof corpo.versao !== 'string') return;

        if (pedidosEmAndamento > 0) return;
        const conhecida = versaoNaTela.current;
        // Uma recarga por vez: só pede outra se a anterior não chegou em 15 segundos.
        const desdeOPedido = Date.now() - recargaPedidaEm.current;
        if (recargaPedidaEm.current !== 0 && desdeOPedido < 15_000) return;
        // Sem versão na tela (a leitura falhou ao abrir), tenta de novo de vez em quando.
        const mudou = conhecida === null ? desdeOPedido > 30_000 : corpo.versao !== conhecida;
        if (mudou) {
          recargaPedidaEm.current = Date.now();
          // Chegou coisa nova: a conversa está viva, o ritmo volta a ser o rápido.
          ultimaAtividade = Date.now();
          router.refresh();
        }
      } catch {
        // Sem internet por um instante: a próxima pergunta resolve.
      } finally {
        perguntando = false;
      }
    }

    function agendar() {
      clearTimeout(relogio);
      if (desmontado || realtimeAtivo) return;
      relogio = setTimeout(() => {
        if (realtimeAtivo) return;
        void conferir().finally(agendar);
      }, intervaloDeNovidades(Date.now() - ultimaAtividade));
    }

    /** A pessoa mexeu na tela (ou voltou para a aba): no modo reserva, confere se estava lento ou voltou à aba. */
    function acordar(conferirJa: boolean) {
      if (realtimeAtivo) {
        ultimaAtividade = Date.now();
        if (conferirJa && mudouNoSilencio) {
          mudouNoSilencio = false;
          pedirRecargaAgora();
        }
        return;
      }
      const estavaLento = Date.now() - ultimaAtividade >= NOVIDADES_EM_RITMO_LENTO_APOS;
      ultimaAtividade = Date.now();
      if (conferirJa || estavaLento) {
        void conferir();
        agendar();
      }
    }
    const aoMexer = () => acordar(false);
    const aoVoltar = () => {
      if (document.visibilityState === 'visible') acordar(true);
    };

    window.addEventListener('pointerdown', aoMexer, { passive: true });
    window.addEventListener('keydown', aoMexer);
    document.addEventListener('visibilitychange', aoVoltar);
    window.addEventListener('focus', aoVoltar);

    let clienteRealtime: ReturnType<typeof createClient> | null = null;
    if (canalRealtime && supabaseUrl && supabaseChave && accessToken) {
      clienteRealtime = createClient(supabaseUrl, supabaseChave, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
        realtime: {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      });
      // O JWT da sessão é enviado via header Authorization ao Realtime para autenticar
      // a inscrição no canal privado inbox:<secret>. Sem isso o Supabase fecha o canal
      // logo depois do SUBSCRIBED (tempo real travado em todas as telas).
      clienteRealtime
        .channel(canalRealtime)
        .on('broadcast', { event: 'changed' }, () => {
          if (desmontado) return;
          if (document.visibilityState !== 'visible') {
            mudouNoSilencio = true;
            return;
          }
          clearTimeout(atrasoRealtime);
          atrasoRealtime = setTimeout(pedirRecargaAgora, 150);
        })
        .subscribe((estado) => {
          if (desmontado) return;
          if (estado === 'SUBSCRIBED') {
            realtimeAtivo = true;
            clearTimeout(relogio);
            if (mudouNoSilencio && document.visibilityState === 'visible') {
              mudouNoSilencio = false;
              pedirRecargaAgora();
            }
          } else if (estado === 'CHANNEL_ERROR' || estado === 'TIMED_OUT' || estado === 'CLOSED') {
            if (realtimeAtivo) {
              realtimeAtivo = false;
              agendar();
            }
          }
        });
    }

    agendar();
    return () => {
      desmontado = true;
      clearTimeout(relogio);
      clearTimeout(atrasoRealtime);
      window.removeEventListener('pointerdown', aoMexer);
      window.removeEventListener('keydown', aoMexer);
      document.removeEventListener('visibilitychange', aoVoltar);
      window.removeEventListener('focus', aoVoltar);
      if (clienteRealtime) void clienteRealtime.removeAllChannels();
    };
  }, [workspaceId, canalRealtime, supabaseUrl, supabaseChave, accessToken, router]);
}

export function PainelDaInbox({
  workspaceId,
  versao,
  canalRealtime = null,
  supabasePublico = null,
  aba = 'conversas',
  filtros,
  lista,
  chips,
  catalogos = { etiquetas: [], respostasRapidas: [], falhou: false },
  recursos = {
    pix: { enabled: false, keyType: 'aleatoria', key: '', receiverName: '', bankName: '', city: 'BRASIL', sendQrImage: true, includeCopyPaste: true, instructions: '', updatedAt: null },
    catalogo: [],
    audios: [],
  },
  contatosDir = { contatos: [], total: 0, falhou: false },
  kanban = { cartoes: [], falhou: false },
  automacoes = [],
  conversaId,
  aberta,
  limiteDeMensagens,
  ehDono,
  evolutionConfigurada,
}: Props) {
  const router = useRouter();
  const [pendentes, setPendentes] = useState<Pendente[]>([]);
  const [avisos, setAvisos] = useState<Record<string, Aviso | undefined>>({});
  const [modalNovaConversa, setModalNovaConversa] = useState(false);
  const [modalCatalogos, setModalCatalogos] = useState(false);

  useNovidades(workspaceId, versao, canalRealtime, supabasePublico);

  const avisar = useCallback((conversa: string, aviso: Aviso | null) => {
    setAvisos((atuais) => ({ ...atuais, [conversa]: aviso ?? undefined }));
  }, []);

  const enviar = useCallback(
    async (conversa: string, texto: string, opcoes: { chave?: string; anexo?: Anexo; respondendoA?: string | null } = {}) => {
      const chave = opcoes.chave ?? novaChave();
      const anexo = opcoes.anexo;
      const agora = Date.now();
      setPendentes((atuais) => {
        // Faxina: o que o painel já respondeu há mais de dois minutos não precisa mais ficar guardado.
        const velhos = atuais.filter((item) => item.chave !== chave && item.mensagemId && agora - item.criadaEm > 120_000);
        for (const velho of velhos) soltarPrevia(velho.anexo);
        return [
          ...atuais.filter((item) => item.chave !== chave && !velhos.includes(item)),
          {
            chave,
            conversaId: conversa,
            texto,
            hora: horaDaMensagem(new Date(agora).toISOString()),
            criadaEm: agora,
            fase: 'enviando',
            anexo,
            progresso: anexo ? 0 : null,
          },
        ];
      });
      avisar(conversa, null);

      const mudar = (mudanca: Partial<Pendente>) =>
        setPendentes((atuais) => atuais.map((item) => (item.chave === chave ? { ...item, ...mudanca } : item)));

      let resultado: ResultadoDoEnvio;
      try {
        if (anexo) {
          // 1) O painel libera um endereço de uso único. 2) O navegador sobe o arquivo direto para o depósito.
          const preparo = await pedir(() => prepararEnvioDeArquivo({ conversaId: conversa, chave, nome: anexo.nomeNoDeposito }));
          if (!preparo.ok) {
            mudar({ fase: 'recusada', erro: preparo.erro, progresso: null });
            return;
          }
          // Sem endereço: o arquivo deste envio já subiu numa tentativa anterior.
          const subida = preparo.endereco ? await subirArquivo(preparo.endereco, anexo, (progresso) => mudar({ progresso })) : 'ok';
          if (subida !== 'ok') {
            mudar({
              fase: 'recusada',
              progresso: null,
              erro:
                subida === 'grande_demais'
                  ? `Este arquivo passa de ${tamanhoLegivel(LIMITE_DE_DOCUMENTO)}, o máximo que o painel envia.`
                  : 'O arquivo não subiu. Confira a internet e tente de novo.',
            });
            return;
          }
          mudar({ progresso: null });
          // 3) Com o arquivo guardado, o painel manda a mensagem.
          resultado = await pedir(() =>
            enviarArquivo({
              conversaId: conversa,
              chave,
              caminho: preparo.caminho,
              tipo: anexo.tipo,
              nome: anexo.arquivo.name,
              legenda: texto || null,
              duracao: anexo.duracao,
              largura: anexo.largura,
              altura: anexo.altura,
            }),
          );
        } else {
          resultado = await pedir(() =>
            enviarMensagem({ conversaId: conversa, texto, chave, respondendoA: opcoes.respondendoA ?? null }),
          );
        }
      } catch {
        // A resposta se perdeu: não dá para saber o que o servidor fez. Recarrega para ver o que está gravado.
        mudar({ fase: 'sem_resposta', progresso: null });
        router.refresh();
        return;
      }

      if (!resultado.ok) {
        mudar({ fase: 'recusada', erro: resultado.erro, progresso: null });
        return;
      }
      // A resposta do servidor já trouxe a conversa atualizada; aqui só se anota como o envio terminou.
      mudar({ fase: 'enviando', mensagemId: resultado.mensagemId, situacao: resultado.situacao, progresso: null });
      if (resultado.aviso) avisar(conversa, { tipo: 'erro', texto: resultado.aviso });
    },
    [avisar, router],
  );

  const descartar = useCallback((chave: string) => {
    setPendentes((atuais) => {
      soltarPrevia(atuais.find((item) => item.chave === chave)?.anexo);
      return atuais.filter((item) => item.chave !== chave);
    });
  }, []);

  // A cortina do CRM (o menu "CRM e ferramentas"): no celular ela nasce fechada.
  const cortinaDoCrm = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const caixa = cortinaDoCrm.current;
    if (!caixa) return;
    const tamanho = window.matchMedia('(max-width: 900px)');
    const ajustar = () => { caixa.open = !tamanho.matches; };
    ajustar();
    tamanho.addEventListener('change', ajustar);
    return () => tamanho.removeEventListener('change', ajustar);
  }, [aba, conversaId]);

  const conversa = aberta?.conversa ?? null;
  const enderecoDaLista = enderecoDaInbox({ ...filtros, conversaId: null });
  const atualizarTela = useCallback(() => router.refresh(), [router]);
  const temChipsAtivos = chips.some((c) => !c.removido);

  return (
    <div className="inbox" data-aberta={aba === 'conversas' && conversaId ? 'sim' : 'nao'}>
      <ViewportDaConversa ativa={aba === 'conversas' && Boolean(conversaId)}/>
      <div className="page-header inbox-titulo">
        <div>
          <h1>Inbox</h1>
          <p>As conversas do WhatsApp dos seus chips, num lugar só.</p>
        </div>

        {/*
          No celular a cortina nasce fechada: aberta, ela é uma camada por cima da lista e o primeiro toque
          cairia nela em vez de na conversa. No computador o CSS a deixa sempre aberta (`display: contents`),
          com o resumo fora da tela.
        */}
        <details className="inbox-crm-completo" open ref={cortinaDoCrm}>
          <summary aria-label={`CRM e ferramentas, aba ${ABAS_DO_CRM.find((item) => item.valor === aba)?.rotulo ?? 'Conversas'}`} title="Abrir abas e ferramentas da Inbox">
            <Icone nome={aba === 'contatos' ? 'contatos' : aba === 'kanban' ? 'kanban' : 'inbox'} className="icon-15 inbox-crm-resumo-icone" />
            <span className="inbox-crm-resumo-aba">{ABAS_DO_CRM.find((item) => item.valor === aba)?.rotulo ?? 'Conversas'}</span>
            <Icone nome="seta" className="icon-15 inbox-crm-resumo-seta" />
          </summary>
          <div className="inbox-crm-topo" onClick={evento=>{if(window.matchMedia('(max-width: 900px)').matches&&(evento.target as HTMLElement).closest('button,a'))evento.currentTarget.closest('details')?.removeAttribute('open');}}>

          <nav className="crm-abas" aria-label="Modos do CRM">
            {ABAS_DO_CRM.map((item) => {
              const ativo = aba === item.valor;
              return (
                <Link
                  key={item.valor}
                  href={enderecoDaInbox({
                    aba: item.valor,
                    chipId: filtros.chipId,
                    etiquetaId: filtros.etiquetaId,
                  })}
                  className={`crm-aba${ativo ? ' crm-aba--ativa' : ''}`}
                  aria-current={ativo ? 'page' : undefined}
                  prefetch={false}
                >
                  <Icone nome={item.valor === 'conversas' ? 'inbox' : item.valor === 'contatos' ? 'contatos' : 'kanban'} className="icon-15" />
                  <span>{item.rotulo}</span>
                </Link>
              );
            })}
          </nav>

          <div className="inbox-crm-acoes">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setModalCatalogos(true)}>
              <Icone nome="etiqueta" className="icon-15" />
              <span>Etiquetas &amp; respostas</span>
            </button>
            {temChipsAtivos ? (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setModalNovaConversa(true)}>
                <Icone nome="adicionar" className="icon-15" />
                <span>Nova conversa</span>
              </button>
            ) : null}
          </div>
        </div>
        </details>
      </div>

      {aba === 'contatos' ? (
        <AgendaDeContatos
          contatos={contatosDir.contatos}
          total={contatosDir.total}
          etiquetas={catalogos.etiquetas}
          chips={chips}
          buscaAtual={filtros.busca}
          etiquetaAtual={filtros.etiquetaId ?? null}
          aoAtualizar={atualizarTela}
        />
      ) : aba === 'kanban' ? (
        <QuadroKanban
          cartoes={kanban.cartoes}
          etiquetas={catalogos.etiquetas}
          chips={chips}
          chipAtual={filtros.chipId}
          etiquetaAtual={filtros.etiquetaId ?? null}
          aoAtualizar={atualizarTela}
          automacoes={automacoes}
        />
      ) : (
        <div className={`inbox-grade${conversa ? ' inbox-grade--com-contato' : ''}`}>
          <ListaDeConversas
            lista={lista}
            filtros={filtros}
            chips={chips}
            etiquetas={catalogos.etiquetas}
            conversaId={conversaId}
            ehDono={ehDono}
            aoAtualizar={atualizarTela}
          />

          {conversa ? (
            <Conversa
              key={conversa.id}
              conversa={conversa}
              filtros={filtros}
              limiteDeMensagens={limiteDeMensagens}
              enderecoDaLista={enderecoDaLista}
              pendentes={pendentes}
              aviso={avisos[conversa.id] ?? null}
              aoAvisar={avisar}
              aoEnviar={enviar}
              aoDescartar={descartar}
              ehDono={ehDono}
              evolutionConfigurada={evolutionConfigurada}
              etiquetasDoWorkspace={catalogos.etiquetas}
              respostasRapidas={catalogos.respostasRapidas}
              recursos={recursos}
              aoAbrirEtiquetas={() => setModalCatalogos(true)}
              aoAtualizar={atualizarTela}
            />
          ) : lista.conversas.length === 0 && !conversaId ? (
            <section className="inbox-conversa inbox-conversa--vazia" aria-label="Conversa">
              <ListaVazia filtros={filtros} temChip={temChipsAtivos} ehDono={ehDono} />
            </section>
          ) : (
            <section className="inbox-conversa inbox-conversa--vazia" aria-label="Conversa">
              {conversaId ? (
                <div className="inbox-vazio">
                  <strong>{aberta?.falhou ? 'Não foi possível abrir esta conversa agora' : 'Esta conversa não existe mais'}</strong>
                  <p>
                    {aberta?.falhou
                      ? 'Nada foi alterado. Espere um instante e tente de novo.'
                      : 'Ela pode ter sido apagada, ou o endereço está incompleto.'}
                  </p>
                  <Link href={enderecoDaLista} className="btn btn-secondary btn-sm" prefetch={false}>
                    Voltar para as conversas
                  </Link>
                </div>
              ) : (
                <div className="inbox-vazio">
                  <Icone nome="inbox" />
                  <strong>Selecione uma conversa</strong>
                  <p>Escolha uma conversa na lista ao lado para ler e responder.</p>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      <ModalNovaConversa
        aberto={modalNovaConversa}
        aoFechar={() => setModalNovaConversa(false)}
        chips={chips}
        aoAbrirConversa={(id) => router.push(`/inbox?c=${id}`)}
      />

      <ModalCatalogosCrm
        aberto={modalCatalogos}
        aoFechar={() => setModalCatalogos(false)}
        etiquetas={catalogos.etiquetas}
        respostasRapidas={catalogos.respostasRapidas}
        aoAtualizar={atualizarTela}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Coluna 1: lista de conversas                                               */
/* -------------------------------------------------------------------------- */

interface PropsDaLista {
  lista: ListaDaInbox;
  filtros: FiltrosDaInbox;
  chips: ChipDaInbox[];
  etiquetas: EtiquetaDoCrm[];
  conversaId: string | null;
  ehDono: boolean;
  aoAtualizar: () => void;
}

function ListaDeConversas({ lista, filtros, chips, etiquetas, conversaId, ehDono, aoAtualizar }: PropsDaLista) {
  const router = useRouter();
  const idBusca = useId();
  const idChip = useId();
  const idTitulo = useId();
  const idFiltrosCompactos = useId();
  const [exclusaoPendente, setExclusaoPendente] = useState<string[] | null>(null);
  const [confirmacaoExclusao, setConfirmacaoExclusao] = useState('');
  const [erroExclusao, setErroExclusao] = useState('');
  const [modoLote, setModoLote] = useState(false);
  const [filtrosCompactosAbertos, setFiltrosCompactosAbertos] = useState(false);
  useEffect(() => {
    const larguraMobile = window.matchMedia('(max-width: 900px)');
    const sincronizar = () => setFiltrosCompactosAbertos(larguraMobile.matches);
    sincronizar();
    larguraMobile.addEventListener('change', sincronizar);
    return () => larguraMobile.removeEventListener('change', sincronizar);
  }, []);
  const [selecionadas, setSelecionadas] = useState<string[]>([]);
  const [ocupadoLote, setOcupadoLote] = useState(false);
  /** Lembretes em lote: quando marcar (vazio = "tirar o lembrete", com o botão ao lado). */
  const [lembreteLote, setLembreteLote] = useState('');
  /** Busca nas mensagens de todas as conversas ("Procurar nas mensagens"). */
  const [achadosDasConversas, setAchadosDasConversas] = useState<AchadoNasConversas[] | null>(null);
  const [procurandoNasConversas, setProcurandoNasConversas] = useState(false);
  /** Mostra/oculta o campo de busca nas mensagens. */
  const [buscaNasMensagens, setBuscaNasMensagens] = useState(false);
  const idLembreteLote = useId();
  /**
   * Aviso da lista (lote, lembretes). Ele guarda a "chave" do momento em que foi criado (busca e visão):
   * mudou alguma coisa, o aviso antigo simplesmente deixa de aparecer — sem efeito.
   * O modo de seleção fica de fora: "Lembrete marcado em 2 conversas." é justamente o aviso de que o
   * lote acabou, e ele precisa continuar na tela depois que a barra de seleção sai.
   */
  const chaveDoAviso = `${filtros.busca ?? ''}|${filtros.visao}`;
  const [avisoDaLista, setAvisoDaLista] = useState<{ aviso: Aviso; chave: string } | null>(null);
  const avisoVisivel = avisoDaLista && avisoDaLista.chave === chaveDoAviso ? avisoDaLista.aviso : null;
  const avisarLista = (aviso: Aviso) => setAvisoDaLista({ aviso, chave: chaveDoAviso });
  /** Quantas mensagens não lidas a lista está mostrando (o número ao lado do título). */
  const naoLidasNaLista = lista.conversas.reduce((soma, item) => soma + item.naoLidas, 0);

  const ir = (mudancas: Partial<FiltrosDaInbox>) =>
    enderecoDaInbox({ ...filtros, limite: null, conversaId, ...mudancas });

  const fecharFiltrosSeDesktop = () => {
    if (window.matchMedia('(min-width: 901px)').matches) setFiltrosCompactosAbertos(false);
  };

  function buscar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const digitado = new FormData(evento.currentTarget).get('busca');
    router.push(ir({ busca: lerBusca(digitado) }));
  }

  function alternarSelecao(id: string) {
    setSelecionadas((atual) => (atual.includes(id) ? atual.filter((x) => x !== id) : [...atual, id]));
  }

  /** "Procurar nas mensagens": o mesmo termo da busca, dentro das mensagens de todas as conversas. */
  async function procurarNasMensagensDoWorkspace() {
    const termo = (filtros.busca ?? '').trim();
    if (termo.length < 2) {
      avisarLista({ tipo: 'erro', texto: 'Escreva pelo menos 2 letras na busca para procurar nas mensagens.' });
      return;
    }
    setProcurandoNasConversas(true);
    const resultado = await pedir(() => procurarNasMensagens({ termo }));
    setProcurandoNasConversas(false);
    if (!resultado.ok) {
      avisarLista({ tipo: 'erro', texto: resultado.erro });
      return;
    }
    setAchadosDasConversas(resultado.achados);
    setBuscaNasMensagens(true);
  }

  /** "Marcar lembrete" / "Tirar lembrete" em várias conversas de uma vez. */
  async function executarLembretesLote(tirar = false) {
    if (ocupadoLote || selecionadas.length === 0) return;
    const quando = tirar ? null : deInputDateTimeLocal(lembreteLote);
    if (!tirar && !quando) return;
    setOcupadoLote(true);
    const res = await pedir(() => lembrarEmLote({ conversaIds: selecionadas, quandoIso: quando }));
    setOcupadoLote(false);
    if (!res.ok) {
      avisarLista({ tipo: 'erro', texto: res.erro });
      return;
    }
    avisarLista({
      tipo: 'ok',
      texto: tirar
        ? `Lembrete tirado de ${plural(res.atualizadas, 'conversa', 'conversas')}.`
        : `Lembrete marcado em ${plural(res.atualizadas, 'conversa', 'conversas')}.`,
    });
    setLembreteLote('');
    setSelecionadas([]);
    setModoLote(false);
    aoAtualizar();
  }

  async function executarExclusao() {
    if (ocupadoLote || !exclusaoPendente?.length || confirmacaoExclusao !== 'APAGAR') return;
    const ids = [...exclusaoPendente];
    setOcupadoLote(true);
    setErroExclusao('');
    const res = await pedir(() => apagarConversasSelecionadas({ conversaIds: ids, confirmacao: confirmacaoExclusao }));
    setOcupadoLote(false);
    if (!res.ok) { setErroExclusao(res.erro); return; }
    setExclusaoPendente(null);
    setSelecionadas([]);
    setModoLote(false);
    avisarLista({ tipo: 'ok', texto: `${plural(res.apagadas, 'conversa apagada', 'conversas apagadas')} do Ienvia. Contatos e WhatsApp preservados.` });
    if (conversaId && ids.includes(conversaId)) router.replace(enderecoDaInbox({ ...filtros, conversaId: null }));
    aoAtualizar();
  }

  async function executarLote(
    /** Desarquivar, no banco, é o mesmo que "reopen": a conversa volta para a fila. */
    acao: 'mark_read' | 'mark_unread' | 'resolve' | 'archive' | 'mute' | 'unmute' | 'reopen',
    etapaCrm?: string,
  ) {
    if (ocupadoLote || selecionadas.length === 0) return;
    setOcupadoLote(true);
    const res = await aplicarAcaoEmLote({
      conversaIds: selecionadas,
      acao: etapaCrm ? 'set_crm_stage' : acao,
      ...(etapaCrm ? { etapaCrm } : {}),
    });
    setOcupadoLote(false);
    if (res.ok) {
      setSelecionadas([]);
      setModoLote(false);
      aoAtualizar();
    }
  }

  const chipsAtivos = chips.filter((chip) => !chip.removido);
  const chipsRemovidos = chips.filter((chip) => chip.removido);
  const chipDoFiltro = chips.find((chip) => chip.id === filtros.chipId);
  const mostrarChipNoItem = chips.length > 1 && !filtros.chipId;
  const contagem = (valor: string): number | null =>
    valor === 'nao-lidas'
      ? (lista.contagens?.naoLidas ?? null)
      : valor === 'esperando'
        ? (lista.contagens?.esperando ?? null)
        : valor === 'arquivadas'
          ? (lista.contagens?.arquivadas ?? null)
          : null;
  const proximo = lista.temMais ? proximoLimite(filtros.limite) : null;
  const rotuloVisaoAtual = VISOES.find((visao) => visao.valor === filtros.visao)?.rotulo ?? 'Ativas';
  const filtrosSecundariosAtivos = [filtros.chipId, filtros.etiquetaId, filtros.negocio].filter(Boolean).length;

  return (
    <section className="inbox-lista" aria-labelledby={idTitulo}>
      {exclusaoPendente ? (
        <Dialogo titulo={`Apagar ${plural(exclusaoPendente.length, 'conversa selecionada', 'conversas selecionadas')}?`} aoFechar={() => { if (!ocupadoLote) setExclusaoPendente(null); }}>
          <form className="inbox-confirmar-exclusao" onSubmit={(e) => { e.preventDefault(); void executarExclusao(); }}>
            <p>Esta ação é permanente no Ienvia. O histórico, as notas e os agendamentos dessas conversas serão apagados. Os anexos entrarão na fila de remoção.</p>
            <p><strong>Seus contatos, as conversas não selecionadas e as mensagens no WhatsApp serão preservados.</strong></p>
            <label>Digite <strong>APAGAR</strong> para confirmar
              <input className="campo" aria-label="Digite APAGAR para confirmar" autoComplete="off" autoFocus value={confirmacaoExclusao} disabled={ocupadoLote} onChange={(e) => setConfirmacaoExclusao(e.target.value)} />
            </label>
            {erroExclusao ? <p role="alert">{erroExclusao}</p> : null}
            <div className="inbox-exclusao-acoes">
              <button type="button" className="btn btn-secondary" disabled={ocupadoLote} onClick={() => setExclusaoPendente(null)}>Cancelar</button>
              <button type="submit" className="btn inbox-exclusao-confirmar" disabled={ocupadoLote || confirmacaoExclusao !== 'APAGAR'}>{ocupadoLote ? 'Apagando…' : `Apagar ${plural(exclusaoPendente.length, 'conversa', 'conversas')}`}</button>
            </div>
          </form>
        </Dialogo>
      ) : null}
      <div className="inbox-lista-topo">
        <div className="inbox-barra-filtros">
          <form className="inbox-busca" role="search" action="/inbox" method="get" onSubmit={buscar}>
            {filtros.visao !== 'ativas' ? <input type="hidden" name="ver" value={filtros.visao} /> : null}
            {filtros.chipId ? <input type="hidden" name="chip" value={filtros.chipId} /> : null}
            {filtros.etiquetaId ? <input type="hidden" name="etiqueta" value={filtros.etiquetaId} /> : null}
            {filtros.negocio ? <input type="hidden" name="negocio" value={filtros.negocio} /> : null}
            <label htmlFor={idBusca} className="so-leitor-de-tela">
              Buscar conversa
            </label>
            <input
              // Ao limpar a busca pelo endereço, o campo volta a ficar vazio.
              key={filtros.busca ?? ''}
              id={idBusca}
              className="campo"
              type="search"
              name="busca"
              defaultValue={filtros.busca ?? ''}
              maxLength={BUSCA_MAXIMA}
              placeholder="Buscar"
              autoComplete="off"
              enterKeyHint="search"
            />
            <button type="submit" className="btn btn-secondary btn-icon-only">
              <Icone nome="busca" className="icon-15" />
              <span className="so-leitor-de-tela">Buscar</span>
            </button>
          </form>

          <details className="inbox-filtros-compactos" open={filtrosCompactosAbertos}>
            <summary
              onClick={(evento) => {
                evento.preventDefault();
                setFiltrosCompactosAbertos((abertos) => !abertos);
              }}
              aria-controls={idFiltrosCompactos}
              aria-label={`Filtros da Inbox: ${filtros.busca ? 'Filtros' : rotuloVisaoAtual}${filtrosSecundariosAtivos ? `, ${filtrosSecundariosAtivos} filtros adicionais ativos` : ''}`}
            >
              <span className="inbox-filtros-resumo-texto">{filtros.busca ? 'Filtros' : rotuloVisaoAtual}</span>
              {filtrosSecundariosAtivos > 0 ? (
                <span className="inbox-filtros-resumo-contador" aria-hidden="true">
                  {filtrosSecundariosAtivos}
                </span>
              ) : null}
            </summary>
            <div className="inbox-filtros-compactos-conteudo" id={idFiltrosCompactos}>
              <nav className="inbox-filtros" aria-label="Filtros das conversas">
                {VISOES.map((visao) => {
                  const ativo = !filtros.busca && filtros.visao === visao.valor;
                  const quantidade = contagem(visao.valor);
                  return (
                    <Link
                      key={visao.valor}
                      href={ir({ visao: visao.valor, busca: null })}
                      className={`inbox-filtro${ativo ? ' inbox-filtro--ativo' : ''}`}
                      aria-current={ativo ? 'true' : undefined}
                      onClick={fecharFiltrosSeDesktop}
                      prefetch={false}
                      scroll={false}
                    >
                      {visao.valor === 'esperando' ? (
                        <>
                          Esperando<span className="inbox-filtro-voce"> você</span>
                        </>
                      ) : visao.rotulo}
                      {quantidade ? (
                        <span className="inbox-filtro-numero">{quantidade > 99 ? '99+' : quantidade}</span>
                      ) : null}
                    </Link>
                  );
                })}
              </nav>

              {etiquetas.length > 0 || filtros.etiquetaId || filtros.negocio ? (
                <div className="inbox-filtros-crm">
                  {etiquetas.length > 0 || filtros.etiquetaId ? (
                    <select
                      className="campo"
                      aria-label="Filtrar por etiqueta"
                      value={filtros.etiquetaId ?? ''}
                      onChange={(evento) => {
                        fecharFiltrosSeDesktop();
                        router.push(ir({ etiquetaId: evento.target.value || null }));
                      }}
                    >
                      <option value="">Todas etiquetas</option>
                      {etiquetas.map((etiqueta) => (
                        <option key={etiqueta.id} value={etiqueta.id}>
                          {etiqueta.nome}
                        </option>
                      ))}
                    </select>
                  ) : null}
                  <select
                    className="campo"
                    aria-label="Filtrar por negócio"
                    value={filtros.negocio ?? ''}
                    onChange={(evento) => {
                      fecharFiltrosSeDesktop();
                      router.push(ir({ negocio: (evento.target.value || null) as FiltroDeNegocio | null }));
                    }}
                  >
                    <option value="">Todos negócios</option>
                    <option value="open">Em negociação</option>
                    <option value="won">Ganhos</option>
                    <option value="lost">Perdidos</option>
                    <option value="with_value">Com valor R$</option>
                  </select>
                </div>
              ) : null}

              {chips.length > 1 || filtros.chipId ? (
                <div className="inbox-ver-por-chip">
                  <label htmlFor={idChip}>Ver por chip</label>
                  <select
                    id={idChip}
                    className="campo"
                    title={chipDoFiltro?.apelido ?? 'Todos os chips'}
                    value={filtros.chipId ?? ''}
                    onChange={(evento) => {
                      fecharFiltrosSeDesktop();
                      router.push(ir({ chipId: evento.target.value || null }));
                    }}
                  >
                    <option value="">Todos os chips</option>
                    {chipsAtivos.map((chip) => (
                      <option key={chip.id} value={chip.id}>
                        {chip.apelido}
                      </option>
                    ))}
                    {chipsRemovidos.length > 0 ? (
                      <optgroup label="Chips removidos (histórico)">
                        {chipsRemovidos.map((chip) => (
                          <option key={chip.id} value={chip.id}>
                            {chip.apelido}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    {filtros.chipId && !chipDoFiltro ? (
                      <option value={filtros.chipId}>Chip desconhecido</option>
                    ) : null}
                  </select>
                </div>
              ) : null}
            </div>
          </details>
        </div>
      </div>

      <div className="inbox-lista-cabecalho">
        <h2 id={idTitulo}>
          {filtros.busca ? 'Resultado da busca' : 'Fila de atendimento'}
          {naoLidasNaLista > 0 ? (
            <>
              {' '}
              {/* O número é visual: quem usa leitor de tela escuta a frase logo abaixo, e o nome da região continua só "Fila de atendimento". */}
              <span
                className="inbox-titulo-contador"
                aria-hidden="true"
                title={`${plural(naoLidasNaLista, 'mensagem não lida', 'mensagens não lidas')} na lista`}
              >
                {naoLidasNaLista > 99 ? '99+' : naoLidasNaLista}
              </span>
            </>
          ) : null}
        </h2>
        {naoLidasNaLista > 0 ? (
          <span className="so-leitor-de-tela">{plural(naoLidasNaLista, 'mensagem não lida', 'mensagens não lidas')} na lista</span>
        ) : null}
        <div className="inbox-lista-cabecalho-dir">
          {lista.falhou ? null : (
            <span className="inbox-total-conversas">
              {lista.temMais ? (
                <>
                  <span className="inbox-total-prefixo">mais de</span>
                  {' '}
                </>
              ) : null}
              <strong>{lista.conversas.length}</strong>
              {' '}
              <span>{lista.conversas.length === 1 ? 'conversa' : 'conversas'}</span>
            </span>
          )}
          {lista.conversas.length > 0 ? (
            <button
              type="button"
              className="contato-copiar"
              onClick={() => {
                setModoLote((v) => !v);
                setSelecionadas([]);
              }}
            >
              {modoLote ? 'Concluir' : 'Selecionar'}
            </button>
          ) : null}
        </div>
      </div>

      {modoLote ? (
        <div className="inbox-lote-barra" role="region" aria-label="Ações em lote">
          <div className="inbox-lote-topo">
            <span>{selecionadas.length} selecionada(s)</span>
            <button
              type="button"
              className="contato-copiar"
              onClick={() =>
                setSelecionadas(selecionadas.length === lista.conversas.length ? [] : lista.conversas.map((c) => c.id))
              }
            >
              {selecionadas.length === lista.conversas.length ? 'Desmarcar' : 'Todas'}
            </button>
          </div>
          {selecionadas.length > 0 ? (
            <div className="inbox-lote-botoes">
              <button type="button" className="btn btn-secondary btn-sm" disabled={ocupadoLote} onClick={() => void executarLote('mark_read')}>
                Lidas
              </button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={ocupadoLote} onClick={() => void executarLote('mark_unread')}>
                Não lidas
              </button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={ocupadoLote} onClick={() => void executarLote('resolve')}>
                Resolver
              </button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={ocupadoLote} onClick={() => void executarLote('archive')}>
                Arquivar
              </button>
              {ehDono ? (
                <button type="button" className="btn btn-secondary btn-sm inbox-apagar-selecionadas" disabled={ocupadoLote || selecionadas.length > 100} onClick={() => { setExclusaoPendente([...selecionadas]); setConfirmacaoExclusao(''); setErroExclusao(''); }}>
                  Apagar selecionadas
                </button>
              ) : null}
              <button type="button" className="btn btn-secondary btn-sm" disabled={ocupadoLote} onClick={() => void executarLote('mute')}>
                Silenciar
              </button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={ocupadoLote} onClick={() => void executarLote('unmute')}>
                Voltar a avisar
              </button>
              <select
                className="campo"
                aria-label="Mover selecionadas para etapa"
                value=""
                disabled={ocupadoLote}
                onChange={(e) => {
                  if (e.target.value) void executarLote('mark_read', e.target.value);
                }}
              >
                <option value="">Etapa…</option>
                {ETAPAS_DO_KANBAN.map((et) => (
                  <option key={et.valor} value={et.valor}>
                    {et.rotulo}
                  </option>
                ))}
              </select>
              <label className="inbox-lote-lembrete" htmlFor={idLembreteLote}>
                <span className="so-leitor-de-tela">Lembretes em lote: data e hora do retorno</span>
                <input
                  id={idLembreteLote}
                  className="campo"
                  type="datetime-local"
                  value={lembreteLote}
                  disabled={ocupadoLote}
                  onChange={(evento) => setLembreteLote(evento.target.value)}
                />
              </label>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={ocupadoLote || !lembreteLote}
                onClick={() => void executarLembretesLote()}
              >
                {ocupadoLote ? 'Marcando…' : 'Marcar lembrete'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={ocupadoLote}
                onClick={() => void executarLembretesLote(true)}
              >
                Tirar lembrete
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {filtros.busca ? (
        <div className="inbox-busca-ativa">
          <p>
            Procurando <strong>“{filtros.busca}”</strong> em todas as conversas.{' '}
            <Link href={ir({ busca: null })} prefetch={false} scroll={false}>
              Limpar busca
            </Link>
          </p>
          <button
            type="button"
            className="btn btn-secondary btn-sm inbox-busca-conteudo-botao"
            disabled={procurandoNasConversas}
            onClick={() => void procurarNasMensagensDoWorkspace()}
          >
            <Icone nome="busca" className="icon-15" />
            <span>{procurandoNasConversas ? 'Procurando…' : 'Procurar nas mensagens'}</span>
          </button>
        </div>
      ) : null}

      {buscaNasMensagens && achadosDasConversas ? (
        <div className="inbox-busca-conteudo" aria-label="Mensagens encontradas">
          <div className="inbox-busca-conteudo-topo">
            <strong>
              {achadosDasConversas.length === 1
                ? '1 mensagem encontrada'
                : `${achadosDasConversas.length} mensagens encontradas`}
            </strong>
            <button
              type="button"
              className="contato-copiar"
              onClick={() => {
                setBuscaNasMensagens(false);
                setAchadosDasConversas(null);
              }}
            >
              Fechar
            </button>
          </div>
          {achadosDasConversas.length === 0 ? (
            <p className="inbox-busca-vazia">Nenhuma mensagem com esse texto.</p>
          ) : (
            <ul>
              {achadosDasConversas.slice(0, 40).map((achado) => (
                <li key={achado.mensagemId}>
                  <Link
                    href={enderecoDaInbox({ ...filtros, conversaId: achado.conversaId })}
                    className="inbox-busca-achado"
                    prefetch={false}
                    scroll={false}
                  >
                    <span className="inbox-busca-achado-quem">
                      {achado.contatoNome}
                      {achado.recebida ? '' : ' (sua equipe)'}
                    </span>
                    <span className="inbox-busca-achado-texto">
                      {achado.trecho.antes}
                      <mark className="balao-destaque">{achado.trecho.destaque}</mark>
                      {achado.trecho.depois}
                    </span>
                    <span className="inbox-busca-achado-quando">{achado.quando}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {avisoVisivel ? (
        <p className={`aviso aviso--${avisoVisivel.tipo} inbox-aviso`} role={avisoVisivel.tipo === 'ok' ? 'status' : 'alert'}>
          <span>{avisoVisivel.texto}</span>
          <button type="button" className="inbox-aviso-fechar" onClick={() => setAvisoDaLista(null)}>
            <Icone nome="fechar" className="icon-15" />
            <span className="so-leitor-de-tela">Fechar aviso</span>
          </button>
        </p>
      ) : null}

      {lista.falhou ? (
        <div className="inbox-vazio" role="alert">
          <strong>Não foi possível carregar as conversas agora</strong>
          <p>Nada foi alterado. Espere um instante e tente de novo.</p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => router.refresh()}>
            Tentar de novo
          </button>
        </div>
      ) : lista.conversas.length === 0 ? (
        <ListaVazia filtros={filtros} temChip={chipsAtivos.length > 0} ehDono={ehDono} />
      ) : (
        <ul className="inbox-itens">
          {lista.conversas.map((item) => {
            const etapa = descreverEtapa(item.etapa);
            const marcada = selecionadas.includes(item.id);
            const conteudoItem = (
              <>
                <span className="inbox-avatar" aria-hidden="true">
                  {item.iniciais}
                </span>
                <span className="inbox-item-corpo">
                  <span className="inbox-item-linha">
                    <span className="inbox-item-nome">
                      {item.fixada ? <Icone nome="alfinete" className="icon-15 inbox-pin-icone" /> : null}
                      {item.nome}
                    </span>
                    <span className="inbox-item-quando">{item.quando}</span>
                  </span>
                  <span className="inbox-item-linha">
                    <span className="inbox-item-previa">{item.previa || 'Sem mensagens ainda'}</span>
                    {item.naoLidas > 0 ? (
                      <span className="inbox-nao-lidas">
                        <span aria-hidden="true">{item.naoLidas > 99 ? '99+' : item.naoLidas}</span>
                        <span className="so-leitor-de-tela">{plural(item.naoLidas, 'mensagem não lida', 'mensagens não lidas')}</span>
                      </span>
                    ) : null}
                  </span>
                  <span className="inbox-item-etiquetas">
                    <span className={`inbox-etiqueta inbox-etiqueta--${etapa.tom}`}>{etapa.texto}</span>
                    {item.valorNegocio > 0 ? (
                      <span className={`crm-valor-pill crm-valor-pill--${item.situacaoNegocio}`}>{formatarReais(item.valorNegocio)}</span>
                    ) : null}
                    {item.silenciada ? (
                      <span className="inbox-etiqueta inbox-etiqueta--calmo">
                        <Icone nome="bloqueado" className="icon-15" />
                        Silenciada
                      </span>
                    ) : null}
                    {item.espera && item.tomDaEspera ? (
                      <span className={`inbox-etiqueta inbox-espera inbox-espera--${item.tomDaEspera}`}>{item.espera}</span>
                    ) : null}
                    {item.atendente ? <span className="inbox-etiqueta inbox-etiqueta--atendente">{item.atendente}</span> : null}
                    {item.iaIgnorada ? <span className="inbox-etiqueta inbox-etiqueta--atencao">IA off</span> : null}
                    {item.agendadasPendentes > 0 ? (
                      <span className="inbox-etiqueta">{item.agendadasPendentes} agend.</span>
                    ) : null}
                    {item.etiquetas.slice(0, 2).map((t) => (
                      <span key={t.id} className="crm-tag-pill" style={{ borderColor: t.cor, color: t.cor }}>
                        <span className="crm-tag-dot" style={{ background: t.cor }} />
                        {t.nome}
                      </span>
                    ))}
                    {mostrarChipNoItem && item.chipNome ? <span className="inbox-etiqueta">{item.chipNome}</span> : null}
                  </span>
                </span>
              </>
            );

            return (
              <li key={item.id} className={modoLote ? 'inbox-item-lote-linha' : undefined}>
                {modoLote ? (
                  <label className="inbox-item inbox-item--selecionavel">
                    <input
                      type="checkbox"
                      checked={marcada}
                      onChange={() => alternarSelecao(item.id)}
                      aria-label={`Selecionar ${item.nome}`}
                    />
                    {conteudoItem}
                  </label>
                ) : (
                  <Link
                    href={enderecoDaInbox({ ...filtros, conversaId: item.id })}
                    className={`inbox-item${item.naoLidas > 0 ? ' inbox-item--nao-lida' : ''}${
                      item.silenciada ? ' inbox-silenciada' : ''
                    }`}
                    aria-current={item.id === conversaId ? 'true' : undefined}
                    prefetch={false}
                    scroll={false}
                  >
                    {conteudoItem}
                    {/* A conversa aberta ganha um traço na lateral: na lista longa dá para ver onde se está. */}
                    {item.id === conversaId ? <span className="linha-check" aria-hidden="true" /> : null}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {proximo ? (
        <div className="inbox-ver-mais">
          <Link
            href={enderecoDaInbox({ ...filtros, limite: proximo, conversaId })}
            className="btn btn-secondary btn-sm"
            prefetch={false}
            scroll={false}
          >
            Ver mais conversas
          </Link>
        </div>
      ) : null}
    </section>
  );
}

function ListaVazia({ filtros, temChip, ehDono }: { filtros: FiltrosDaInbox; temChip: boolean; ehDono: boolean }) {
  if (filtros.busca) {
    return (
      <div className="inbox-vazio">
        <strong>Nada encontrado</strong>
        <p>Nenhuma conversa tem “{filtros.busca}” no nome, no número ou na última mensagem.</p>
      </div>
    );
  }
  if (filtros.visao === 'nao-lidas') {
    return (
      <div className="inbox-vazio">
        <strong>Tudo lido</strong>
        <p>Não há mensagens esperando leitura{filtros.chipId ? ' neste chip' : ''}.</p>
      </div>
    );
  }
  if (filtros.visao === 'esperando') {
    return (
      <div className="inbox-vazio">
        <strong>Ninguém esperando você</strong>
        <p>Quando um cliente escrever e a resposta for sua, a conversa aparece aqui.</p>
      </div>
    );
  }
  if (filtros.visao === 'resolvidas') {
    return (
      <div className="inbox-vazio">
        <strong>Nenhuma conversa resolvida</strong>
        <p>As conversas que você marcar como resolvidas ficam guardadas aqui.</p>
      </div>
    );
  }
  if (filtros.visao === 'arquivadas') {
    return (
      <div className="inbox-vazio">
        <strong>Nenhuma conversa arquivada</strong>
        <p>Conversas arquivadas saem da fila principal e ficam guardadas aqui.</p>
      </div>
    );
  }
  if (filtros.etiquetaId || filtros.negocio) {
    return (
      <div className="inbox-vazio">
        <strong>Nenhuma conversa neste filtro</strong>
        <p>Limpe a etiqueta ou o filtro de negócio para ver todas as conversas.</p>
      </div>
    );
  }
  if (filtros.chipId) {
    return (
      <div className="inbox-vazio">
        <strong>Nenhuma conversa em aberto neste chip</strong>
        <p>Quando alguém escrever para este chip, a conversa aparece aqui.</p>
      </div>
    );
  }
  return (
    <div className="inbox-vazio">
      <strong>Nenhuma conversa em aberto</strong>
      {temChip ? (
        <p>Quando alguém escrever para um dos seus chips, a conversa aparece aqui.</p>
      ) : (
        <>
          <p>
            {ehDono
              ? 'Conecte um chip de WhatsApp para as conversas começarem a chegar.'
              : 'Esta conta ainda não tem um chip de WhatsApp conectado. Peça ao dono da conta para conectar.'}
          </p>
          {ehDono ? (
            <Link href="/instancias" className="btn btn-primary btn-sm">
              Conectar um chip
            </Link>
          ) : null}
        </>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Colunas 2 e 3: conversa aberta e dados do contato                          */
/* -------------------------------------------------------------------------- */

interface PropsDaConversa {
  conversa: ConversaAberta;
  filtros: FiltrosDaInbox;
  limiteDeMensagens: number;
  enderecoDaLista: string;
  pendentes: Pendente[];
  aviso: Aviso | null;
  aoAvisar: (conversaId: string, aviso: Aviso | null) => void;
  aoEnviar: (conversaId: string, texto: string, opcoes?: { chave?: string; anexo?: Anexo; respondendoA?: string | null }) => Promise<void>;
  aoDescartar: (chave: string) => void;
  ehDono: boolean;
  evolutionConfigurada: boolean;
  etiquetasDoWorkspace: EtiquetaDoCrm[];
  respostasRapidas: RespostaRapida[];
  recursos: RecursosParaInbox;
  aoAbrirEtiquetas: () => void;
  aoAtualizar: () => void;
}

/** O que dá para fazer com a conversa pelos botões do alto dela. */
type AcaoNaConversa = 'resolver' | 'reabrir' | 'assumir' | 'devolver' | 'fixar' | 'arquivar' | 'desarquivar';

/**
 * A faixa da IA no alto da conversa: diz se a IA está respondendo ali, por que parou, o recado que ela
 * deixou ao passar a conversa, e traz os botões "Assumir" e "Devolver para a IA".
 */

function Conversa({
  conversa,
  filtros,
  limiteDeMensagens,
  enderecoDaLista,
  pendentes,
  aviso,
  aoAvisar,
  aoEnviar,
  aoDescartar,
  ehDono,
  evolutionConfigurada,
  etiquetasDoWorkspace,
  respostasRapidas,
  recursos,
  aoAbrirEtiquetas,
  aoAtualizar,
}: PropsDaConversa) {
  const router = useRouter();
  const [ocupado, setOcupado] = useState<AcaoNaConversa | null>(null);
  const [decidindo, setDecidindo] = useState<string | null>(null);
  const [contatoAberto, setContatoAberto] = useState(false);
  const [fotoAberta, setFotoAberta] = useState<FotoAberta | null>(null);
  const [agendarTexto, setAgendarTexto] = useState<string | null>(null);
  const [cancelandoAgendaId, setCancelandoAgendaId] = useState<string | null>(null);
  /** "Editar" numa mensagem agendada: o texto e o id de quem está sendo editado. */
  const [editandoAgenda, setEditandoAgenda] = useState<{ id: string; texto: string } | null>(null);
  /** Mensagem cujo arquivo está sendo buscado de novo no WhatsApp. */
  const [buscando, setBuscando] = useState<string | null>(null);
  /** Texto colocado no campo por um "tentar de novo". Cada pedido tem um número, para o campo recomeçar. */
  const [preenchimento, setPreenchimento] = useState<{ texto: string; vez: number } | null>(null);
  /** A resposta que o dono está guardando no Treinamento ("corrigir resposta em 1 clique"). */
  const [ensinando, setEnsinando] = useState<{ mensagemId: string; sugestao: SugestaoDeEnsino } | null>(null);
  /** Janelas do topo: transferir e lembretes. */
  const [transferindo, setTransferindo] = useState(false);
  const [lembrando, setLembrando] = useState(false);
  const [pessoas, setPessoas] = useState<PessoaDoWorkspace[] | null>(null);
  /** A mensagem que está sendo respondida com citação (fica no alto do campo). */
  const [citando, setCitando] = useState<{ id: string; resumo: string } | null>(null);
  /** O termo procurado dentro desta conversa e o que a busca achou. */
  const [termoDaConversa, setTermoDaConversa] = useState('');
  const [buscaMobileAberta, setBuscaMobileAberta] = useState(false);
  const [achados, setAchados] = useState<Array<{ mensagemId: string; recebida: boolean; quando: string; trecho: string }> | null>(null);
  const [procurando, setProcurando] = useState(false);
  const [mensagemEmFoco, setMensagemEmFoco] = useState<string | null>(null);
  /** O rascunho que a IA escreveu (nada foi enviado ao cliente). */
  const [rascunho, setRascunho] = useState<{ texto: string; modelo: string } | null>(null);
  const [rascunhando, setRascunhando] = useState(false);


  const titulo = useRef<HTMLHeadingElement>(null);
  const rolagem = useRef<HTMLDivElement>(null);
  const pertoDoFim = useRef(true);

  const idsDoBanco = new Set(conversa.mensagens.map((mensagem) => mensagem.id));
  const meusPendentes = pendentes.filter(
    (item) => item.conversaId === conversa.id && !(item.mensagemId && idsDoBanco.has(item.mensagemId)),
  );
  const ultimaMensagem = conversa.mensagens.at(-1)?.id ?? '';
  const marcaDeRolagem = `${conversa.mensagens.length}:${ultimaMensagem}:${meusPendentes.length}`;

  // Ao abrir, e sempre que chega algo novo com a pessoa já no fim, a conversa rola até a última mensagem.
  useLayoutEffect(() => {
    const area = rolagem.current;
    if (area && pertoDoFim.current) area.scrollTop = area.scrollHeight;
  }, [marcaDeRolagem]);

  // A área das mensagens muda de altura (um arquivo foi anexado, o teclado do celular abriu...):
  // quem estava vendo o fim da conversa continua vendo o fim.
  useEffect(() => {
    const area = rolagem.current;
    if (!area || typeof ResizeObserver === 'undefined') return;
    const observador = new ResizeObserver(() => {
      if (pertoDoFim.current) area.scrollTop = area.scrollHeight;
    });
    observador.observe(area);
    return () => observador.disconnect();
  }, []);

  // No celular a lista some quando a conversa abre: o foco vai para o nome do contato.
  useEffect(() => {
    if (window.matchMedia('(max-width: 900px)').matches) titulo.current?.focus({ preventScroll: true });
  }, []);

  // Abrir a conversa (com a aba visível) marca as mensagens como lidas.
  useEffect(() => {
    if (conversa.naoLidas === 0) return;
    let feito = false;
    const marcar = () => {
      if (feito || document.visibilityState !== 'visible') return;
      feito = true;
      pedir(() => mudarConversa({ conversaId: conversa.id, acao: 'marcar_lida' })).catch(() => {
        // Se falhar, as mensagens só continuam marcadas como não lidas.
      });
    };
    marcar();
    document.addEventListener('visibilitychange', marcar);
    return () => {
      feito = true;
      document.removeEventListener('visibilitychange', marcar);
    };
  }, [conversa.id, conversa.naoLidas]);

  const etapa = descreverEtapa(conversa.etapa);
  const estadoDoChip = descreverEstado(conversa.chip.estado);
  const chipRemovido = conversa.chip.estado === 'revoked';

  const impedimento = motivoParaNaoResponder(conversa, ehDono, evolutionConfigurada);

  async function agir(acao: AcaoNaConversa) {
    if (ocupado) return;
    setOcupado(acao);
    aoAvisar(conversa.id, null);
    try {
      const resultado =
        acao === 'fixar'
          ? await pedir(() => atualizarNegocioConversa({ conversaId: conversa.id, fixada: !conversa.fixada }))
          : acao === 'arquivar'
            ? await pedir(() => atualizarNegocioConversa({ conversaId: conversa.id, etapa: 'archived' }))
            : acao === 'desarquivar'
              ? await pedir(() => atualizarNegocioConversa({ conversaId: conversa.id, etapa: 'human' }))
              : await pedir(() => mudarConversa({ conversaId: conversa.id, acao }));
      if (!resultado.ok) aoAvisar(conversa.id, { tipo: 'erro', texto: resultado.erro });
      else aoAtualizar();
    } catch {
      aoAvisar(conversa.id, { tipo: 'erro', texto: 'Não foi possível falar com o painel. Confira a internet e tente de novo.' });
      router.refresh();
    } finally {
      setOcupado(null);
    }
  }

  /** "Salvar" o texto novo de uma mensagem agendada (ela ainda não saiu). */
  async function salvarAgenda() {
    if (!editandoAgenda) return;
    const texto = editandoAgenda.texto.trim();
    if (!texto) {
      aoAvisar(conversa.id, { tipo: 'erro', texto: 'Escreva a mensagem (até 4.096 letras).' });
      return;
    }
    setOcupado('resolver');
    const resultado = await pedir(() => editarMensagemAgendada({ agendamentoId: editandoAgenda.id, texto }));
    setOcupado(null);
    if (!resultado.ok) aoAvisar(conversa.id, { tipo: 'erro', texto: resultado.erro });
    else {
      setEditandoAgenda(null);
      aoAvisar(conversa.id, { tipo: 'ok', texto: 'Mensagem agendada atualizada.' });
      aoAtualizar();
    }
  }

  async function cancelarAgenda(agendamentoId: string) {
    if (cancelandoAgendaId) return;
    setCancelandoAgendaId(agendamentoId);
    const res = await pedir(() => cancelarMensagemAgendada({ agendamentoId }));
    setCancelandoAgendaId(null);
    if (!res.ok) aoAvisar(conversa.id, { tipo: 'erro', texto: res.erro });
    else aoAtualizar();
  }

  const decidir = useCallback(
    async (mensagemId: string, foiEnviada: boolean) => {
      setDecidindo(mensagemId);
      aoAvisar(conversa.id, null);
      try {
        const resultado = await pedir(() => decidirEnvio({ mensagemId, foiEnviada }));
        if (!resultado.ok) aoAvisar(conversa.id, { tipo: 'erro', texto: resultado.erro });
      } catch {
        aoAvisar(conversa.id, { tipo: 'erro', texto: 'Não foi possível falar com o painel. Confira a internet e tente de novo.' });
        router.refresh();
      } finally {
        setDecidindo(null);
      }
    },
    [aoAvisar, conversa.id, router],
  );

  const escreverDeNovo = useCallback((texto: string) => {
    setPreenchimento((atual) => ({ texto, vez: (atual?.vez ?? 0) + 1 }));
  }, []);

  const tentarDeNovo = useCallback(
    (pendente: Pendente) => {
      pertoDoFim.current = true;
      void aoEnviar(pendente.conversaId, pendente.texto, { chave: pendente.chave, anexo: pendente.anexo });
    },
    [aoEnviar],
  );

  function enviarDoCampo(texto: string, anexo?: Anexo) {
    pertoDoFim.current = true;
    void aoEnviar(conversa.id, texto, { anexo, respondendoA: citando?.id ?? null });
    // Enviou: a citação cumpriu o papel e o rascunho não serve mais.
    setCitando(null);
    setRascunho(null);
  }

  /** "Responder citando": guarda a mensagem escolhida para o próximo envio. */
  function responderCitando(mensagemId: string, resumo: string | null, autor: string | null) {
    const citada = conversa.mensagens.find((mensagem) => mensagem.id === mensagemId);
    setCitando({
      id: mensagemId,
      resumo:
        resumo ??
        resumoDaCitacao({
          texto: citada?.texto ?? '',
          recebida: citada?.recebida ?? false,
          autor: autor ?? 'Você',
          arquivo: citada?.arquivo?.descricao ?? null,
        }),
    });
    // O foco vai para o campo de texto: quem clicou já pode escrever.
    document.getElementById('campo-de-mensagem')?.focus({ preventScroll: false });
  }

  /** "Silenciar conversa" / "Voltar a avisar". */
  async function alternarSilencio() {
    if (ocupado) return;
    setOcupado('resolver');
    aoAvisar(conversa.id, null);
    try {
      const resultado = await pedir(() => silenciarConversa({ conversaId: conversa.id, silenciar: !conversa.silenciada }));
      if (!resultado.ok) aoAvisar(conversa.id, { tipo: 'erro', texto: resultado.erro });
      else {
        aoAvisar(conversa.id, {
          tipo: 'ok',
          texto: conversa.silenciada ? 'A conversa voltou a avisar.' : 'Conversa silenciada: ela continua aqui, mas não avisa.',
        });
        aoAtualizar();
      }
    } catch {
      aoAvisar(conversa.id, { tipo: 'erro', texto: 'Não foi possível falar com o painel. Confira a internet e tente de novo.' });
      router.refresh();
    } finally {
      setOcupado(null);
    }
  }

  /** Abre a janela de "Transferir" (a equipe é lida na hora). */
  async function abrirTransferencia() {
    setTransferindo(true);
    if (pessoas) return;
    const resultado = await pedir(() => lerEquipe());
    if (resultado.ok) setPessoas(resultado.pessoas);
    else aoAvisar(conversa.id, { tipo: 'erro', texto: resultado.erro });
  }

  async function transferirPara(pessoaId: string | null) {
    const pessoa = pessoaId ? pessoas?.find((item) => item.id === pessoaId) : null;
    setOcupado('assumir');
    const resultado = await pedir(() => transferirConversa({ conversaId: conversa.id, pessoaId, rotulo: pessoa?.nome ?? null }));
    setOcupado(null);
    setTransferindo(false);
    if (!resultado.ok) aoAvisar(conversa.id, { tipo: 'erro', texto: resultado.erro });
    else {
      aoAvisar(conversa.id, {
        tipo: 'ok',
        texto: pessoa ? `Conversa transferida para ${pessoa.nome}.` : 'Conversa devolvida para a fila da equipe.',
      });
      aoAtualizar();
    }
  }

  /** "Lembretes": marca (ou tira) o combinado de retorno desta conversa. */
  async function salvarLembrete(quandoIso: string | null) {
    setOcupado('resolver');
    const resultado = await pedir(() => lembrarEmLote({ conversaIds: [conversa.id], quandoIso }));
    setOcupado(null);
    setLembrando(false);
    if (!resultado.ok) aoAvisar(conversa.id, { tipo: 'erro', texto: resultado.erro });
    else {
      aoAvisar(conversa.id, { tipo: 'ok', texto: quandoIso ? 'Lembrete salvo.' : 'Lembrete tirado.' });
      aoAtualizar();
    }
  }

  /** "Procurar nesta conversa": procura dentro das mensagens e leva à primeira ocorrência. */
  async function procurarNaConversaAberta(evento?: FormEvent<HTMLFormElement>) {
    evento?.preventDefault();
    const termo = termoDaConversa.trim();
    if (termo.length < 2) {
      setAchados(null);
      aoAvisar(conversa.id, { tipo: 'erro', texto: 'Escreva pelo menos 2 letras para procurar.' });
      return;
    }
    setProcurando(true);
    const resultado = await pedir(() => procurarNaConversa({ conversaId: conversa.id, termo }));
    setProcurando(false);
    if (!resultado.ok) {
      aoAvisar(conversa.id, { tipo: 'erro', texto: resultado.erro });
      return;
    }
    setAchados(
      resultado.achados.map((achado) => ({
        mensagemId: achado.mensagemId,
        recebida: achado.recebida,
        quando: achado.quando ? formatarDataHoraCurta(achado.quando) : '',
        trecho: trechoEmLinha(achado.texto, termo) ?? achado.texto.slice(0, 80),
      })),
    );
    if (resultado.achados.length > 0) irParaMensagem(resultado.achados[0]!.mensagemId);
  }

  /** Leva a conversa até uma mensagem e a destaca por alguns segundos. */
  function irParaMensagem(mensagemId: string) {
    setMensagemEmFoco(mensagemId);
    pertoDoFim.current = false;
    const alvo = document.getElementById(`mensagem-${mensagemId}`);
    const area = rolagem.current;
    if (alvo && area) {
      const destino = area.scrollTop + alvo.getBoundingClientRect().top - area.getBoundingClientRect().top - (area.clientHeight - alvo.clientHeight) / 2;
      area.scrollTo({ top: destino, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
    window.setTimeout(() => setMensagemEmFoco((atual) => (atual === mensagemId ? null : atual)), 4_000);
  }

  /** "Rascunho da IA": a IA escreve; nada é enviado ao cliente. */
  async function pedirRascunho() {
    setRascunhando(true);
    aoAvisar(conversa.id, null);
    const resultado = await pedir(() => pedirRascunhoDaIA({ conversaId: conversa.id }));
    setRascunhando(false);
    if (!resultado.ok) {
      aoAvisar(conversa.id, { tipo: 'erro', texto: resultado.erro });
      return;
    }
    setRascunho({ texto: resultado.texto, modelo: resultado.modelo });
  }

  /** "Tentar de novo" num arquivo recebido que o painel não conseguiu trazer do WhatsApp. */
  const buscarDeNovo = useCallback(
    async (mensagemId: string) => {
      setBuscando(mensagemId);
      aoAvisar(conversa.id, null);
      try {
        const resultado = await pedir(() => buscarArquivo({ mensagemId }));
        if (!resultado.ok) aoAvisar(conversa.id, { tipo: 'erro', texto: resultado.erro });
      } catch {
        aoAvisar(conversa.id, { tipo: 'erro', texto: 'Não foi possível falar com o painel. Confira a internet e tente de novo.' });
        router.refresh();
      } finally {
        setBuscando(null);
      }
    },
    [aoAvisar, conversa.id, router],
  );

  // Só o dono da conta altera o treinamento: para o resto da equipe o botão nem aparece.
  const ensinaveis = useMemo(() => (ehDono ? mensagensQueEnsinam(conversa.mensagens) : null), [ehDono, conversa.mensagens]);
  const abrirEnsino = useCallback(
    (mensagemId: string) => {
      const sugestao = sugerirEnsino(conversa.mensagens, mensagemId);
      if (sugestao) setEnsinando({ mensagemId, sugestao });
    },
    [conversa.mensagens],
  );

  const anteriores = conversa.temMensagensAnteriores ? proximoLimiteDeMensagens(limiteDeMensagens) : null;
  const podeResponder = impedimento === null;

  return (
    <>
      <section className="inbox-conversa" aria-label={`Conversa com ${conversa.contato.nome}`}>
        <header className="inbox-conversa-topo">
          <Link href={enderecoDaLista} className="btn btn-secondary btn-icon-only inbox-voltar" prefetch={false} scroll={false}>
            <Icone nome="seta" className="inbox-voltar-seta" />
            <span className="so-leitor-de-tela">Voltar para a lista de conversas</span>
          </Link>
          <span className="inbox-avatar" aria-hidden="true">
            {conversa.contato.iniciais}
          </span>
          <div className="inbox-conversa-quem">
            <h2 ref={titulo} tabIndex={-1} title={conversa.contato.nome}>
              {conversa.contato.nome}
            </h2>
            <p>
              {conversa.contato.temNome && conversa.contato.telefone ? <span>{conversa.contato.telefone}</span> : null}
              <span>
                Chip: {conversa.chip.apelido}
                {chipRemovido ? ' (removido)' : ''}
              </span>
            </p>
          </div>
          <span className="inbox-mobile-etapa">{etapa.texto}</span>
          <button type="button" className="btn btn-secondary btn-icon-only inbox-mobile-buscar" aria-label={buscaMobileAberta?'Fechar busca na conversa':'Buscar na conversa'} aria-expanded={buscaMobileAberta} aria-controls={`pesquisa-${conversa.id}`} onClick={()=>{setBuscaMobileAberta(v=>!v);if(!buscaMobileAberta)setTimeout(()=>document.getElementById(`busca-conversa-${conversa.id}`)?.focus(),0);}}><Icone nome="busca"/></button>
          <div className="inbox-conversa-acoes">
            <span className={`estado${etapa.tom === 'ok' ? ' estado--ok' : etapa.tom === 'atencao' ? ' estado--atencao' : etapa.tom === 'ia' ? ' estado--ia' : ''}`}>
              {etapa.texto}
            </span>
            {conversa.tomDaEspera ? (
              <span className={`inbox-espera inbox-espera--${conversa.tomDaEspera}`} title="Tempo desde a última mensagem do cliente">
                {conversa.espera}
              </span>
            ) : null}
            {conversa.atendente ? (
              <span className="inbox-etiqueta inbox-etiqueta--atendente" title="Quem está atendendo esta conversa">
                {conversa.atendente}
              </span>
            ) : null}
            <button
              type="button"
              className={`btn btn-secondary btn-sm${conversa.fixada ? ' crm-btn-aviso' : ''}`}
              onClick={() => void agir('fixar')}
              disabled={ocupado !== null}
              title={conversa.fixada ? 'Desafixar do topo' : 'Fixar conversa no topo'}
            >
              <Icone nome="alfinete" className="icon-15" />
              <span className="so-leitor-de-tela">{conversa.fixada ? 'Desafixar' : 'Fixar'}</span>
            </button>
            <MenuMais>
              <>
                <div className="inbox-mobile-info"><strong>{conversa.contato.nome}</strong><span>{conversa.contato.telefone}</span><span>Chip: {conversa.chip.apelido}</span><span>{etapa.texto} · {conversa.espera}</span></div>
                <button type="button" className="btn btn-secondary btn-sm inbox-acao-extra inbox-so-mobile" onClick={()=>setContatoAberto(true)}>Dados do contato</button>
                <button type="button" className="btn btn-secondary btn-sm inbox-acao-extra inbox-so-mobile" disabled={ocupado!==null} onClick={()=>void agir('fixar')}>{conversa.fixada?'Desafixar conversa':'Fixar conversa'}</button>
                {conversa.etapa==='resolved'?<button type="button" className="btn btn-secondary btn-sm inbox-acao-extra inbox-so-mobile" disabled={ocupado!==null} onClick={()=>void agir('reabrir')}>Reabrir conversa</button>:conversa.etapa==='archived'?<button type="button" className="btn btn-secondary btn-sm inbox-acao-extra inbox-so-mobile" disabled={ocupado!==null} onClick={()=>void agir('desarquivar')}>Desarquivar conversa</button>:<><button type="button" className="btn btn-secondary btn-sm inbox-acao-extra inbox-so-mobile" disabled={ocupado!==null} onClick={()=>void agir('resolver')}>Resolver conversa</button><button type="button" className="btn btn-secondary btn-sm inbox-acao-extra inbox-so-mobile" disabled={ocupado!==null} onClick={()=>void agir('arquivar')}>Arquivar conversa</button></>}

                  <button
                    type="button"
                    className="btn btn-secondary btn-sm inbox-acao-extra"
                    disabled={ocupado !== null}
                    onClick={() => void alternarSilencio()}
                  >
                    <Icone nome={conversa.silenciada ? 'olho' : 'bloqueado'} className="icon-15" />
                    <span>{conversa.silenciada ? 'Voltar a avisar' : 'Silenciar conversa'}</span>
                  </button>
                  {/* Transferir é do dono da conta: é ele quem responde pela equipe (o banco confere de novo). */}
                  {ehDono ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm inbox-acao-extra"
                      disabled={ocupado !== null || conversa.etapa === 'archived'}
                      onClick={() => void abrirTransferencia()}
                    >
                      <Icone nome="pessoa" className="icon-15" />
                      <span>Transferir</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm inbox-acao-extra"
                    disabled={ocupado !== null}
                    onClick={() => setLembrando(true)}
                    title={conversa.retornoLabel ? `Lembretes — combinado para ${conversa.retornoLabel}` : 'Lembretes'}
                  >
                    <Icone nome="calendario" className="icon-15" />
                    <span>Lembretes</span>
                    {/* A data do combinado fica visível, mas fora do nome do botão (o leitor de tela lê pelo title). */}
                    {conversa.retornoLabel ? (
                      <span className="inbox-acao-extra-marca" aria-hidden="true">
                        {conversa.retornoLabel}
                      </span>
                    ) : null}
                  </button>
              </>
            </MenuMais>
            <button type="button" className="btn btn-secondary btn-sm inbox-abrir-contato" onClick={() => setContatoAberto(true)}>
              Contato
            </button>
            {conversa.etapa === 'resolved' ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void agir('reabrir')} disabled={ocupado !== null}>
                {ocupado === 'reabrir' ? 'Reabrindo…' : 'Reabrir'}
              </button>
            ) : conversa.etapa === 'archived' ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void agir('desarquivar')} disabled={ocupado !== null}>
                {ocupado === 'desarquivar' ? 'Desarquivando…' : 'Desarquivar'}
              </button>
            ) : (
              <>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void agir('resolver')} disabled={ocupado !== null}>
                  {ocupado === 'resolver' ? 'Resolvendo…' : 'Resolver'}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void agir('arquivar')} disabled={ocupado !== null}>
                  {ocupado === 'arquivar' ? 'Arquivando…' : 'Arquivar'}
                </button>
              </>
            )}
          </div>
        </header>

        {conversa.silenciada ? (
          <p className="inbox-aviso inbox-silenciada" role="status">
            <Icone nome="bloqueado" className="icon-15" />
            <span>Conversa silenciada: ela continua aqui, mas não avisa nem soma nas não lidas.</span>
          </p>
        ) : null}

        {conversa.janela === 'fechada' || conversa.janela === 'perto-de-fechar' ? (
          <p className={`inbox-aviso inbox-janela inbox-janela--${conversa.janela}`} role="status">
            <Icone nome="calendario" className="icon-15" />
            <span>
              {conversa.janela === 'fechada'
                ? 'A janela de 24 h do WhatsApp fechou: o cliente pode não receber a resposta.'
                : 'A janela de 24 h do WhatsApp está perto de fechar.'}
            </span>
          </p>
        ) : null}

        <div id={`pesquisa-${conversa.id}`} className={`inbox-busca-conversa${buscaMobileAberta?' inbox-busca-conversa--aberta':''}`}>
          <form onSubmit={(evento) => void procurarNaConversaAberta(evento)} role="search">
            <label htmlFor={`busca-conversa-${conversa.id}`} className="so-leitor-de-tela">
              Procurar nesta conversa
            </label>
            <input
              id={`busca-conversa-${conversa.id}`}
              className="campo inbox-busca-conversa-campo"
              type="search"
              value={termoDaConversa}
              maxLength={80}
              placeholder="Procurar nesta conversa"
              onChange={(evento) => {
                setTermoDaConversa(evento.target.value);
                if (!evento.target.value.trim()) setAchados(null);
              }}
            />
            <button type="submit" className="btn btn-secondary btn-sm" disabled={procurando}>
              <Icone nome="busca" className="icon-15" />
              <span>{procurando ? 'Procurando…' : 'Procurar nesta conversa'}</span>
            </button>
            {achados ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAchados(null)}>
                Limpar
              </button>
            ) : null}
          </form>
          {achados ? (
            <div className="inbox-busca-resultados" aria-label="Resultados da busca na conversa">
              {achados.length === 0 ? (
                <p>Nada encontrado nesta conversa.</p>
              ) : (
                <>
                  <p className="inbox-busca-contagem">
                    {achados.length === 1 ? '1 mensagem encontrada' : `${achados.length} mensagens encontradas`}
                  </p>
                  <ul className="inbox-busca-conteudo">
                    {achados.map((achado) => (
                      <li key={achado.mensagemId}>
                        <button type="button" className="inbox-busca-achado" onClick={() => irParaMensagem(achado.mensagemId)}>
                          <span className="inbox-busca-achado-quem">{achado.recebida ? conversa.contato.nome : 'Você'}</span>
                          <span className="inbox-busca-achado-texto">{achado.trecho}</span>
                          <span className="inbox-busca-achado-quando">{achado.quando}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          ) : null}
        </div>

        {conversa.ia ? <FaixaDaIaNaConversa mostrarControle={true} faixa={conversa.ia} ocupado={ocupado} aoAgir={(acao) => void agir(acao)} /> : <div className="inbox-ia inbox-ia--humano" role="group" aria-label="Quem responde nesta conversa"><Icone nome="pessoa" className="inbox-ia-icone"/><div className="inbox-ia-texto"><p className="inbox-ia-titulo">{conversa.etapa==='resolved'||conversa.etapa==='archived'?'Conversa encerrada':'Atendimento humano'}</p><p className="inbox-ia-detalhe">{conversa.etapa==='resolved'||conversa.etapa==='archived'?'Reabra para retomar o atendimento.':conversa.iaNoChip===false?'A IA está desligada neste chip. Somente a equipe responde.':'Não há controle de IA disponível nesta conversa.'}</p></div><Link href="/instancias" className="btn btn-secondary btn-sm">Ver IA do chip</Link></div>}

        <div
          ref={rolagem}
          className="inbox-mensagens"
          role="log"
          aria-label="Mensagens da conversa"
          tabIndex={0}
          onScroll={(evento) => {
            const area = evento.currentTarget;
            pertoDoFim.current = area.scrollHeight - area.scrollTop - area.clientHeight < 120;
          }}
          // Uma foto que termina de carregar pode mudar a altura da conversa: quem estava no fim continua no fim.
          onLoadCapture={() => {
            const area = rolagem.current;
            if (area && pertoDoFim.current) area.scrollTop = area.scrollHeight;
          }}
        >
          {anteriores ? (
            <p className="inbox-anteriores">
              <Link
                href={enderecoDaInbox({ ...filtros, conversaId: conversa.id, mensagens: anteriores })}
                className="btn btn-secondary btn-sm"
                prefetch={false}
                scroll={false}
              >
                Ver mensagens anteriores
              </Link>
            </p>
          ) : conversa.temMensagensAnteriores ? (
            <p className="inbox-anteriores">Mostrando as {conversa.mensagens.length} mensagens mais recentes.</p>
          ) : null}

          <Mensagens
            mensagens={conversa.mensagens}
            nomeDoContato={conversa.contato.nome}
            podeResponder={podeResponder}
            decidindo={decidindo}
            buscando={buscando}
            aoDecidir={decidir}
            aoEscreverDeNovo={escreverDeNovo}
            aoAbrirFoto={setFotoAberta}
            aoBuscarArquivo={buscarDeNovo}
            ensinaveis={ensinaveis}
            aoEnsinar={abrirEnsino}
            termoProcurado={achados ? termoDaConversa.trim() : null}
            mensagemEmFoco={mensagemEmFoco}
            aoResponderCitando={responderCitando}
          />

          {meusPendentes.length > 0 ? (
            <ol className="inbox-baloes" aria-label="Mensagens que você acabou de escrever">
              {meusPendentes.map((pendente) => (
                <BalaoPendente key={pendente.chave} pendente={pendente} aoTentarDeNovo={tentarDeNovo} aoDescartar={aoDescartar} />
              ))}
            </ol>
          ) : null}

          {conversa.mensagens.length === 0 && meusPendentes.length === 0 ? (
            <p className="inbox-sem-mensagens">Esta conversa ainda não tem mensagens.</p>
          ) : null}
        </div>

        {aviso ? (
          <p className={`aviso aviso--${aviso.tipo} inbox-aviso`} role={aviso.tipo === 'ok' ? 'status' : 'alert'}>
            <span>{aviso.texto}</span>
            <button type="button" className="inbox-aviso-fechar" onClick={() => aoAvisar(conversa.id, null)}>
              <Icone nome="fechar" className="icon-15" />
              <span className="so-leitor-de-tela">Fechar aviso</span>
            </button>
          </p>
        ) : null}

        {conversa.agendadas.filter((a) => a.situacao !== 'cancelled').length > 0 ? (
          <div className="inbox-agendadas" aria-label="Mensagens agendadas">
            <div className="inbox-agendadas-titulo">
              <Icone nome="calendario" className="icon-15" />
              <span>Mensagens agendadas</span>
            </div>
            <ul className="inbox-agendadas-lista">
              {conversa.agendadas
                .filter((a) => a.situacao !== 'cancelled')
                .map((ag) => (
                  <li key={ag.id} className={`inbox-agendada-item${editandoAgenda?.id === ag.id ? ' inbox-agendada-edicao' : ''}`}>
                    <div>
                      <strong>{ag.paraQuandoLabel}</strong>
                      <span>
                        {ag.situacao === 'sent'
                          ? ' · Enviada'
                          : ag.situacao === 'failed'
                            ? ` · Falhou (${ag.erro || 'erro'})`
                            : ag.situacao === 'processing'
                              ? ' · Enviando…'
                              : ' · Pendente'}
                      </span>
                      {editandoAgenda?.id === ag.id ? (
                        <div className="inbox-agendada-editor">
                          <label htmlFor={`agendada-${ag.id}`} className="so-leitor-de-tela">
                            Texto da mensagem agendada
                          </label>
                          <textarea
                            id={`agendada-${ag.id}`}
                            className="campo"
                            rows={3}
                            maxLength={TEXTO_MAXIMO}
                            value={editandoAgenda.texto}
                            onChange={(evento) => setEditandoAgenda({ id: ag.id, texto: evento.target.value })}
                          />
                          <div className="inbox-agendada-editor-acoes">
                            <button type="button" className="btn btn-primary btn-sm" disabled={ocupado !== null} onClick={() => void salvarAgenda()}>
                              Salvar
                            </button>
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditandoAgenda(null)}>
                              Cancelar
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p>{ag.texto}</p>
                      )}
                    </div>
                    {ag.situacao === 'pending' && editandoAgenda?.id !== ag.id ? (
                      <div className="inbox-agendada-acoes">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={ocupado !== null}
                          onClick={() => setEditandoAgenda({ id: ag.id, texto: ag.texto })}
                        >
                          Editar
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={cancelandoAgendaId === ag.id}
                          onClick={() => void cancelarAgenda(ag.id)}
                        >
                          {cancelandoAgendaId === ag.id ? 'Cancelando…' : 'Cancelar'}
                        </button>
                      </div>
                    ) : null}
                  </li>
                ))}
            </ul>
          </div>
        ) : null}

        {impedimento ? (
          <div className="inbox-impedimento">
            <p>{impedimento.texto}</p>
            {impedimento.acao === 'reabrir' ? (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void agir('reabrir')} disabled={ocupado !== null}>
                {ocupado === 'reabrir' ? 'Reabrindo…' : 'Reabrir conversa'}
              </button>
            ) : impedimento.acao === 'instancias' ? (
              <Link href="/instancias" className="btn btn-primary btn-sm">
                Abrir Instâncias
              </Link>
            ) : null}
          </div>
        ) : (
          <>
            {rascunho || rascunhando ? (
              <div className="inbox-rascunho" role="group" aria-label="Rascunho feito pela IA">
                <div className="inbox-rascunho-topo">
                  <Icone nome="kpiIa" className="icon-15" />
                  <span>Rascunho da IA</span>
                  <span className="inbox-rascunho-modelo">{rascunhando ? 'escrevendo…' : rascunho?.modelo}</span>
                  <button
                    type="button"
                    className="inbox-aviso-fechar"
                    onClick={() => {
                      setRascunho(null);
                      setRascunhando(false);
                    }}
                  >
                    <Icone nome="fechar" className="icon-15" />
                    <span className="so-leitor-de-tela">Fechar o rascunho</span>
                  </button>
                </div>
                {rascunho ? (
                  <>
                    <p className="inbox-rascunho-texto">{rascunho.texto}</p>
                    <div className="inbox-rascunho-acoes">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          // Mesmo caminho do "escrever de novo": o campo remonta já com o texto da IA.
                          escreverDeNovo(rascunho.texto);
                          setRascunho(null);
                        }}
                      >
                        Usar no campo
                      </button>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void pedirRascunho()}>
                        Pedir outro
                      </button>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRascunho(null)}>
                        Descartar
                      </button>
                    </div>
                    <p className="inbox-rascunho-aviso">Nada foi enviado ao cliente: revise antes de enviar.</p>
                  </>
                ) : null}
              </div>
            ) : null}

            {citando ? (
              <div className="inbox-respondendo" role="status">
                <div>
                  <span className="inbox-respondendo-rotulo">Responder citando</span>
                  <p className="inbox-respondendo-texto">{citando.resumo}</p>
                </div>
                <button type="button" className="inbox-aviso-fechar" onClick={() => setCitando(null)}>
                  <Icone nome="fechar" className="icon-15" />
                  <span className="so-leitor-de-tela">Cancelar a citação</span>
                </button>
              </div>
            ) : null}

          <CampoDeMensagem
            key={preenchimento?.vez ?? 0}
            conversaId={conversa.id}
            textoInicial={preenchimento?.texto ?? null}
            respostasRapidas={respostasRapidas}
            recursos={recursos}
            aoEnviar={enviarDoCampo}
            aoAvisar={(av) => aoAvisar(conversa.id, av)}
            aoAtualizar={aoAtualizar}
            aoAgendar={(textoAtual) => setAgendarTexto(textoAtual)}
            aoGerenciarRespostas={aoAbrirEtiquetas}
            aoPedirRascunho={ehDono ? () => void pedirRascunho() : null}
          />
          </>
        )}
      </section>

      <aside className="inbox-contato" id="ficha" aria-label="Dados do contato">
        <CartaoCrmDoContato
          idDaFicha="ficha-do-contato"
          key={`${conversa.id}:${conversa.valorNegocio}:${conversa.motivoPerda}:${conversa.retornoEm ?? ''}`}
          conversa={conversa}
          etapa={etapa.texto}
          estadoDoChip={chipRemovido ? 'Removido' : estadoDoChip.texto}
          etiquetasDoWorkspace={etiquetasDoWorkspace}
          aoAtualizar={aoAtualizar}
          aoAbrirEtiquetas={aoAbrirEtiquetas}
          aoApagarContato={() => router.push(enderecoDaLista)}
        />
      </aside>

      {contatoAberto ? (
        <Dialogo titulo="Dados do contato" aoFechar={() => setContatoAberto(false)}>
          <CartaoCrmDoContato
            key={`modal:${conversa.id}:${conversa.valorNegocio}:${conversa.motivoPerda}:${conversa.retornoEm ?? ''}`}
            conversa={conversa}
            etapa={etapa.texto}
            estadoDoChip={chipRemovido ? 'Removido' : estadoDoChip.texto}
            etiquetasDoWorkspace={etiquetasDoWorkspace}
            escopoDosCampos="janela-"
            aoAtualizar={aoAtualizar}
            aoAbrirEtiquetas={() => {
              setContatoAberto(false);
              aoAbrirEtiquetas();
            }}
            aoApagarContato={() => {
              setContatoAberto(false);
              router.push(enderecoDaLista);
            }}
          />
        </Dialogo>
      ) : null}

      {transferindo ? (
        <DialogoDeTransferencia
          pessoas={pessoas ?? []}
          atendenteAtual={conversa.atendente}
          ocupado={ocupado !== null}
          aoFechar={() => setTransferindo(false)}
          aoTransferir={(pessoaId) => void transferirPara(pessoaId)}
        />
      ) : null}

      {lembrando ? (
        <DialogoLembrete
          atual={conversa.retornoEm}
          ocupado={ocupado !== null}
          aoFechar={() => setLembrando(false)}
          aoSalvar={(quandoIso) => void salvarLembrete(quandoIso)}
        />
      ) : null}

      {agendarTexto !== null ? (
        <ModalAgendarMensagem
          aberto
          aoFechar={() => setAgendarTexto(null)}
          conversaId={conversa.id}
          textoInicial={agendarTexto}
          aoAgendar={aoAtualizar}
        />
      ) : null}

      {ensinando ? (
        <JanelaDeEnsino
          mensagemId={ensinando.mensagemId}
          sugestao={ensinando.sugestao}
          chip={conversa.chip.apelido}
          aoFechar={() => setEnsinando(null)}
          aoGuardar={(texto) => {
            setEnsinando(null);
            aoAvisar(conversa.id, { tipo: 'ok', texto });
          }}
        />
      ) : null}

      {fotoAberta ? (
        <Dialogo titulo="Foto" aoFechar={() => setFotoAberta(null)} largo>
          <div className="foto-aberta">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={fotoAberta.endereco} alt={fotoAberta.legenda ? `Foto: ${fotoAberta.legenda}` : 'Foto da conversa'} />
            {fotoAberta.legenda ? <p className="foto-aberta-legenda">{fotoAberta.legenda}</p> : null}
            {fotoAberta.enderecoParaBaixar ? (
              <div className="dialogo-acoes">
                <a href={fotoAberta.enderecoParaBaixar} className="btn btn-secondary btn-sm" target="_blank" rel="noopener noreferrer">
                  <Icone nome="baixar" className="icon-15" />
                  Baixar a foto
                </a>
              </div>
            ) : null}
          </div>
        </Dialogo>
      ) : null}
    </>
  );
}

interface Impedimento {
  texto: string;
  /** O que oferecer à pessoa para resolver: reabrir a conversa ou ir à tela de Instâncias. */
  acao?: 'reabrir' | 'instancias';
}

/** Por que não dá para responder nesta conversa agora (ou `null` quando dá). */
function motivoParaNaoResponder(conversa: ConversaAberta, ehDono: boolean, evolutionConfigurada: boolean): Impedimento | null {
  const chip = `O chip “${conversa.chip.apelido}”`;
  if (conversa.etapa === 'archived') return { texto: 'Esta conversa está arquivada.' };
  if (conversa.etapa === 'resolved') return { texto: 'Esta conversa está resolvida. Para responder, reabra a conversa.', acao: 'reabrir' };
  if (conversa.contato.apagado) return { texto: 'Os dados deste contato foram apagados. Dá para ler a conversa, mas não para responder.' };
  if (conversa.chip.estado === 'revoked') return { texto: `${chip} foi removido. Dá para ler a conversa, mas não para responder por ela.` };
  if (conversa.chip.motor !== 'evolution' && conversa.chip.motor !== 'baileys') return { texto: `${chip} usa um motor não suportado para resposta.` };
  if (conversa.chip.motor === 'evolution' && !evolutionConfigurada) {
    return { texto: 'A conexão com a Evolution ainda não foi configurada neste ambiente. Por enquanto dá para ler, mas não para responder.' };
  }
  if (conversa.chip.estado !== 'connected') {
    return ehDono
      ? { texto: `${chip} está desconectado. Reconecte para responder.`, acao: 'instancias' }
      : { texto: `${chip} está desconectado. Peça ao dono da conta para reconectar.` };
  }
  return null;
}

/* ----------------------------- Mensagens ---------------------------------- */

const ROTULO_DA_SITUACAO: Record<SituacaoDoEnvio, string> = {
  enviando: 'Enviando…',
  enviada: 'Enviada',
  falhou: 'Não enviada',
  sem_confirmacao: 'Sem confirmação',
};

interface PropsDasMensagens {
  mensagens: MensagemDaConversa[];
  nomeDoContato: string;
  podeResponder: boolean;
  decidindo: string | null;
  /** Mensagem cujo arquivo está sendo buscado de novo. */
  buscando: string | null;
  aoDecidir: (mensagemId: string, foiEnviada: boolean) => void;
  aoEscreverDeNovo: (texto: string) => void;
  aoAbrirFoto: (foto: FotoAberta) => void;
  aoBuscarArquivo: (mensagemId: string) => void;
  /** As mensagens que têm o botão de ensinar a IA. `null` = quem está olhando não altera o treinamento. */
  ensinaveis: ReadonlySet<string> | null;
  aoEnsinar: (mensagemId: string) => void;
  /** O termo da busca dentro da conversa: o trecho encontrado aparece destacado. */
  termoProcurado: string | null;
  /** A mensagem a que a busca levou (fica destacada por alguns segundos). */
  mensagemEmFoco: string | null;
  /** "Responder citando": leva a mensagem escolhida para o campo de texto. */
  aoResponderCitando: (mensagemId: string, resumo: string | null, autor: string | null) => void;
}

/** O texto da mensagem com o que foi procurado em destaque (sem `innerHTML`). */
function destacarTrecho(texto: string, termo: string): ReactNode[] {
  const pedacos: ReactNode[] = [];
  const alvo = termo.trim();
  if (!alvo) return [texto];
  const minusculo = texto.toLowerCase();
  const procurado = alvo.toLowerCase();
  let posicao = 0;
  let chave = 0;
  while (posicao < texto.length) {
    const achado = minusculo.indexOf(procurado, posicao);
    if (achado < 0) {
      pedacos.push(texto.slice(posicao));
      break;
    }
    if (achado > posicao) pedacos.push(texto.slice(posicao, achado));
    pedacos.push(
      <mark key={`destaque-${chave++}`} className="balao-destaque">
        {texto.slice(achado, achado + alvo.length)}
      </mark>,
    );
    posicao = achado + alvo.length;
  }
  return pedacos;
}

/** "Copiar" o texto de uma mensagem. O aviso "Copiado" some sozinho. */
function BotaoCopiar({ texto }: { texto: string }) {
  const [copiado, setCopiado] = useState(false);

  useEffect(() => {
    if (!copiado) return;
    const relogio = setTimeout(() => setCopiado(false), 2_000);
    return () => clearTimeout(relogio);
  }, [copiado]);

  if (!texto.trim()) return null;

  return (
    <button
      type="button"
      className="balao-acao"
      onClick={() => {
        void (async () => {
          try {
            await navigator.clipboard.writeText(texto);
            setCopiado(true);
          } catch {
            // Sem permissão de área de transferência (ou fora de https): nada acontece, e o botão continua ali.
          }
        })();
      }}
    >
      {copiado ? 'Copiado' : 'Copiar'}
    </button>
  );
}

/** As mensagens que vêm do banco. Fica separado (e memorizado) para digitar no campo não redesenhar tudo. */
const Mensagens = memo(function Mensagens({
  mensagens,
  nomeDoContato,
  podeResponder,
  decidindo,
  buscando,
  aoDecidir,
  aoEscreverDeNovo,
  aoAbrirFoto,
  aoBuscarArquivo,
  ensinaveis,
  aoEnsinar,
  termoProcurado,
  mensagemEmFoco,
  aoResponderCitando,
}: PropsDasMensagens) {
  if (mensagens.length === 0) return null;
  return (
    <ol className="inbox-baloes">
      {mensagens.map((mensagem, indice) => {
        const novoDia = indice === 0 || mensagens[indice - 1]?.dia !== mensagem.dia;
        const situacao = mensagem.situacao;
        return (
          <li key={mensagem.id} className="inbox-balao-linha">
            {novoDia ? (
              <p className="inbox-dia">
                <span>{mensagem.dia}</span>
              </p>
            ) : null}
            <div
              id={`mensagem-${mensagem.id}`}
              className={`balao ${mensagem.recebida ? 'balao--recebida' : 'balao--enviada'}${
                situacao === 'falhou' || situacao === 'sem_confirmacao' ? ` balao--${situacao === 'falhou' ? 'falhou' : 'incerta'}` : ''
              }${mensagem.autor === 'IA' ? ' balao--ia' : ''}${mensagemEmFoco === mensagem.id ? ' balao--destacada' : ''}`}
            >
              <span className="so-leitor-de-tela">
                {mensagem.recebida ? `${nomeDoContato} ${mensagem.arquivo ? 'enviou' : 'escreveu'}:` : `${mensagem.autor ?? 'Resposta'}:`}
              </span>
              {mensagem.citacao ? (
                <p className="balao-citacao">
                  <span className="so-leitor-de-tela">Respondendo a </span>
                  {mensagem.citacao}
                </p>
              ) : null}
              {mensagem.arquivo ? (
                <ArquivoNoBalao
                  mensagemId={mensagem.id}
                  arquivo={mensagem.arquivo}
                  legenda={mensagem.texto}
                  buscando={buscando === mensagem.id}
                  aoAbrirFoto={aoAbrirFoto}
                  aoBuscar={() => aoBuscarArquivo(mensagem.id)}
                />
              ) : null}
              {mensagem.texto ? (
                <p className="balao-texto">
                  {termoProcurado && mensagem.texto.toLowerCase().includes(termoProcurado.toLowerCase())
                    ? destacarTrecho(mensagem.texto, termoProcurado)
                    : mensagem.texto}
                </p>
              ) : null}
              <p className="balao-rodape">
                {mensagem.autor ? <span aria-hidden="true">{mensagem.autor}</span> : null}
                <span>{mensagem.hora}</span>
                {situacao && situacao !== 'enviada' ? (
                  <span className={`balao-situacao balao-situacao--${situacao}`}>{ROTULO_DA_SITUACAO[situacao]}</span>
                ) : situacao === 'enviada' ? (
                  <span className="balao-situacao balao-situacao--enviada">
                    <span aria-hidden="true">✓</span>
                    <span className="so-leitor-de-tela">Enviada</span>
                  </span>
                ) : null}
              </p>

              {situacao === 'sem_confirmacao' ? (
                <div className="balao-decisao">
                  <p>Não deu para confirmar se esta mensagem chegou. Confira no WhatsApp do chip e marque:</p>
                  <div className="balao-botoes">
                    <button type="button" className="btn btn-secondary btn-sm" disabled={decidindo !== null} onClick={() => aoDecidir(mensagem.id, true)}>
                      Foi enviada
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={decidindo !== null} onClick={() => aoDecidir(mensagem.id, false)}>
                      Não foi enviada
                    </button>
                  </div>
                </div>
              ) : null}

              {situacao === 'falhou' && mensagem.arquivo ? (
                <p className="balao-decisao">Este arquivo não foi enviado. Para tentar de novo, anexe o arquivo outra vez.</p>
              ) : situacao === 'falhou' && podeResponder ? (
                <div className="balao-botoes">
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => aoEscreverDeNovo(mensagem.texto)}>
                    Escrever de novo
                  </button>
                </div>
              ) : null}

              <details className="balao-menu-acoes"><summary aria-label="Opções da mensagem">•••</summary><div className="balao-acoes">
                {podeResponder ? (
                  <button
                    type="button"
                    className="balao-acao"
                    onClick={() => aoResponderCitando(mensagem.id, mensagem.citacao ?? null, mensagem.autor ?? null)}
                  >
                    Responder citando
                  </button>
                ) : null}
                <BotaoCopiar texto={mensagem.texto} />
              </div></details>

              {ensinaveis?.has(mensagem.id) ? (
                <div className="balao-ensinar">
                  <button type="button" className="balao-ensinar-botao" onClick={() => aoEnsinar(mensagem.id)}>
                    {mensagem.autor === 'IA' ? 'Corrigir resposta' : 'Ensinar à IA'}
                  </button>
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
});

/** Rótulo de um arquivo que não dá para mostrar: por quê, e o que fazer. */
function explicarArquivo(arquivo: ArquivoDaMensagem): string {
  const oArquivo = { image: 'Esta foto', video: 'Este vídeo', audio: 'Este áudio', sticker: 'Esta figurinha', document: 'Este documento' }[arquivo.tipo];
  if (arquivo.situacao === 'buscando') return `Trazendo ${oArquivo.replace(/^Est/, 'est')} do WhatsApp…`;
  if (arquivo.situacao === 'grande_demais') {
    return `${oArquivo} é grande demais para o painel guardar${arquivo.tamanho ? ` (${arquivo.tamanho})` : ''}. Veja no celular do chip.`;
  }
  if (arquivo.situacao === 'apagado') return `${oArquivo} já saiu do painel: passou do prazo de guarda dos arquivos.`;
  return `O painel não conseguiu trazer ${oArquivo.replace(/^Est/, 'est')} do WhatsApp.`;
}

/** O arquivo de uma mensagem dentro do balão: foto, figurinha, áudio, vídeo ou documento. */
function ArquivoNoBalao({
  mensagemId,
  arquivo,
  legenda,
  buscando,
  aoAbrirFoto,
  aoBuscar,
}: {
  mensagemId: string;
  arquivo: ArquivoDaMensagem;
  legenda: string;
  buscando: boolean;
  aoAbrirFoto: (foto: FotoAberta) => void;
  aoBuscar: () => void;
}) {
  const detalhes = [arquivo.descricao, arquivo.duracao, arquivo.tamanho].filter(Boolean).join(' · ');

  if (arquivo.situacao !== 'guardado' || !arquivo.endereco) {
    return (
      <div className={`balao-arquivo balao-arquivo--${arquivo.situacao}`}>
        <span className="balao-arquivo-icone" aria-hidden="true">
          <Icone nome={arquivo.tipo === 'audio' ? 'audios' : 'documento'} />
        </span>
        <div className="balao-arquivo-texto">
          <strong>{arquivo.nome ?? arquivo.descricao}</strong>
          <span>{explicarArquivo(arquivo)}</span>
          {arquivo.situacao === 'falhou' ? (
            <div className="balao-botoes">
              <button type="button" className="btn btn-secondary btn-sm" onClick={aoBuscar} disabled={buscando}>
                {buscando ? 'Buscando…' : 'Buscar de novo'}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // Com as medidas conhecidas, a foto já ocupa o espaço certo antes de carregar (a conversa não "pula").
  const medidas = tamanhoNoBalao(arquivo.largura, arquivo.altura);

  if (arquivo.tipo === 'image') {
    const endereco = arquivo.endereco;
    return (
      <button
        type="button"
        className="balao-foto"
        aria-label={legenda ? `Abrir a foto: ${legenda}` : 'Abrir a foto'}
        onClick={() => aoAbrirFoto({ endereco, enderecoParaBaixar: arquivo.enderecoParaBaixar, legenda })}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={endereco} alt="" loading="lazy" decoding="async" {...(medidas ? { ...medidas, style: { width: medidas.width } } : {})} />
      </button>
    );
  }
  if (arquivo.tipo === 'sticker') {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="balao-figurinha" src={arquivo.endereco} alt="Figurinha" loading="lazy" decoding="async" />;
  }
  if (arquivo.tipo === 'audio') {
    return (
      <div className="balao-som">
        <audio controls preload="none" src={arquivo.endereco} aria-label={detalhes} />
        <TranscricaoDoAudio key={mensagemId} mensagemId={mensagemId}/>
        <span className="balao-arquivo-detalhe">
          {detalhes}
          <LinkParaBaixar endereco={arquivo.enderecoParaBaixar} oQue="o áudio" />
        </span>
      </div>
    );
  }
  if (arquivo.tipo === 'video') {
    return (
      <div className="balao-video">
        <video
          controls
          preload="none"
          playsInline
          src={arquivo.endereco}
          aria-label={legenda ? `Vídeo: ${legenda}` : detalhes}
          style={medidas ? { width: medidas.width, aspectRatio: `${medidas.width} / ${medidas.height}` } : undefined}
        />
        <span className="balao-arquivo-detalhe">
          {detalhes}
          <LinkParaBaixar endereco={arquivo.enderecoParaBaixar} oQue="o vídeo" />
        </span>
      </div>
    );
  }
  return (
    <a className="balao-arquivo balao-arquivo--guardado" href={arquivo.enderecoParaBaixar ?? arquivo.endereco} target="_blank" rel="noopener noreferrer">
      <span className="balao-arquivo-icone" aria-hidden="true">
        <Icone nome="documento" />
      </span>
      <span className="balao-arquivo-texto">
        <strong>{arquivo.nome ?? 'Documento'}</strong>
        <span>{['Baixar', arquivo.tamanho].filter(Boolean).join(' · ')}</span>
      </span>
    </a>
  );
}

/**
 * Áudio e vídeo tocam no próprio navegador. Quando ele não conhece o formato (acontece com mensagens
 * de voz em aparelhos mais antigos), a pessoa baixa o arquivo e abre no aparelho.
 */
function LinkParaBaixar({ endereco, oQue }: { endereco: string | null; oQue: string }) {
  if (!endereco) return null;
  return (
    <>
      {' · '}
      <a href={endereco} target="_blank" rel="noopener noreferrer" aria-label={`Baixar ${oQue}`}>
        Baixar
      </a>
    </>
  );
}

function BalaoPendente({
  pendente,
  aoTentarDeNovo,
  aoDescartar,
}: {
  pendente: Pendente;
  aoTentarDeNovo: (pendente: Pendente) => void;
  aoDescartar: (chave: string) => void;
}) {
  const situacao: SituacaoDoEnvio = pendente.mensagemId ? (pendente.situacao ?? 'enviando') : 'enviando';
  const comProblema = pendente.fase !== 'enviando';
  return (
    <li className="inbox-balao-linha">
      <div
        className={`balao balao--enviada${
          comProblema || situacao === 'falhou' ? ' balao--falhou' : situacao === 'sem_confirmacao' ? ' balao--incerta' : ''
        }`}
      >
        <span className="so-leitor-de-tela">Você:</span>
        {pendente.anexo ? <AnexoNoBalao anexo={pendente.anexo} /> : null}
        {pendente.texto ? <p className="balao-texto">{pendente.texto}</p> : null}
        <p className="balao-rodape">
          <span aria-hidden="true">Você</span>
          <span>{pendente.hora}</span>
          {typeof pendente.progresso === 'number' && pendente.fase === 'enviando' ? (
            <span className="balao-situacao balao-situacao--enviando">Subindo o arquivo… {pendente.progresso}%</span>
          ) : pendente.fase === 'recusada' ? (
            <span className="balao-situacao balao-situacao--falhou">Não enviada</span>
          ) : pendente.fase === 'sem_resposta' ? (
            <span className="balao-situacao balao-situacao--sem_confirmacao">Sem resposta do painel</span>
          ) : situacao === 'enviada' ? (
            <span className="balao-situacao balao-situacao--enviada">
              <span aria-hidden="true">✓</span>
              <span className="so-leitor-de-tela">Enviada</span>
            </span>
          ) : (
            <span className={`balao-situacao balao-situacao--${situacao}`}>{ROTULO_DA_SITUACAO[situacao]}</span>
          )}
        </p>

        {pendente.fase === 'recusada' ? (
          <div className="balao-decisao" role="alert">
            <p>{pendente.erro ?? 'A mensagem não foi enviada.'}</p>
            <div className="balao-botoes">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => aoTentarDeNovo(pendente)}>
                Tentar de novo
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => aoDescartar(pendente.chave)}>
                Descartar
              </button>
            </div>
          </div>
        ) : null}

        {pendente.fase === 'sem_resposta' ? (
          <div className="balao-decisao" role="alert">
            <p>
              A conexão com o painel caiu antes da resposta. Toque em “Conferir envio”: se a mensagem ainda não saiu, ela sai agora; se já
              saiu, nada é enviado de novo.
            </p>
            <div className="balao-botoes">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => aoTentarDeNovo(pendente)}>
                Conferir envio
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** O arquivo de uma mensagem que ainda está saindo: a própria foto, ou o nome e o tamanho do arquivo. */
function AnexoNoBalao({ anexo }: { anexo: Anexo }) {
  if (anexo.previa) {
    const medidas = tamanhoNoBalao(anexo.largura, anexo.altura);
    return (
      <span className="balao-foto balao-foto--local">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={anexo.previa} alt={`Foto ${anexo.arquivo.name}`} {...(medidas ? { ...medidas, style: { width: medidas.width } } : {})} />
      </span>
    );
  }
  return (
    <div className="balao-arquivo balao-arquivo--local">
      <span className="balao-arquivo-icone" aria-hidden="true">
        <Icone nome={anexo.tipo === 'audio' ? 'audios' : 'documento'} />
      </span>
      <div className="balao-arquivo-texto">
        <strong>{anexo.arquivo.name}</strong>
        <span>{[{ image: 'Foto', video: 'Vídeo', audio: 'Mensagem de voz', document: 'Documento' }[anexo.tipo], anexo.tamanho].join(' · ')}</span>
      </div>
    </div>
  );
}

/* --------------------------- Campo de mensagem ----------------------------- */

function CampoDeMensagem({
  conversaId,
  textoInicial,
  respostasRapidas,
  recursos,
  aoEnviar,
  aoAvisar,
  aoAtualizar,
  aoAgendar,
  aoGerenciarRespostas,
  aoPedirRascunho,
}: {
  conversaId: string;
  textoInicial: string | null;
  respostasRapidas: RespostaRapida[];
  recursos: RecursosParaInbox;
  aoEnviar: (texto: string, anexo?: Anexo) => void;
  aoAvisar: (aviso: Aviso | null) => void;
  aoAtualizar: () => void;
  aoAgendar: (textoAtual: string) => void;
  aoGerenciarRespostas: () => void;
  /** "Rascunho da IA"; `null` quando quem está olhando não pode pedir. */
  aoPedirRascunho: (() => void) | null;
}) {
  const [texto, setTexto] = useState(() => textoInicial ?? rascunhos.get(conversaId) ?? '');
  const [anexo, setAnexo] = useState<Anexo | null>(null);
  const [erroDoAnexo, setErroDoAnexo] = useState<string | null>(null);
  const [soltando, setSoltando] = useState(false);
  const [menuRapidasForcado, setMenuRapidasForcado] = useState(false);
  const [menuRecurso, setMenuRecurso] = useState<'catalogo' | 'audios' | 'pix' | null>(null);
  const [valorPix, setValorPix] = useState('');
  const [enviandoRecurso, setEnviandoRecurso] = useState(false);
  const campo = useRef<HTMLTextAreaElement>(null);
  const seletor = useRef<HTMLInputElement>(null);

  /** O anexo que está no campo agora (para as medidas que chegam depois, e para a limpeza ao sair). */
  const anexoNoCampo = useRef<Anexo | null>(null);
  // O campo é único na tela: o "Responder citando" acha ele por este id e leva o foco para lá.
  const idCampo = 'campo-de-mensagem';
  const idDica = useId();
  const idAnexo = useId();

  useEffect(()=>{
    const media=window.matchMedia('(max-width: 900px)');
    const ajustar=()=>{const d=campo.current?.closest('form')?.querySelector<HTMLDetailsElement>('.inbox-ferramentas');if(d)d.open=!media.matches;};
    const fechar=(evento:Event)=>{const d=campo.current?.closest('form')?.querySelector<HTMLDetailsElement>('.inbox-ferramentas');if(!d?.open||!media.matches)return;if(evento instanceof window.KeyboardEvent&&evento.key==='Escape'){d.open=false;d.querySelector<HTMLElement>('summary')?.focus();}else if(evento.type==='pointerdown'&&!d.contains(evento.target as Node))d.open=false;};
    ajustar();media.addEventListener('change',ajustar);document.addEventListener('pointerdown',fechar);document.addEventListener('keydown',fechar);return ()=>{media.removeEventListener('change',ajustar);document.removeEventListener('pointerdown',fechar);document.removeEventListener('keydown',fechar);};
  },[]);

  // O campo cresce com o texto, até um limite; depois disso rola por dentro.
  useLayoutEffect(() => {
    const area = campo.current;
    if (!area) return;
    const ajustarAltura=()=>{
      area.style.height = 'auto';
      const limite=window.matchMedia('(max-width: 900px)').matches?((window.visualViewport?.height??window.innerHeight)<=440?44:104):150;
      area.style.height = `${Math.min(area.scrollHeight, limite)}px`;
      area.style.overflowY=area.scrollHeight>limite?'auto':'hidden';
    };
    ajustarAltura();
    window.visualViewport?.addEventListener('resize',ajustarAltura);
    window.addEventListener('resize',ajustarAltura);
    return ()=>{window.visualViewport?.removeEventListener('resize',ajustarAltura);window.removeEventListener('resize',ajustarAltura);};
  }, [texto]);

  // Um "escrever de novo" coloca o texto no campo e já deixa o cursor nele.
  useEffect(() => {
    if (textoInicial === null) return;
    const area = campo.current;
    if (!area) return;
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  }, [textoInicial]);

  // Saiu da conversa com um arquivo anexado e não enviado: a prévia dele é solta.
  useEffect(
    () => () => {
      soltarPrevia(anexoNoCampo.current);
      anexoNoCampo.current = null;
    },
    [],
  );

  function mudar(valor: string) {
    setTexto(valor);
    if (valor.trim()) rascunhos.set(conversaId, valor);
    else rascunhos.delete(conversaId);
  }

  function definirAnexo(novo: Anexo | null) {
    anexoNoCampo.current = novo;
    setAnexo(novo);
  }

  function anexar(arquivo: File | null | undefined) {
    if (!arquivo) return;
    const avaliacao = avaliarArquivo({ nome: arquivo.name, tipoInformado: arquivo.type, tamanho: arquivo.size });
    if (!avaliacao.ok) {
      setErroDoAnexo(avaliacao.erro);
      return;
    }
    setErroDoAnexo(null);
    soltarPrevia(anexoNoCampo.current);
    definirAnexo({
      arquivo,
      tipo: avaliacao.tipo,
      conteudo: avaliacao.conteudo,
      nomeNoDeposito: avaliacao.nomeNoDeposito,
      comoVai: avaliacao.comoVai,
      tamanho: tamanhoLegivel(arquivo.size),
      previa: avaliacao.tipo === 'image' ? URL.createObjectURL(arquivo) : null,
      largura: null,
      altura: null,
      duracao: null,
    });
    void medirArquivo(arquivo, avaliacao.tipo).then((medidas) => {
      // As medidas só valem se o anexo ainda for este mesmo arquivo.
      const atual = anexoNoCampo.current;
      if (atual && atual.arquivo === arquivo) definirAnexo({ ...atual, ...medidas });
    });
    campo.current?.focus();
  }

  function removerAnexo() {
    soltarPrevia(anexoNoCampo.current);
    definirAnexo(null);
    setErroDoAnexo(null);
    if (seletor.current) seletor.current.value = '';
    campo.current?.focus();
  }

  const semLegenda = anexo?.tipo === 'audio';
  const limite = anexo && !semLegenda ? LEGENDA_MAXIMA : TEXTO_MAXIMO;
  const sobrando = limite - texto.length;
  const passouDoLimite = Boolean(anexo) && !semLegenda && sobrando < 0;
  const podeEnviar = anexo ? !passouDoLimite : Boolean(texto.trim());

  const comandoBarra = /(?:^|\s)\/([^\s/]*)$/.exec(texto);
  const filtroSlash = comandoBarra ? comandoBarra[1]!.toLowerCase() : null;
  const mostrarMenuRapidas = menuRapidasForcado || filtroSlash !== null;
  const opcoesRapidas = useMemo(() => {
    if (!mostrarMenuRapidas) return [];
    const termo = filtroSlash ?? '';
    return respostasRapidas
      .filter((qr) => !termo || qr.atalho.toLowerCase().includes(termo) || qr.titulo.toLowerCase().includes(termo))
      .slice(0, 8);
  }, [mostrarMenuRapidas, filtroSlash, respostasRapidas]);

  async function dispararItemCatalogo(itemId: string) {
    if (enviandoRecurso) return;
    setEnviandoRecurso(true);
    aoAvisar(null);
    const res = await pedir(() => enviarItemCatalogoNaConversa({ conversaId, itemId }));
    setEnviandoRecurso(false);
    if (!res.ok) {
      aoAvisar({ tipo: 'erro', texto: res.erro });
      return;
    }
    setMenuRecurso(null);
    aoAtualizar();
  }

  async function dispararAudio(voiceId: string) {
    if (enviandoRecurso) return;
    setEnviandoRecurso(true);
    aoAvisar(null);
    const res = await pedir(() => enviarAudioEstrategicoNaConversa({ conversaId, voiceId }));
    setEnviandoRecurso(false);
    if (!res.ok) {
      aoAvisar({ tipo: 'erro', texto: res.erro });
      return;
    }
    setMenuRecurso(null);
    aoAtualizar();
  }

  async function dispararPix() {
    if (enviandoRecurso) return;
    setEnviandoRecurso(true);
    aoAvisar(null);
    const res = await pedir(() => enviarPixNaConversa({ conversaId, valor: valorPix.trim() || null }));
    setEnviandoRecurso(false);
    if (!res.ok) {
      aoAvisar({ tipo: 'erro', texto: res.erro });
      return;
    }
    setValorPix('');
    setMenuRecurso(null);
    aoAtualizar();
  }

  function aplicarRespostaRapida(qr: RespostaRapida) {
    const atualizado = comandoBarra ? texto.slice(0, texto.length - comandoBarra[1]!.length - 1) + qr.texto : texto ? `${texto}\n${qr.texto}` : qr.texto;
    mudar(atualizado.slice(0, TEXTO_MAXIMO));
    setMenuRapidasForcado(false);
    campo.current?.focus();
  }

  function enviar() {
    if (!podeEnviar) return;
    const limpo = texto.trim();
    if (anexo) {
      // Áudio vai sem legenda: o que estava escrito continua no campo, para ir depois como texto.
      if (!semLegenda) mudar('');
      aoEnviar(semLegenda ? '' : limpo, anexo);
      // A prévia não é solta aqui: ela passa a ser do balão da mensagem.
      definirAnexo(null);
      setErroDoAnexo(null);
      if (seletor.current) seletor.current.value = '';
      campo.current?.focus();
      return;
    }
    mudar('');
    aoEnviar(limpo);
    campo.current?.focus();
  }

  function aoTeclar(evento: KeyboardEvent<HTMLTextAreaElement>) {
    if (evento.key !== 'Enter' || evento.shiftKey || evento.nativeEvent.isComposing) return;
    // No celular, Enter quebra a linha (como no WhatsApp) e quem envia é o botão.
    if (window.matchMedia('(pointer: coarse)').matches) return;
    evento.preventDefault();
    enviar();
  }

  const trazArquivo = (dados: DataTransfer | null): boolean => Boolean(dados && Array.from(dados.types).includes('Files'));

  return (
    <form
      className={`inbox-escrever${soltando ? ' inbox-escrever--soltando' : ''}`}
      onSubmit={(evento) => {
        evento.preventDefault();
        enviar();
      }}
      onDragOver={(evento) => {
        if (!trazArquivo(evento.dataTransfer)) return;
        evento.preventDefault();
        setSoltando(true);
      }}
      onDragLeave={(evento) => {
        if (!evento.currentTarget.contains(evento.relatedTarget as Node | null)) setSoltando(false);
      }}
      onDrop={(evento) => {
        if (!trazArquivo(evento.dataTransfer)) return;
        evento.preventDefault();
        setSoltando(false);
        anexar(evento.dataTransfer.files[0]);
      }}
    >
      <div aria-live="polite">
        {anexo ? (
          <div className="inbox-anexo" id={idAnexo} role="group" aria-label="Arquivo anexado">
            {anexo.previa ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img className="inbox-anexo-previa" src={anexo.previa} alt="" />
            ) : (
              <span className="inbox-anexo-icone" aria-hidden="true">
                <Icone nome={anexo.tipo === 'audio' ? 'audios' : 'documento'} />
              </span>
            )}
            <div className="inbox-anexo-texto">
              <strong>{anexo.arquivo.name}</strong>
              <span>
                {anexo.tamanho} · {anexo.comoVai}
              </span>
            </div>
            <button type="button" className="btn btn-secondary btn-sm btn-icon-only" onClick={removerAnexo}>
              <Icone nome="fechar" className="icon-15" />
              <span className="so-leitor-de-tela">Remover o anexo</span>
            </button>
          </div>
        ) : null}
      </div>
      {erroDoAnexo ? (
        <p className="inbox-anexo-erro" role="alert">
          {erroDoAnexo}
        </p>
      ) : null}

      <div className="inbox-escrever-linha">
        <input
          ref={seletor}
          type="file"
          hidden
          data-testid="arquivo-para-enviar"
          onChange={(evento) => {
            anexar(evento.target.files?.[0]);
            // Escolher o mesmo arquivo de novo tem de funcionar.
            evento.target.value = '';
          }}
        />
        <details className="inbox-ferramentas" open>
          <summary className="btn btn-secondary btn-icon-only" aria-label="Abrir ferramentas de envio"><Icone nome="clipe"/></summary>
          <div className="inbox-ferramentas-menu" role="group" aria-label="Ferramentas de envio" onClick={evento=>{if(window.matchMedia('(max-width: 900px)').matches&&(evento.target as HTMLElement).closest('button'))evento.currentTarget.closest('details')?.removeAttribute('open');}}>
        <button type="button" className="btn btn-secondary btn-icon-only inbox-anexar" onClick={() => seletor.current?.click()}>
          <Icone nome="clipe" />
          <span className="so-leitor-de-tela">Anexar arquivo</span>
        </button>
        {aoPedirRascunho ? (
          <button
            type="button"
            className="btn btn-secondary btn-icon-only inbox-anexar inbox-rascunho-botao"
            onClick={aoPedirRascunho}
            title="Rascunho da IA: ela escreve, você revisa antes de enviar"
          >
            <Icone nome="kpiIa" />
            <span className="so-leitor-de-tela">Rascunho da IA</span>
          </button>
        ) : null}
        <button
          type="button"
          className={`btn btn-secondary btn-icon-only inbox-anexar${mostrarMenuRapidas ? ' crm-btn-aviso' : ''}`}
          onClick={() => {
            setMenuRecurso(null);
            setMenuRapidasForcado((v) => !v);
          }}
          title="Respostas rápidas (ou digite /)"
        >
          <Icone nome="raio" />
          <span className="so-leitor-de-tela">Respostas rápidas</span>
        </button>
        <button
          type="button"
          className={`btn btn-secondary btn-icon-only inbox-anexar${menuRecurso === 'catalogo' ? ' crm-btn-aviso' : ''}`}
          onClick={() => {
            setMenuRapidasForcado(false);
            setMenuRecurso((v) => (v === 'catalogo' ? null : 'catalogo'));
          }}
          title="Enviar item do catálogo"
        >
          <Icone nome="catalogo" />
          <span className="so-leitor-de-tela">Enviar do catálogo</span>
        </button>
        <button
          type="button"
          className={`btn btn-secondary btn-icon-only inbox-anexar${menuRecurso === 'audios' ? ' crm-btn-aviso' : ''}`}
          onClick={() => {
            setMenuRapidasForcado(false);
            setMenuRecurso((v) => (v === 'audios' ? null : 'audios'));
          }}
          title="Enviar áudio estratégico"
        >
          <Icone nome="audios" />
          <span className="so-leitor-de-tela">Enviar áudio estratégico</span>
        </button>
        <button
          type="button"
          className={`btn btn-secondary btn-icon-only inbox-anexar${menuRecurso === 'pix' ? ' crm-btn-aviso' : ''}`}
          onClick={() => {
            setMenuRapidasForcado(false);
            setMenuRecurso((v) => (v === 'pix' ? null : 'pix'));
          }}
          title="Enviar cobrança PIX"
        >
          <Icone nome="qrCode" />
          <span className="so-leitor-de-tela">Enviar PIX</span>
        </button>
        {!anexo ? (
          <button
            type="button"
            className="btn btn-secondary btn-icon-only inbox-anexar"
            onClick={() => aoAgendar(texto.trim())}
            title="Agendar envio automático"
          >
            <Icone nome="calendario" />
            <span className="so-leitor-de-tela">Agendar envio</span>
          </button>
        ) : null}
          </div>
        </details>
        <label htmlFor={idCampo} className="so-leitor-de-tela">
          {anexo ? (semLegenda ? 'Mensagem (o áudio vai sem legenda)' : 'Legenda do arquivo') : 'Mensagem'}
        </label>
        <textarea
          ref={campo}
          id={idCampo}
          className="campo inbox-escrever-campo"
          name="texto"
          rows={1}
          value={texto}
          maxLength={TEXTO_MAXIMO}
          readOnly={semLegenda}
          placeholder={anexo ? (semLegenda ? 'Áudio vai sem legenda' : 'Legenda (opcional)') : 'Mensagem'}
          aria-describedby={anexo ? `${idAnexo} ${idDica}` : idDica}
          aria-invalid={passouDoLimite || undefined}
          enterKeyHint="enter"
          onChange={(evento) => mudar(evento.target.value)}
          onKeyDown={(evento) => {
            if (evento.key === 'Escape' && menuRapidasForcado) {
              setMenuRapidasForcado(false);
              return;
            }
            if (evento.key === 'Enter' && !evento.shiftKey && opcoesRapidas.length > 0 && filtroSlash !== null) {
              evento.preventDefault();
              aplicarRespostaRapida(opcoesRapidas[0]!);
              return;
            }
            aoTeclar(evento);
          }}
          onPaste={(evento) => {
            // Colar um print (Ctrl+V) anexa a imagem.
            const colado = evento.clipboardData.files[0];
            if (!colado) return;
            evento.preventDefault();
            anexar(colado);
          }}
        />
        <button type="submit" className="btn btn-primary" disabled={!podeEnviar}>
          Enviar
        </button>
      </div>

      {menuRecurso === 'catalogo' ? (
        <div className="inbox-recurso-popover" role="region" aria-label="Catálogo para envio rápido">
          <div className="inbox-recurso-topo">
            <strong>Enviar do Catálogo</strong>
            <button type="button" className="btn btn-secondary btn-sm btn-icon-only" onClick={() => setMenuRecurso(null)}>
              <Icone nome="fechar" className="icon-15" />
              <span className="so-leitor-de-tela">Fechar</span>
            </button>
          </div>
          {recursos.catalogo.length === 0 ? (
            <div className="inbox-rapidas-vazio">
              <span>Nenhum item ativo no catálogo.</span>
              <Link href="/catalogo" className="contato-copiar">
                Abrir Catálogo
              </Link>
            </div>
          ) : (
            <div className="inbox-recurso-lista">
              {recursos.catalogo.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="inbox-recurso-item"
                  disabled={enviandoRecurso}
                  onClick={() => void dispararItemCatalogo(item.id)}
                >
                  <div>
                    <strong>{item.name}</strong>
                    <span>
                      {item.price ? `R$ ${item.price} · ` : ''}
                      {item.files.length} mídia(s)
                    </span>
                  </div>
                  <span className="btn btn-secondary btn-sm">{enviandoRecurso ? '…' : 'Enviar'}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {menuRecurso === 'audios' ? (
        <div className="inbox-recurso-popover" role="region" aria-label="Áudios estratégicos para envio rápido">
          <div className="inbox-recurso-topo">
            <strong>Enviar Áudio Estratégico</strong>
            <button type="button" className="btn btn-secondary btn-sm btn-icon-only" onClick={() => setMenuRecurso(null)}>
              <Icone nome="fechar" className="icon-15" />
              <span className="so-leitor-de-tela">Fechar</span>
            </button>
          </div>
          {recursos.audios.length === 0 ? (
            <div className="inbox-rapidas-vazio">
              <span>Nenhum áudio cadastrado.</span>
              <Link href="/audios" className="contato-copiar">
                Abrir Biblioteca
              </Link>
            </div>
          ) : (
            <div className="inbox-recurso-lista">
              {recursos.audios.map((aud) => (
                <button
                  key={aud.id}
                  type="button"
                  className="inbox-recurso-item"
                  disabled={enviandoRecurso}
                  onClick={() => void dispararAudio(aud.id)}
                >
                  <div>
                    <strong>{aud.name}</strong>
                    <span>
                      {formatarDuracaoAudio(aud.durationSec)} · {aud.transcription.slice(0, 60) || 'Sem transcrição'}
                    </span>
                  </div>
                  <span className="btn btn-secondary btn-sm">{enviandoRecurso ? '…' : 'Enviar'}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {menuRecurso === 'pix' ? (
        <div className="inbox-recurso-popover" role="region" aria-label="Envio rápido de cobrança PIX">
          <div className="inbox-recurso-topo">
            <strong>Enviar cobrança PIX</strong>
            <button type="button" className="btn btn-secondary btn-sm btn-icon-only" onClick={() => setMenuRecurso(null)}>
              <Icone nome="fechar" className="icon-15" />
              <span className="so-leitor-de-tela">Fechar</span>
            </button>
          </div>
          {!recursos.pix.enabled || !recursos.pix.key.trim() ? (
            <div className="inbox-rapidas-vazio">
              <span>PIX ainda não configurado ou desativado.</span>
              <Link href="/catalogo#pix" className="contato-copiar">
                Configurar PIX
              </Link>
            </div>
          ) : (
            <div className="inbox-pix-box">
              <p className="field-hint" style={{ margin: 0 }}>
                Chave ativa ({recursos.pix.keyType}): <code>{recursos.pix.key}</code>
              </p>
              <div className="inbox-pix-linha">
                <input
                  type="text"
                  className="campo"
                  placeholder="Valor opcional (ex.: 149,90)"
                  value={valorPix}
                  disabled={enviandoRecurso}
                  onChange={(e) => setValorPix(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={enviandoRecurso}
                  onClick={() => void dispararPix()}
                >
                  {enviandoRecurso ? 'Enviando…' : 'Enviar PIX'}
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {mostrarMenuRapidas ? (
        opcoesRapidas.length === 0 ? (
          <div className="inbox-rapidas-popover" role="region" aria-label="Respostas rápidas">
            <div className="inbox-rapidas-vazio">
              <span>Nenhuma resposta rápida encontrada.</span>
              <button
                type="button"
                className="contato-copiar"
                onClick={() => {
                  setMenuRapidasForcado(false);
                  aoGerenciarRespostas();
                }}
              >
                Criar agora
              </button>
            </div>
          </div>
        ) : (
          <div className="inbox-rapidas-popover" role="listbox" aria-label="Respostas rápidas">
            {opcoesRapidas.map((qr) => (
              <button
                key={qr.id}
                type="button"
                role="option"
                aria-selected="false"
                className="inbox-rapidas-opcao"
                onClick={() => aplicarRespostaRapida(qr)}
              >
                <code>/{qr.atalho}</code>
                <strong>{qr.titulo}</strong>
                <span>{qr.texto}</span>
              </button>
            ))}
          </div>
        )
      ) : null}
      <p id={idDica} className="inbox-escrever-dica">
        <span className="inbox-dica-do-teclado">Enter envia · Shift + Enter pula a linha · digite / para respostas rápidas</span>
        {passouDoLimite ? (
          <span className="inbox-escrever-excesso">
            A legenda vai até {LEGENDA_MAXIMA.toLocaleString('pt-BR')} letras: tire {plural(-sobrando, 'letra', 'letras')}.
          </span>
        ) : sobrando <= 300 && !semLegenda ? (
          <span>{plural(sobrando, 'letra sobrando', 'letras sobrando')}</span>
        ) : null}
      </p>
    </form>
  );
}
