'use strict';
/* Chamadas à API (mesma origem). O token CSRF fica só em memória. */
window.Guardian = (function () {
  var csrf = null;

  function ApiError(status, code, message, retryAfter) {
    this.status = status; this.code = code; this.message = message; this.retryAfter = retryAfter;
    this.network = status === 0;
  }

  async function request(method, path, options) {
    var o = options || {};
    var headers = { Accept: 'application/json' };
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf;
    var abort = new AbortController();
    var timer = setTimeout(function () { abort.abort(); }, o.timeout || 12000);
    var res, data = null;
    try {
      res = await fetch(path, {
        method: method, headers: headers, signal: abort.signal, cache: 'no-store', redirect: 'error',
        credentials: o.anonymous ? 'omit' : 'same-origin',
        body: o.body === undefined ? undefined : JSON.stringify(o.body)
      });
      var text = await res.text();
      if (text) { try { data = JSON.parse(text); } catch (e) { data = null; } }
    } catch (e) {
      throw new ApiError(0, 'network', 'Sem resposta do serviço.');
    } finally {
      clearTimeout(timer);
    }
    /* Saúde responde 503 com corpo válido quando o serviço está no ar mas não pronto. */
    if (o.anonymous && data && typeof data.status === 'string') return data;
    if (!res.ok) {
      var err = data && data.error;
      if (!err && res.status >= 502 && res.status <= 504) throw new ApiError(0, 'network', 'Sem resposta do serviço.');
      throw new ApiError(res.status, err && err.code, err && typeof err.message === 'string' ? err.message : null, res.headers.get('Retry-After'));
    }
    if (res.status !== 204 && data === null) throw new ApiError(res.status, 'bad_response', 'Resposta do serviço em formato inesperado.');
    return data;
  }

  return {
    ApiError: ApiError,
    request: request,
    setCsrf: function (value) { csrf = value; }
  };
})();
