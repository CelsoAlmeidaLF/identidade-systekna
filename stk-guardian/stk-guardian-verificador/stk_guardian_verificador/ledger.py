"""Full ledger verification (contract sections 3 and 5), reading one line at a time."""

from __future__ import annotations

import hashlib
import os
from collections.abc import Iterator

from . import codec, formats, keys
from .points import list_points
from .report import INVALID, NOT_VERIFIABLE, VALID, Invalid, Report, Unverifiable

MAX_LINE_BYTES = 64 * 1024
LEDGER_NAME = "ledger-v2.jsonl"
HISTORY_NAME = os.path.join("historico", "guardian-ledger-v1.jsonl")
MAX_CHECKPOINT_BYTES = 16 * 1024


class Divergence(Invalid):
    def __init__(self, sequence: int, code: str, message: str) -> None:
        super().__init__(code, message)
        self.sequence = sequence


def _lines(path: str) -> Iterator[tuple[int, object]]:
    """Yield (position, parsed document), never holding more than one line."""
    with codec.open_regular(path) as handle:
        position = 0
        while line := handle.readline(MAX_LINE_BYTES + 1):
            position += 1
            try:
                if len(line) > MAX_LINE_BYTES:
                    raise Invalid("line_too_long", f"linha maior que {MAX_LINE_BYTES} bytes")
                if not line.endswith(b"\n"):
                    raise Invalid("truncated_line", "última linha incompleta (sem fim de linha)")
                if b"\r" in line:
                    raise Invalid("format", "fim de linha deve ser apenas \\n")
                document = codec.parse_json(line[:-1])
            except Invalid as error:
                raise Divergence(position, error.code, error.message) from error
            yield position, document


def _check_record(seal: formats.Seal, position: int, head: str, keyring: keys.Keyring) -> None:
    payload = seal.payload
    if payload["ledger_id"] != keyring.ledger_id:
        raise Invalid("ledger_id_mismatch", "ledger_id diferente do chaveiro")
    if payload["ledger_sequence"] != position:
        raise Invalid("sequence_mismatch", f"esperada a sequência {position}, encontrada {payload['ledger_sequence']}")
    if payload["previous_ledger_hash"] != head:
        raise Invalid("chain_broken", "previous_ledger_hash não é o hash do registro anterior")
    message = seal.canonical
    if codec.sha256_hex(message) != seal.record_hash:
        raise Invalid("record_hash_mismatch", "record_hash não corresponde ao conteúdo")
    index = keyring.index_of(payload["key_id"])
    if index is None:
        raise Invalid("unknown_key", "registro assinado por chave que não está no chaveiro")
    if keyring.index_for_sequence(position) != index:
        raise Invalid("key_out_of_range", "a chave do registro não era a vigente nesta sequência")
    if not keys.signature_matches(keyring.entries[index].public_key, seal.signature, message):
        raise Invalid("bad_signature", "assinatura inválida")


def _walk_v2(path: str, keyring: keys.Keyring, wanted: set[int]) -> tuple[int, str, dict[int, str]]:
    head = codec.ZERO_HASH
    count = 0
    nonces: set[bytes] = set()
    protocols: set[str] = set()
    seen = {0: codec.ZERO_HASH}
    for position, document in _lines(path):
        try:
            seal = formats.parse_seal(document)
            _check_record(seal, position, head, keyring)
            nonce = hashlib.sha256(seal.payload["nonce"].encode("ascii")).digest()
            if nonce in nonces:
                raise Invalid("duplicate_nonce", "nonce repetido")
            if seal.payload["protocol_id"] in protocols:
                raise Invalid("duplicate_protocol_id", "protocol_id repetido")
        except Invalid as error:
            raise Divergence(position, error.code, error.message) from error
        nonces.add(nonce)
        protocols.add(seal.payload["protocol_id"])
        head, count = seal.record_hash, position
        if position in wanted:
            seen[position] = head
    return count, head, seen


def verify_history(path: str, public_key_path: str | None = None) -> tuple[int, bool]:
    """Check v1 hashes and chain. Returns (records, signatures_verified)."""
    public_key = keys.load_public_key_file(public_key_path) if public_key_path else None
    head = codec.ZERO_HASH
    count = 0
    nonces: set[str] = set()
    for position, document in _lines(path):
        try:
            seal = formats.parse_line_v1(document)
            if seal.payload["ledger_sequence"] != position:
                raise Invalid("sequence_mismatch", f"esperada a sequência {position}")
            if seal.payload["previous_ledger_hash"] != head:
                raise Invalid("chain_broken", "previous_ledger_hash não é o hash do registro anterior")
            message = codec.v1_bytes(seal.payload)
            if codec.sha256_hex(message) != seal.record_hash:
                raise Invalid("record_hash_mismatch", "record_hash não corresponde ao conteúdo")
            if seal.payload["nonce"] in nonces:
                raise Invalid("duplicate_nonce", "nonce repetido")
            if public_key and not keys.signature_matches(public_key, seal.signature, message):
                raise Invalid("bad_signature", "a assinatura não confere com a chave informada")
        except Invalid as error:
            raise Divergence(position, error.code, f"histórico v1: {error.message}") from error
        nonces.add(seal.payload["nonce"])
        head, count = seal.record_hash, position
    return count, public_key is not None


