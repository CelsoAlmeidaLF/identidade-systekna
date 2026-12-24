/* ================= stk-carteira :: Camada de Domínio :: Entidades e Value Objects ================= */

/**
 * Value Object que representa uma anotação cifrada armazenada no Cofre da Carteira.
 */
class AnotacaoCofre {
  constructor(identificador, titulo, texto, dataCriacao, dataAtualizacao) {
    this.Identificador = String(identificador || '');
    this.Titulo = String(titulo || '').trim();
    this.Texto = String(texto || '').replace(/\s+$/, '');
    this.DataCriacao = Number(dataCriacao) || Date.now();
    this.DataAtualizacao = Number(dataAtualizacao) || this.DataCriacao;
  }

  ObterResumoPrimeiraLinha() {
    const primeiraLinha = this.Texto.split('\n')[0] || '';
    return primeiraLinha.slice(0, 70) || 'Sem texto';
  }

  ParaRegistroPersistencia() {
    return {
      type: 'cofre',
      kind: 'anotacao',
      titulo: this.Titulo,
      campos: { texto: this.Texto },
      created: this.DataCriacao,
      updated: this.DataAtualizacao
    };
  }

  static CriarDeRegistro(registro) {
    const dados = (registro && registro.data) || {};
    const campos = dados.campos || {};
    return new AnotacaoCofre(
      registro && registro.rec ? registro.rec.id : '',
      dados.titulo || '',
      campos.texto || '',
      dados.created,
      dados.updated
    );
  }
}

/**
 * Entidade de Domínio: Identidade e Perfil do Titular.
 * Encapsula a normalização de registros legados (v0.17.0) e regras de descrição de perfil.
 */
class IdentidadePerfil {
  static PerfisDisponiveis = Object.freeze({
    identidade: 'Identidade',
    profissional: 'Profissional',
    personalizada: 'Personalizada'
  });

  constructor(numero, identidadeCriptografica, nome, perfil, rotulo) {
    this.Numero = Number(numero) || 0;
    this.IdentidadeCriptografica = identidadeCriptografica;
    this.Nome = String(nome || '');
    this.Perfil = String(perfil || 'identidade');
    this.Rotulo = String(rotulo || '');
  }

  ObterDescricaoPerfil() {
    if (this.Perfil === 'personalizada') {
      return `Personalizada: ${this.Rotulo}`;
    }
    return IdentidadePerfil.PerfisDisponiveis[this.Perfil] || 'Identidade';
  }

  static NormalizarDadosLegado(dados, numero, nomeAprovacao) {
    const nomeFinal =
      (dados && dados.nome) ||
      (dados && dados.pedido && dados.pedido.nome) ||
      nomeAprovacao ||
      '';

    if (dados && dados.perfil) {
      return {
        Nome: nomeFinal,
        Perfil: dados.perfil,
        Rotulo: dados.rotulo || ''
      };
    }

    const apelidoLegado = (dados && dados.apelido) || '';
    if (numero === 0 || apelidoLegado === 'Pessoal') {
      return { Nome: nomeFinal, Perfil: 'identidade', Rotulo: '' };
    }
    if (apelidoLegado === 'Profissional') {
      return { Nome: nomeFinal, Perfil: 'profissional', Rotulo: '' };
    }
    return { Nome: nomeFinal, Perfil: 'personalizada', Rotulo: apelidoLegado };
  }
}

/**
 * Política de Domínio (Strategy Pattern) para retenção e limpeza de itens na Carteira.
 */
class PoliticaRetencaoCarteira {
  static TiposMantidos = Object.freeze(['cred', 'perfil', 'acesso', 'cofre']);
  static TiposRemovidos = Object.freeze(['cartao']);

  static DeveRemover(dadosItem) {
    return Boolean(dadosItem) && PoliticaRetencaoCarteira.TiposRemovidos.includes(dadosItem.type);
  }

  static DeveManter(dadosItem) {
    return Boolean(dadosItem) && PoliticaRetencaoCarteira.TiposMantidos.includes(dadosItem.type);
  }
}
