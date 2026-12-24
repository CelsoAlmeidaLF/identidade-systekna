"""'buscar-ponto': fetch the signed checkpoint from outside the server and keep it."""

from __future__ import annotations

import fcntl
import http.client
import os
import socket
import ssl
import threading
from urllib.parse import urlsplit

from . import codec, formats, keys, points
from .report import VALID, Invalid, Report, Unverifiable

CHECKPOINT_PATH = "/api/v2/guardian/ledger/checkpoint"
METADATA_PATH = "/api/v2/guardian/metadata"
ANCHOR_NAME = "ancora.json"
MAX_CHECKPOINT_BYTES = 16 * 1024
MAX_METADATA_BYTES = 256 * 1024
DEFAULT_TIMEOUT = 15.0
_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


class Server:
    """Minimal GET client: no redirects, no proxies, bounded size and total time."""

    def __init__(self, url: str, timeout: float) -> None:
        try:
            parts = urlsplit(url)
            port = parts.port
        except ValueError as error:
            raise Unverifiable("bad_url", "URL inválida") from error
        if parts.scheme not in ("https", "http") or not parts.hostname:
            raise Unverifiable("bad_url", "use uma URL https://servidor")
        if parts.username or parts.password or parts.query or parts.fragment:
            raise Unverifiable("bad_url", "a URL não pode ter usuário, senha, consulta ou fragmento")
        if parts.scheme == "http" and parts.hostname not in _LOCAL_HOSTS:
            raise Unverifiable("insecure_url", "HTTP só é aceito para localhost; use HTTPS")
        self._secure = parts.scheme == "https"
        self._host, self._port = parts.hostname, port
        self._prefix = parts.path.rstrip("/")
        self._timeout = timeout

    def get(self, path: str, limit: int) -> bytes:
        if self._secure:
            connection: http.client.HTTPConnection = http.client.HTTPSConnection(
                self._host, self._port, timeout=self._timeout, context=ssl.create_default_context()
            )
        else:
            connection = http.client.HTTPConnection(self._host, self._port, timeout=self._timeout)
        expired = threading.Event()
        # kept apart: http.client drops connection.sock while the body is still being read
        sock: socket.socket | None = None

        def abort() -> None:
            expired.set()
            if sock is not None:
                try:
                    sock.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass  # already closed by the other side; the timeout is still reported

        watchdog = threading.Timer(self._timeout, abort)
        watchdog.daemon = True
        watchdog.start()
        try:
            connection.connect()
            sock = connection.sock
            connection.request("GET", self._prefix + path, headers={"Accept": "application/json"})
            response = connection.getresponse()
            if response.status != 200:
                raise Unverifiable("http_status", f"o servidor respondeu {response.status} (redirecionamentos não são seguidos)")
            body = response.read(limit + 1)
        except (OSError, http.client.HTTPException, ValueError) as error:
            if expired.is_set():
                raise Unverifiable("timeout", "tempo limite esgotado") from error
            raise Unverifiable("network", f"falha de rede: {type(error).__name__}") from error
        finally:
            watchdog.cancel()
            connection.close()
        if expired.is_set():
            raise Unverifiable("timeout", "tempo limite esgotado")
        if len(body) > limit:
            raise Unverifiable("too_large", f"resposta maior que o limite de {limit} bytes")
        return body


def _keyring_from_server(server: Server) -> keys.Keyring:
    document = codec.parse_json(server.get(METADATA_PATH, MAX_METADATA_BYTES))
    if not isinstance(document, dict):
        raise Unverifiable("bad_metadata", "metadata do servidor em formato inesperado; use --chaveiro")
    listed = document.get("keys")
    if isinstance(listed, list):
        # the service may describe each key with extra public fields; only these are used
        listed = [
            {name: item[name] for name in keys.ENTRY_FIELDS if name in item} if isinstance(item, dict) else item
            for item in listed
        ]
    try:
        return keys.build_keyring(document.get("ledger_id"), listed)
    except Invalid as error:
        if error.code == "format":
            raise Unverifiable("bad_metadata", "metadata sem as chaves no formato do chaveiro; use --chaveiro") from error
        raise


def _read_anchor(folder: str) -> dict | None:
    path = os.path.join(folder, ANCHOR_NAME)
    if not os.path.lexists(path):
        return None
    try:
        document = codec.parse_json(codec.read_small_file(path, 4096))
        return codec.require_keys(document, {"ledger_id", "first_key_id"}, "âncora")
    except Invalid as error:
        raise Unverifiable("stored_data", f"âncora da pasta de destino corrompida: {error.message}") from error