def _load_checkpoints(source: str, keyring: keys.Keyring) -> list[formats.Checkpoint]:
    """One checkpoint file, or every point stored by 'buscar-ponto' in a folder."""
    paths = list_points(source) if os.path.isdir(source) else [source]
    if not paths:
        raise Unverifiable("no_checkpoint", "a pasta de --checkpoint não tem pontos guardados")
    found = []
    for path in paths:
        try:
            found.append(formats.parse_checkpoint(codec.read_small_file(path, MAX_CHECKPOINT_BYTES), keyring))
        except Invalid as error:
            name = codec.shown(os.path.basename(path))
            raise Invalid(error.code, f"ponto de controle {name}: {error.message}") from error
    return sorted(found, key=lambda point: point.sequence)


def _compare(points: list[formats.Checkpoint], count: int, seen: dict[int, str]) -> str:
    for point in points:
        if point.sequence > count:
            raise Divergence(
                count + 1, "ledger_truncated",
                f"o livro tem {count} registros, mas há um ponto assinado na sequência {point.sequence}",
            )
        if seen[point.sequence] != point.record_hash:
            raise Divergence(
                max(point.sequence, 1), "checkpoint_mismatch",
                f"o registro {point.sequence} não é o que consta no ponto assinado (livro reescrito)",
            )
    return "match" if points[-1].sequence == count else "behind"


def verify_ledger(
    source: str,
    keyring_path: str | None = None,
    checkpoint_path: str | None = None,
    public_key_path: str | None = None,
    first_key_id: str | None = None,
) -> Report:
    warnings: list[str] = []
    details: dict[str, object] = {
        "records": 0, "first_divergent_sequence": None,
        "checkpoint_status": "not_configured", "checkpoint_sequence": None,
    }
    try:
        if os.path.isdir(source):
            ledger_path = os.path.join(source, LEDGER_NAME)
            history_path = os.path.join(source, HISTORY_NAME)
            history_path = history_path if os.path.exists(history_path) else None
        elif checkpoint_path is None and _is_v1_file(source):
            ledger_path, history_path = None, source
        else:
            ledger_path, history_path = source, None

        history = None
        if history_path is not None:
            history = _history_section(history_path, public_key_path, details, warnings)
        if ledger_path is None:
            return _history_only(history, details, warnings)

        if keyring_path is None:
            raise Unverifiable("keyring_required", "o livro v2 exige --chaveiro")
        keyring = keys.load_keyring(keyring_path)
        keys.check_first_key(keyring, first_key_id, warnings)
        points = _load_checkpoints(checkpoint_path, keyring) if checkpoint_path else []
        if points:
            details["checkpoint_sequence"] = points[-1].sequence

        if not os.path.exists(ledger_path):
            if points and points[-1].sequence > 0:
                raise Divergence(1, "ledger_truncated", "o arquivo do livro não existe, mas há ponto assinado com registros")
            raise Unverifiable("ledger_missing", "arquivo do livro não encontrado")

        count, head, seen = _walk_v2(ledger_path, keyring, {point.sequence for point in points})
        details.update(records=count, head_hash=head)
        if points:
            details["checkpoint_status"] = _compare(points, count, seen)
        else:
            details["checkpoint_status"] = "missing"
            warnings.append("Sem --checkpoint: um corte no final do livro ou uma reescrita completa NÃO são detectados.")
            if count == 0:
                raise Unverifiable(
                    "empty_without_checkpoint",
                    "livro vazio e sem ponto de controle: não há como distinguir de um livro apagado",
                )
        if details["checkpoint_status"] == "behind":
            warnings.append("O ponto de controle está atrás: os registros depois dele não estão ancorados fora.")
        return Report(VALID, f"Livro íntegro: {count} registro(s) v2 conferido(s).", None, {}, details, warnings)
    except Divergence as error:
        details["first_divergent_sequence"] = error.sequence
        if error.code in ("ledger_truncated", "checkpoint_mismatch"):
            details["checkpoint_status"] = "mismatch"
        message = f"Divergência no registro {error.sequence}: {error.message}"
        return Report(INVALID, message, error.code, {}, details, warnings)
    except (Invalid, Unverifiable) as error:
        return Report(error.result, error.message, error.code, {}, details, warnings)


def _is_v1_file(path: str) -> bool:
    with codec.open_regular(path) as handle:
        first = handle.readline(MAX_LINE_BYTES + 1)
    try:
        document = codec.parse_json(first)
    except Invalid:
        return False
    return isinstance(document, dict) and "seal" in document


def _history_section(path: str, public_key_path: str | None, details: dict, warnings: list[str]) -> bool:
    count, signed = verify_history(path, public_key_path)
    details["history_v1"] = {
        "records": count, "record_hash_ok": True, "chain_ok": True,
        "signature": "valid" if signed else "not_verifiable",
    }
    if signed:
        warnings.append("Assinaturas v1 conferidas com a chave informada por você.")
    else:
        warnings.append(f"Histórico v1: {count} registro(s) com hash e encadeamento corretos; assinatura NÃO VERIFICÁVEL.")
    return signed and count > 0


def _history_only(signed: bool | None, details: dict, warnings: list[str]) -> Report:
    if signed is None:
        raise Unverifiable("ledger_missing", "nenhum livro encontrado")
    records = details["history_v1"]["records"]
    details["records"] = records
    warnings.append("O histórico v1 não tem ponto de controle: corte no final não é detectado.")
    if signed:
        return Report(VALID, f"Histórico v1 íntegro: {records} registro(s).", None, {}, details, warnings)
    return Report(
        NOT_VERIFIABLE, f"Histórico v1 com {records} registro(s): sem assinatura verificável.",
        "v1_no_public_key", {}, details, warnings,
    )
