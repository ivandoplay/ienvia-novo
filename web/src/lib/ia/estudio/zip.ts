import { LIMITES_DO_ESTUDIO } from '@/lib/ia/estudio/limites';

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

const CRC_TABELA = (() => {
  const tabela = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabela[n] = c >>> 0;
  }
  return tabela;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABELA[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function caminhoSeguroNoZip(caminho: string): boolean {
  if (!caminho || caminho.length > 260) return false;
  if (caminho.includes('\0') || caminho.includes('\\') || caminho.startsWith('/')) return false;
  if (/^[a-zA-Z]:/.test(caminho)) return false;
  const partes = caminho.split('/');
  return partes.every((p) => p !== '' && p !== '.' && p !== '..');
}

function juntarBytes(partes: readonly Uint8Array[]): Uint8Array {
  const total = partes.reduce((s, p) => s + p.length, 0);
  const saida = new Uint8Array(total);
  let pos = 0;
  for (const p of partes) {
    saida.set(p, pos);
    pos += p.length;
  }
  return saida;
}

async function inflarDeflateRaw(dados: Uint8Array, limite: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Este ambiente não possui descompressor DEFLATE nativo.');
  }
  const copia = new Uint8Array(dados.byteLength);
  copia.set(dados);
  const fluxo = new Blob([copia]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const leitor = fluxo.getReader();
  const pedacos: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await leitor.read();
      if (done) break;
      total += value.length;
      if (total > limite) throw new Error('Arquivo ZIP expandido passou do limite de segurança.');
      pedacos.push(value);
    }
    return juntarBytes(pedacos);
  } finally {
    leitor.releaseLock();
  }
}

export interface EntradaZip {
  caminho: string;
  bytes: Uint8Array;
}

export async function lerZipDoTreinamento(bytes: Uint8Array): Promise<EntradaZip[]> {
  if (bytes.length < 22 || bytes.length > LIMITES_DO_ESTUDIO.arquivoZipBytes) {
    throw new Error('Arquivo ZIP vazio ou acima de 4 MB.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let pos = bytes.length - 22; pos >= Math.max(0, bytes.length - 65557); pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50 && pos + 22 + view.getUint16(pos + 20, true) === bytes.length) {
      eocd = pos;
      break;
    }
  }
  if (eocd < 0 || view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0) {
    throw new Error('Arquivo ZIP inválido ou dividido em partes.');
  }

  const totalEntradas = view.getUint16(eocd + 10, true);
  const cdTamanho = view.getUint32(eocd + 12, true);
  const cdInicio = view.getUint32(eocd + 16, true);
  if (totalEntradas < 1 || totalEntradas > LIMITES_DO_ESTUDIO.entradasZip || totalEntradas !== view.getUint16(eocd + 8, true) || cdInicio + cdTamanho !== eocd) {
    throw new Error('Estrutura interna do arquivo ZIP inválida.');
  }

  let cursor = cdInicio;
  let somaExpandida = 0;
  const saida: EntradaZip[] = [];
  const vistos = new Set<string>();

  for (let i = 0; i < totalEntradas; i += 1) {
    if (cursor + 46 > eocd || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('Cabeçalho do arquivo ZIP inválido.');
    }
    const flags = view.getUint16(cursor + 8, true);
    const metodo = view.getUint16(cursor + 10, true);
    const crcEsperado = view.getUint32(cursor + 16, true);
    const comprimido = view.getUint32(cursor + 20, true);
    const original = view.getUint32(cursor + 24, true);
    const tamNome = view.getUint16(cursor + 28, true);
    const tamExtra = view.getUint16(cursor + 30, true);
    const tamCom = view.getUint16(cursor + 32, true);
    const disco = view.getUint16(cursor + 34, true);
    const attr = view.getUint32(cursor + 38, true);
    const localPos = view.getUint32(cursor + 42, true);

    if (
      cursor + 46 + tamNome + tamExtra + tamCom > eocd ||
      disco !== 0 ||
      (flags & ~0x808) !== 0 ||
      (metodo !== 0 && metodo !== 8) ||
      original > LIMITES_DO_ESTUDIO.entradaZipBytes ||
      (somaExpandida += original) > LIMITES_DO_ESTUDIO.expandidoZipBytes ||
      original > Math.max(1024, comprimido * 500) ||
      ((attr >>> 16) & 0xf000) === 0xa000
    ) {
      throw new Error('ZIP com compactação, link simbólico ou tamanho fora do limite permitido.');
    }

    const nomeBruto = dec.decode(bytes.subarray(cursor + 46, cursor + 46 + tamNome));
    cursor += 46 + tamNome + tamExtra + tamCom;

    // Ignora metadados de macOS (__MACOSX) ou pastas.
    const ehPasta = nomeBruto.endsWith('/');
    const caminho = ehPasta ? nomeBruto.slice(0, -1) : nomeBruto;
    if (!caminho) continue;
    if (!caminhoSeguroNoZip(caminho)) throw new Error(`Caminho inseguro dentro do ZIP: ${caminho.slice(0, 60)}.`);
    if (vistos.has(caminho)) throw new Error(`Arquivo duplicado dentro do ZIP: ${caminho.slice(0, 60)}.`);
    vistos.add(caminho);

    if (localPos + 30 > cdInicio || view.getUint32(localPos, true) !== 0x04034b50) {
      throw new Error('Entrada local inválida dentro do ZIP.');
    }
    const localExtra = view.getUint16(localPos + 28, true);
    const localNomeTam = view.getUint16(localPos + 26, true);
    const inicioDados = localPos + 30 + localNomeTam + localExtra;
    const fimDados = inicioDados + comprimido;
    if (inicioDados > cdInicio ||
        view.getUint16(localPos + 6, true) !== flags ||
        view.getUint16(localPos + 8, true) !== metodo ||
        dec.decode(bytes.subarray(localPos + 30, localPos + 30 + localNomeTam)) !== nomeBruto) {
      throw new Error('Cabeçalhos divergentes dentro do ZIP.');
    }
    if (fimDados > cdInicio) throw new Error('Entrada ZIP fora dos limites do arquivo.');

    if (ehPasta) continue;
    const bruto = bytes.subarray(inicioDados, fimDados);
    const extraido = metodo === 0 ? new Uint8Array(bruto) : await inflarDeflateRaw(bruto, Math.max(1, original + 64));
    if (extraido.length !== original || crc32(extraido) !== crcEsperado) {
      throw new Error(`Arquivo corrompido dentro do ZIP: ${caminho.slice(0, 60)}.`);
    }
    if (caminho.startsWith('__MACOSX/')) continue;
    saida.push({ caminho, bytes: extraido });
  }

  return saida;
}

