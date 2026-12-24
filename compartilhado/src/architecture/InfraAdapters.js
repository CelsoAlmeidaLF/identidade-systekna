/* ================= Infrastructure Layer: Adapters (Adapter & Repository Patterns) ================= */
/**
 * Adapter de Persistência Local Cifrada (IndexedDB + AES-256-GCM via seal/unseal).
 */
class IndexedDbVaultRepository extends IRepositorioEstado {
  constructor(dbAdapter, cryptoService, getVaultKey) {
    super();
    this._db = dbAdapter;
    this._crypto = cryptoService;
    this._getVaultKey = getVaultKey;
  }

  async carregar(chave) {
    const registro = await this._db.get(chave);
    if (!registro) return null;
    if (Array.isArray(registro)) {
      const itens = [];
      for (const r of registro) {
        try {
          itens.push({ rec: r, data: await this._crypto.decifrar(this._getVaultKey(), r, r.id) });
        } catch {}
      }
      return itens;
    }
    return this._crypto.decifrar(this._getVaultKey(), registro, chave);
  }

  async salvar(chave, dados) {
    if (Array.isArray(dados)) {
      await this._db.set(chave, dados.map(i => i.rec));
      return;
    }
    const cifrado = await this._crypto.cifrar(this._getVaultKey(), dados, chave);
    await this._db.set(chave, cifrado);
  }
}

/**
 * Adapter de Criptografia WebCrypto sobre o núcleo compartilhado (nucleo.js / livro.js).
 */
class WebCryptoAdapter extends IServicoCriptografia {
  async cifrar(chave, dados, aad) { return seal(chave, dados, aad); }
  async decifrar(chave, registro, aad) { return unseal(chave, registro, aad); }
  async verificarLivro(livro, chaves) { return checkBook(livro, chaves); }
}

/**
 * Adapter de Transporte de Filas (Firestore via filas.js).
 */
class FirestoreFilaAdapter extends IFilaTransporte {
  iniciar(callbackSincronizacao) { iniciarFilas(callbackSincronizacao); }
  parar() { pararFilas(); }
}