def _stored_points(folder: str) -> list[tuple[dict, bytes]]:
    stored = []
    for path in points.list_points(folder):
        data = points.read_point(path)
        try:
            document = codec.parse_json(data)
            payload = document["payload"]
            if not (codec.is_integer(payload["sequence"]) and codec.is_hash(payload["record_hash"])):
                raise Invalid("format", "campos inválidos")
        except (Invalid, KeyError, TypeError) as error:
            name = codec.shown(os.path.basename(path))
            raise Unverifiable("stored_data", f"ponto já guardado está corrompido: {name}") from error
        stored.append((payload, data))
    return stored


def fetch_point(
    url: str,
    destination: str,
    keyring_path: str | None = None,
    first_key_id: str | None = None,
    timeout: float = DEFAULT_TIMEOUT,
) -> Report:
    warnings: list[str] = []
    details: dict[str, object] = {}
    try:
        server = Server(url, timeout)
        try:
            os.makedirs(destination, mode=0o700, exist_ok=True)
            lock = os.open(os.path.join(destination, ".lock"), os.O_CREAT | os.O_RDWR, 0o600)
        except OSError as error:
            raise Unverifiable("destination", f"não foi possível usar a pasta de destino: {error.strerror}") from error
        try:
            fcntl.flock(lock, fcntl.LOCK_EX)
            return _fetch_locked(server, destination, keyring_path, first_key_id, details, warnings)
        finally:
            os.close(lock)
    except (Invalid, Unverifiable) as error:
        return Report(error.result, f"Ponto NÃO guardado: {error.message}", error.code, {}, details, warnings)


def _fetch_locked(server, destination, keyring_path, first_key_id, details, warnings) -> Report:
    data = server.get(CHECKPOINT_PATH, MAX_CHECKPOINT_BYTES)
    keyring = keys.load_keyring(keyring_path) if keyring_path else _keyring_from_server(server)
    anchor = _read_anchor(destination)
    stored = _stored_points(destination)

    known_ledger = {anchor["ledger_id"]} if anchor else set()
    known_ledger.update(payload.get("ledger_id") for payload, _ in stored)
    if known_ledger and known_ledger != {keyring.ledger_id}:
        raise Invalid("ledger_id_changed", "o ledger_id mudou em relação aos pontos já guardados")

    if anchor and keyring.first_key_id != anchor["first_key_id"]:
        raise Invalid("first_key_changed", "a primeira chave mudou em relação à guardada na primeira busca")
    if first_key_id is None and anchor:
        warnings.append("Primeira chave igual à da primeira busca (confiança no primeiro uso, sem confirmação externa).")
    else:
        keys.check_first_key(keyring, first_key_id, warnings)

    point = formats.parse_checkpoint(data, keyring)
    details.update(sequence=point.sequence, record_hash=point.record_hash, ledger_id=point.ledger_id)

    highest = max((payload["sequence"] for payload, _ in stored), default=None)
    if highest is not None and point.sequence < highest:
        details["stored_sequence"] = highest
        raise Invalid("sequence_rollback", f"a sequência recuou de {highest} para {point.sequence}: o livro foi cortado ou restaurado")
    same = [(payload, raw) for payload, raw in stored if payload["sequence"] == point.sequence]
    if any(payload["record_hash"] != point.record_hash for payload, _ in same):
        raise Invalid("record_hash_changed", f"a sequência {point.sequence} agora tem outro hash: o livro foi reescrito")

    if anchor is None:
        anchor_text = f'{{"ledger_id":"{keyring.ledger_id}","first_key_id":"{keyring.first_key_id}"}}\n'
        points.write_new_file(destination, ANCHOR_NAME, anchor_text.encode("ascii"))
    if any(raw == data for _, raw in same):
        return Report(VALID, f"Ponto da sequência {point.sequence} já estava guardado; nada a fazer.", None, {}, details, warnings)
    try:
        details["file"] = points.store_point(destination, data, point.sequence, point.created_at_utc)
    except OSError as error:
        raise Unverifiable("destination", f"não foi possível gravar o ponto: {error.strerror}") from error
    return Report(VALID, f"Ponto guardado: sequência {point.sequence}.", None, {}, details, warnings)
