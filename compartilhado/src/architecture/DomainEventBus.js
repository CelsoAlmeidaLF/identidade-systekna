/* ================= Domain Layer: Padronização de Eventos (Observer Pattern) ================= */
/**
 * Evento de Domínio imutável seguindo padrão canônico Systekna.
 */
class DomainEvent {
  constructor(tipo, origem, payload = {}) {
    if (!tipo || typeof tipo !== 'string') throw new Error('DomainEvent exige tipo válido.');
    this.id = typeof rnd === 'function' ? b64u.enc(rnd(8)) : String(Date.now());
    this.tipo = tipo;
    this.origem = origem;
    this.payload = Object.freeze({ ...payload });
    this.ocorridoEmUtc = new Date().toISOString();
    Object.freeze(this);
  }
}

/**
 * Catálogo padronizado de eventos do ecossistema Identidade Soberana.
 */
const DOMAIN_EVENTS = Object.freeze({
  SESSAO_CARREGADA: 'sessao.carregada',
  SESSAO_BLOQUEADA: 'sessao.bloqueada',
  BACKUP_IMPORTADO: 'backup.importado',
  IDENTIDADE_DERIVADA: 'identidade.derivada',
  CREDENCIAL_EMITIDA: 'credencial.emitida',
  CREDENCIAL_REVOGADA: 'credencial.revogada',
  ATO_REGISTRADO: 'livro.ato_registrado',
  FILA_SINCRONIZADA: 'fila.sincronizada',
  CATALOGO_ATUALIZADO: 'servico.catalogo_atualizado',
  COFRE_ITEM_SALVO: 'cofre.item_salvo'
});

/**
 * Barramento de Eventos de Domínio (Observer / Pub-Sub Pattern).
 * Permite desacoplar regras de negócio de efeitos colaterais de UI e auditoria.
 */
class DomainEventBus {
  constructor() {
    this._assinantes = new Map();
    this._historico = [];
    this._limiteHistorico = 100;
  }

  /** @param {string} tipo @param {(evento: DomainEvent) => void} handler */
  assinar(tipo, handler) {
    if (typeof handler !== 'function') throw new Error('Handler de evento deve ser função.');
    if (!this._assinantes.has(tipo)) this._assinantes.set(tipo, new Set());
    this._assinantes.get(tipo).add(handler);
    return () => this.cancelar(tipo, handler);
  }

  cancelar(tipo, handler) {
    const grupo = this._assinantes.get(tipo);
    if (grupo) grupo.delete(handler);
  }

  /** @param {DomainEvent} evento */
  publicar(evento) {
    if (!(evento instanceof DomainEvent)) {
      throw new Error('Somente instâncias de DomainEvent podem ser publicadas.');
    }
    this._historico.push(evento);
    if (this._historico.length > this._limiteHistorico) this._historico.shift();

    const especificos = this._assinantes.get(evento.tipo) || [];
    const curingas = this._assinantes.get('*') || [];
    for (const fn of [...especificos, ...curingas]) {
      try { fn(evento); } catch (err) { console.error(`[EventBus:${evento.tipo}]`, err); }
    }
    return evento;
  }

  historico() {
    return Object.freeze([...this._historico]);
  }

  limpar() {
    this._historico.length = 0;
  }
}

const eventBus = new DomainEventBus();
