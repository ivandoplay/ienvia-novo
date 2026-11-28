// A tela contém somente estado operacional, nunca payloads, tokens ou chaves do WhatsApp.
export function textoSeguro(valor, max = 60) {
  return String(valor ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x1f\x7f]/g, '').slice(0, max);
}

const ROTULOS = {
  connected: 'CONECTADO',
  connecting: 'CONECTANDO',
  reconnecting: 'RECONECTANDO',
  pairing: 'AGUARDANDO',
  disconnected: 'DESCONECTADO',
};
const MARCAS = { connected: '[OK]', connecting: '[..]', reconnecting: '[..]', pairing: '[??]', disconnected: '[!!]' };

function encurtar(texto, max) {
  const valor = String(texto ?? '');
  return valor.length <= max ? valor : max <= 3 ? valor.slice(0, max) : valor.slice(0, max - 3) + '...';
}

function quebrar(texto, largura) {
  const palavras = String(texto ?? '').split(/\s+/).filter(Boolean);
  const linhas = [];
  let atual = '';
  for (const palavra of palavras) {
    const proxima = atual ? `${atual} ${palavra}` : palavra;
    if (proxima.length > largura && atual) { linhas.push(atual); atual = palavra; }
    else atual = proxima;
  }
  if (atual) linhas.push(atual);
  return linhas;
}

function chipsDoPainel(chips, largura) {
  const linhas = [];
  for (const chip of (chips || []).slice(0, 8)) {
    const rotulo = ROTULOS[chip.estado] || 'AGUARDANDO';
    const marca = MARCAS[chip.estado] || '[..]';
    let detalhe = '';
    if (chip.sincronizado && chip.estado === 'connected') detalhe = 'sync ok';
    else if (chip.emSegundos) detalhe = `em ${chip.emSegundos}s`;
    const nome = encurtar(chip.nome, Math.max(8, largura - 28));
    const linha = `  ${marca} ${nome.padEnd(Math.max(8, largura - 28))} ${rotulo}${detalhe ? ' ' + detalhe : ''}`;
    linhas.push(linha.trimEnd());
  }
  if (!chips?.length) linhas.push('  Nenhum numero ativo');
  if ((chips?.length || 0) > 8) linhas.push(`  + ${chips.length - 8} numeros`);
  return linhas;
}

function montarCompleta(visao, w) {
  const linha = '='.repeat(w);
  const separador = '-'.repeat(w);
  const linhas = [
    `IENVIA MOTOR v${textoSeguro(visao.versao, 20)}`,
    `Painel: ${encurtar(visao.painel || 'sem conexao', w - 8)}`,
    linha,
    'APARELHOS',
    ...chipsDoPainel(visao.chips, w),
    separador,
    'ATIVIDADE',
    `  Novas: ${visao.live || 0}   Antigas: ${visao.history || 0}   Recebidas: ${visao.recebidas || 0}`,
    `  Envios ativos: ${visao.envios || 0}`,
    `  Sincronizacao: ${encurtar(visao.sincronizacao || 'aguardando', w - 17)}`,
    separador,
    'ATENCAO',
    ...(quebrar(visao.aviso || 'Tudo certo. Mantenha esta janela aberta.', Math.max(8, w - 2)).slice(0, 3).map(l => `  ${l}`)),
    linha,
    'Ctrl+C encerrar com seguranca',
  ];
  return linhas.map(l => textoSeguro(l, w));
}

function montarCompacta(visao, w, altura) {
  const limiteCorpo = Math.max(1, altura - 2);
  const linhas = [`IENVIA ${textoSeguro(visao.versao, 14)}`, `Painel: ${encurtar(visao.painel || 'sem conexao', w - 8)}`];
  for (const chip of (visao.chips || []).slice(0, 3)) {
    const rotulo = ROTULOS[chip.estado] || 'AGUARDANDO';
    const detalhe = chip.emSegundos ? ` ${chip.emSegundos}s` : '';
    linhas.push(`${MARCAS[chip.estado] || '[..]'} ${encurtar(chip.nome, Math.max(4, w - 18))}: ${rotulo}${detalhe}`);
  }
  if (!visao.chips?.length) linhas.push('Nenhum numero ativo');
  linhas.push(`Filas: ${visao.live || 0} novas / ${visao.history || 0} antigas`);
  linhas.push(`Recebidas: ${visao.recebidas || 0} | Envios: ${visao.envios || 0}`);
  const sincronizacao = encurtar(visao.sincronizacao || 'aguardando', w);
  if (sincronizacao) linhas.push(sincronizacao);
  const espacoAviso = Math.max(1, limiteCorpo - linhas.length);
  const aviso = quebrar(visao.aviso || 'Operacao normal. Nao feche esta janela.', w).slice(0, espacoAviso);
  linhas.push(...aviso);
  const corpo = linhas.slice(0, limiteCorpo);
  return [...corpo, 'Ctrl+C encerrar com seguranca'].slice(0, Math.max(1, altura - 1)).map(l => textoSeguro(l, w));
}

