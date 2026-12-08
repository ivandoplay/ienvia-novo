export type ModoDeContextoDoCerebro = 'inteligente' | 'completo';

export interface MensagemAprovada {
  id: string;
  titulo: string;
  categoria: string;
  texto: string;
  ativa: boolean;
}

export interface SkillOperacional {
  id: string;
  nome: string;
  quando: string;
  exemploDeResposta: string;
  conteudoMd: string;
  ativa: boolean;
}

export interface SkillDeHumanizacao {
  id: string;
  nome: string;
  gatilho: string;
  objetivo: string;
  evitar: string;
  respostaRuim: string;
  respostaMelhor: string;
  conteudoMd: string;
  ativa: boolean;
}

export interface ObjecaoDeAtendimento {
  id: string;
  padraoDeEntrada: string;
  natureza: string;
  skillId: string;
  estrategiaDeResposta: string;
  evitar: string;
  ativa: boolean;
}

export interface PersonaDoCerebro {
  id: string;
  nome: string;
  sinais: string;
  conteudoMd: string;
}

export interface ParBomRuim {
  id: string;
  titulo: string;
  contexto: string;
  naoUsar: string;
  melhorResposta: string;
  licao: string;
}

export interface RespostaDeReferencia {
  id: string;
  titulo: string;
  quando: string;
  exemploEntrada: string;
  skillId: string;
  cuidado: string;
  comportamento: string;
}

export interface CerebroCompleto {
  id: string;
  nome: string;
  versao: string;
  importadoEm: string | null;
  modoDeContexto: ModoDeContextoDoCerebro;
  playbookCentral: string;
  regrasCanonicas: string;
  fatosDoNegocio: Record<string, unknown>;
  filtrosDeVoz: string[];
  personas: PersonaDoCerebro[];
  paresBomRuim: ParBomRuim[];
  respostasDeReferencia: RespostaDeReferencia[];
}

export interface DadosDoEstudio {
  mensagensAprovadas: MensagemAprovada[];
  habilidadesOperacionais: SkillOperacional[];
  habilidadesDeHumanizacao: SkillDeHumanizacao[];
  objecoes: ObjecaoDeAtendimento[];
  cerebroCompleto: CerebroCompleto | null;
}