export function gerarZipDoTreinamento(entradas: ReadonlyArray<{ caminho: string; conteudo: string | Uint8Array }>): Uint8Array {
  if (entradas.length === 0 || entradas.length > LIMITES_DO_ESTUDIO.entradasZip) {
    throw new Error('Quantidade de arquivos inválida para gerar backup.');
  }
  const locais: Uint8Array[] = [];
  const centrais: Uint8Array[] = [];
  const vistos = new Set<string>();
  let offset = 0;
  let total = 0;

  for (const entrada of entradas) {
    if (!caminhoSeguroNoZip(entrada.caminho) || vistos.has(entrada.caminho)) {
      throw new Error(`Caminho inválido ou duplicado no backup: ${entrada.caminho}`);
    }
    vistos.add(entrada.caminho);
    const nome = enc.encode(entrada.caminho);
    const dados = typeof entrada.conteudo === 'string' ? enc.encode(entrada.conteudo) : entrada.conteudo;
    if (nome.length > 65535) throw new Error('Nome de arquivo excede o limite do ZIP.');
    if (dados.length > LIMITES_DO_ESTUDIO.entradaZipBytes) throw new Error('Arquivo do backup excede o limite de 2 MB por entrada.');
    total += dados.length;
    if (total > LIMITES_DO_ESTUDIO.expandidoZipBytes) throw new Error('Backup excede o limite de 8 MB.');

    const sum = crc32(dados);
    const cabLocal = new Uint8Array(30 + nome.length);
    const vl = new DataView(cabLocal.buffer);
    vl.setUint32(0, 0x04034b50, true);
    vl.setUint16(4, 20, true);
    vl.setUint16(6, 0x0800, true);
    vl.setUint32(14, sum, true);
    vl.setUint32(18, dados.length, true);
    vl.setUint32(22, dados.length, true);
    vl.setUint16(26, nome.length, true);
    cabLocal.set(nome, 30);

    const cabCentral = new Uint8Array(46 + nome.length);
    const vc = new DataView(cabCentral.buffer);
    vc.setUint32(0, 0x02014b50, true);
    vc.setUint16(4, 20, true);
    vc.setUint16(6, 20, true);
    vc.setUint16(8, 0x0800, true);
    vc.setUint32(16, sum, true);
    vc.setUint32(20, dados.length, true);
    vc.setUint32(24, dados.length, true);
    vc.setUint16(28, nome.length, true);
    vc.setUint32(42, offset, true);
    cabCentral.set(nome, 46);

    locais.push(cabLocal, dados);
    centrais.push(cabCentral);
    offset += cabLocal.length + dados.length;
  }

  const cdTamanho = centrais.reduce((n, c) => n + c.length, 0);
  const fim = new Uint8Array(22);
  const vf = new DataView(fim.buffer);
  vf.setUint32(0, 0x06054b50, true);
  vf.setUint16(8, entradas.length, true);
  vf.setUint16(10, entradas.length, true);
  vf.setUint32(12, cdTamanho, true);
  vf.setUint32(16, offset, true);

  const resultado = juntarBytes([...locais, ...centrais, fim]);
  if (resultado.length > LIMITES_DO_ESTUDIO.arquivoZipBytes) {
    throw new Error('Arquivo de backup excede 4 MB.');
  }
  return resultado;
}