export function linhasDoPainel(visao, largura = 70, altura = 100) {
  const w = Math.max(12, Math.min(78, largura || 40));
  const completa = montarCompleta(visao, w);
  if (completa.length <= altura - 1) return completa;
  return montarCompacta(visao, w, Math.max(4, altura));
}

export function iniciarPainelTerminal({ obterVisao, output = process.stdout, consoleAlvo = console, intervaloMs = 1500 }) {
  const originais = Object.fromEntries(['log','info','warn','error','debug','trace'].map(k => [k, consoleAlvo[k]]));
  let anterior = ''; let altura = 0; let fechado = false; let ultimoAviso = ''; let alternativo = false; let dimensoes = '';
  function render() {
    if (fechado) return;
    const visao = obterVisao();
    const linhas = linhasDoPainel(visao, Math.max(12, (output.columns || 41) - 1), output.rows || 100);
    // Um terminal muito baixo usa resumo, evitando rolagem/cursor quebrado no teclado do Termux.
    const fixo = output.isTTY && (!output.rows || output.rows > linhas.length + 1) && process.env.TERM !== 'dumb';
    const atual = linhas.join('\r\n');
    if (fixo) {
      const tamanho = `${output.columns}:${output.rows}`;
      if (atual === anterior && tamanho === dimensoes) return;
      if (!alternativo) { output.write('\x1b[?1049h\x1b[?25l'); alternativo = true; }
      output.write('\x1b[H');
      dimensoes = tamanho;
      const n = Math.max(altura, linhas.length);
      const colorir=(linha,i)=> {
        if(process.env.NO_COLOR !== undefined)return linha;
        const cor=i===0?'1;36':/ATENCAO|RECONECTANDO|DESCONECTADO|Sem comunicacao/.test(linha)?'33':/CONECTADO/.test(linha)?'32':/^[=-]+$/.test(linha)?'2':'0';
        return `\x1b[${cor}m${linha}\x1b[0m`;
      };
      for (let i=0; i<n; i++) output.write(`\r\x1b[2K${colorir(linhas[i] || '',i)}\r\n`);
      output.write('\x1b[J');
      altura = linhas.length;
    } else {
      // Não imprimir contadores a cada ciclo em logs, serviços ou terminais estreitos.
      const resumo = `Ienvia ${visao.versao} | Painel: ${visao.painel} | ${visao.chips?.map(c => textoSeguro(c.nome,20)+': '+textoSeguro(c.estado,20)).join(' | ') || 'Sem chips'} | ${visao.aviso || 'Em operacao'}`;
      if (resumo !== ultimoAviso) { output.write(textoSeguro(resumo, 400)+'\n'); ultimoAviso=resumo; }
    }
    anterior=atual;
  }
  // Bibliotecas podem usar console diretamente e despejar material de sessão.
  // A UI exibe apenas estados controlados; erros técnicos não são reproduzidos crus.
  for (const k of Object.keys(originais)) consoleAlvo[k] = () => {};
  const seguro = () => { try { render(); } catch { /* falha visual nunca interrompe filas */ } };
  const timer=setInterval(seguro, intervaloMs); timer.unref?.(); seguro();
  return { atualizar: seguro, parar() { if(fechado)return; fechado=true; clearInterval(timer); if(alternativo) output.write('\x1b[?25h\x1b[?1049l'); for(const k of Object.keys(originais)) consoleAlvo[k]=originais[k]; } };
}
