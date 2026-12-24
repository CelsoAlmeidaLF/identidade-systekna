"""Verification of a single seal, v1 or v2."""

from __future__ import annotations

from . import codec, formats, keys
from .report import INVALID, NOT_VERIFIABLE, VALID, Invalid, Report, Unverifiable

MAX_SEAL_BYTES = 64 * 1024
PRESENCE_WARNING = (
    "Um selo isolado prova a assinatura, NÃO a presença no livro. Para isso use o comando 'livro'."
)


def verify_seal(
    path: str,
    keyring_path: str | None = None,
    expected_key_id: str | None = None,
    envelope_path: str | None = None,
    public_key_path: str | None = None,
    first_key_id: str | None = None,
) -> Report:
    checks = dict.fromkeys(("format", "record_hash", "signature", "key", "envelope"), "not_checked")
    checks["in_ledger"] = "not_checked"
    warnings: list[str] = []
    try:
        document = codec.parse_json(codec.read_small_file(path, MAX_SEAL_BYTES))
        if isinstance(document, dict) and "payload" in document:
            report = _verify_v2(document, checks, warnings, keyring_path, expected_key_id, first_key_id)
        else:
            report = _verify_v1(document, checks, warnings, public_key_path, expected_key_id)
        if envelope_path is not None:
            _check_envelope(report, envelope_path, checks)
    except (Invalid, Unverifiable) as error:
        if checks["format"] == "not_checked" and error.result == INVALID:
            checks["format"] = "fail"
        report = Report(error.result, error.message, error.code, checks)
    report.warnings = warnings + [PRESENCE_WARNING]
    return report


def _fail(checks: dict, name: str, code: str, message: str) -> Invalid:
    checks[name] = "fail"
    return Invalid(code, message)


def _verify_v2(document, checks, warnings, keyring_path, expected_key_id, first_key_id) -> Report:
    seal = formats.parse_seal(document)
    checks["format"] = "pass"
    payload = seal.payload
    if codec.sha256_hex(seal.canonical) != seal.record_hash:
        raise _fail(checks, "record_hash", "record_hash_mismatch", "o record_hash não corresponde ao conteúdo do selo")
    checks["record_hash"] = "pass"

    if keyring_path is None:
        raise Unverifiable("keyring_required", "selo v2 exige --chaveiro para conferir a assinatura")
    try:
        keyring = keys.load_keyring(keyring_path)
        keys.check_first_key(keyring, first_key_id, warnings)
    except Invalid:
        checks["key"] = "fail"
        raise
    if expected_key_id is not None and payload["key_id"] != expected_key_id:
        raise _fail(checks, "key", "unexpected_key", "o selo foi assinado por chave diferente da esperada (--key-id)")
    if payload["ledger_id"] != keyring.ledger_id:
        raise _fail(checks, "key", "ledger_id_mismatch", "o selo é de outro livro (ledger_id diferente do chaveiro)")
    index = keyring.index_of(payload["key_id"])
    if index is None:
        raise Unverifiable("unknown_key", "a chave do selo não está no chaveiro (chaveiro antigo ou chave estranha)")
    if keyring.index_for_sequence(payload["ledger_sequence"]) != index:
        raise _fail(checks, "key", "key_out_of_range", "a chave não era a vigente na sequência deste selo")
    checks["key"] = "pass"

    if not keys.signature_matches(keyring.entries[index].public_key, seal.signature, seal.canonical):
        raise _fail(checks, "signature", "bad_signature", "assinatura inválida")
    checks["signature"] = "pass"
    details = {name: payload[name] for name in ("protocol_id", "ledger_sequence", "issued_at_utc", "origin", "key_id", "envelope_sha256")}
    return Report(VALID, "Selo v2 válido: conteúdo íntegro e assinatura confere.", None, checks, details)


def _unwrap_v1(document: object) -> formats.SealV1:
    # accepts the bare seal, a v1 ledger line or the admin answer {"legacy":true,"record":...}
    if isinstance(document, dict) and document.get("legacy") is True:
        document = codec.require_keys(document, {"legacy", "record"}, "resposta legada")["record"]
    if isinstance(document, dict) and "seal" in document:
        return formats.parse_line_v1(document)
    return formats.parse_seal_v1(document)


def _verify_v1(document, checks, warnings, public_key_path, expected_key_id) -> Report:
    seal = _unwrap_v1(document)
    checks["format"] = "pass"
    message = codec.v1_bytes(seal.payload)
    if codec.sha256_hex(message) != seal.record_hash:
        raise _fail(checks, "record_hash", "record_hash_mismatch", "o record_hash não corresponde ao conteúdo do selo")
    checks["record_hash"] = "pass"
    details = {name: seal.payload[name] for name in ("protocol_id", "ledger_sequence", "issued_at_utc", "envelope_sha256")}

    if public_key_path is None:
        return Report(
            NOT_VERIFIABLE,
            "Selo v1 NÃO VERIFICÁVEL: o hash confere, mas sem a chave pública a assinatura não pode ser conferida.",
            "v1_no_public_key", checks, details,
        )
    public_key = keys.load_public_key_file(public_key_path)
    if expected_key_id is not None and keys.key_id_of(public_key) != expected_key_id:
        raise _fail(checks, "key", "unexpected_key", "a chave de --chave-publica não é a de --key-id")
    if not keys.signature_matches(public_key, seal.signature, message):
        raise _fail(checks, "signature", "bad_signature", "a assinatura não confere com a chave informada")
    checks["signature"] = checks["key"] = "pass"
    warnings.append("A chave do selo v1 foi informada por você; a ferramenta não confirma de quem ela é.")
    return Report(VALID, "Selo v1 válido para a chave pública informada.", None, checks, details)


def _check_envelope(report: Report, envelope_path: str, checks: dict) -> None:
    if report.result == INVALID:
        return
    if codec.file_sha256(envelope_path) != report.details["envelope_sha256"]:
        raise _fail(checks, "envelope", "envelope_mismatch", "o arquivo informado em --envelope não é o que foi selado")
    checks["envelope"] = "pass"
