"""Shape of the v2 seal, the checkpoint and the v1 records (contract sections 2, 3 and 4)."""

from __future__ import annotations

import re
from dataclasses import dataclass

from . import codec
from .keys import Keyring, signature_matches
from .report import Invalid

SEAL_SCHEMA = "stk.vps-guardian.seal.v2"
SEAL_V1_SCHEMA = "stk.vps-guardian.seal.v1"
CHECKPOINT_SCHEMA = "stk.vps-guardian.checkpoint.v1"
ALGORITHM = "ECDSA-P256-SHA256"

_PROTOCOL = re.compile(r"VG-\d{8}-[0-9A-F]{32}", re.ASCII)
_KEY_ID = re.compile(r"p256-[0-9a-f]{64}")
_UUID = re.compile(r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}")
_NONCE = re.compile(r"[A-Za-z0-9_-]{16,128}")

_OPTIONAL = {"vc_sha256", "certificate_sha256", "client_did", "credential_id"}
_REQUIRED = {
    "schema", "ledger_id", "protocol_id", "guardian_service_id", "guardian_did", "algorithm",
    "key_id", "envelope_sha256", "origin", "issued_at_utc", "nonce", "ledger_sequence",
    "previous_ledger_hash",
}


def _matches(pattern: re.Pattern, value: object) -> bool:
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _check_fields(rules: dict[str, bool], what: str) -> None:
    wrong = [name for name, ok in rules.items() if not ok]
    if wrong:
        raise Invalid("format", f"{what}: valor inválido em {', '.join(wrong)}")


@dataclass(frozen=True)
class Seal:
    payload: dict
    record_hash: str
    signature: bytes

    @property
    def canonical(self) -> bytes:
        return codec.canonical_bytes(self.payload)


def parse_seal(document: object) -> Seal:
    outer = codec.require_keys(document, {"payload", "record_hash", "signature_b64"}, "selo")
    raw = codec.require_keys(outer["payload"], _REQUIRED, "payload do selo", _OPTIONAL)
    # absent optional fields are part of the signed form as null
    p = {**dict.fromkeys(_OPTIONAL), **raw}

    did = p["client_did"]
    operator = p["origin"] == "operator"
    _check_fields({
        "schema": p["schema"] == SEAL_SCHEMA,
        "ledger_id": _matches(_UUID, p["ledger_id"]),
        "protocol_id": _matches(_PROTOCOL, p["protocol_id"]),
        "guardian_service_id": codec.is_text(p["guardian_service_id"]),
        "guardian_did": codec.is_text(p["guardian_did"]),
        "algorithm": p["algorithm"] == ALGORITHM,
        "key_id": _matches(_KEY_ID, p["key_id"]),
        "envelope_sha256": codec.is_hash(p["envelope_sha256"]),
        "vc_sha256": p["vc_sha256"] is None or codec.is_hash(p["vc_sha256"]),
        "certificate_sha256": p["certificate_sha256"] is None or codec.is_hash(p["certificate_sha256"]),
        "origin": p["origin"] in ("client", "operator"),
        "client_did": did is None if operator else codec.is_text(did) and did.startswith("did:key:"),
        "credential_id": p["credential_id"] is None if operator else codec.is_text(p["credential_id"]),
        "issued_at_utc": codec.is_timestamp(p["issued_at_utc"]),
        "nonce": _matches(_NONCE, p["nonce"]),
        "ledger_sequence": codec.is_integer(p["ledger_sequence"], 1),
        "previous_ledger_hash": codec.is_hash(p["previous_ledger_hash"]),
        "record_hash": codec.is_hash(outer["record_hash"]),
    }, "selo")
    if p["ledger_sequence"] == 1 and p["previous_ledger_hash"] != codec.ZERO_HASH:
        raise Invalid("format", "o primeiro registro deve ter previous_ledger_hash com 64 zeros")
    return Seal(p, outer["record_hash"], codec.decode_base64(outer["signature_b64"], "signature_b64"))


@dataclass(frozen=True)
class Checkpoint:
    ledger_id: str
    sequence: int
    record_hash: str
    key_id: str
    created_at_utc: str


def parse_checkpoint(data: bytes, keyring: Keyring) -> Checkpoint:
    """Parse a signed checkpoint and verify it against the keyring."""
    outer = codec.require_keys(codec.parse_json(data), {"payload", "signature_b64"}, "ponto de controle")
    p = codec.require_keys(
        outer["payload"],
        {"schema", "ledger_id", "sequence", "record_hash", "key_id", "created_at_utc"},
        "payload do ponto de controle",
    )
    _check_fields({
        "schema": p["schema"] == CHECKPOINT_SCHEMA,
        "ledger_id": codec.is_text(p["ledger_id"]),
        "sequence": codec.is_integer(p["sequence"]),
        "record_hash": codec.is_hash(p["record_hash"]),
        "key_id": _matches(_KEY_ID, p["key_id"]),
        "created_at_utc": codec.is_timestamp(p["created_at_utc"]),
    }, "ponto de controle")
    if p["sequence"] == 0 and p["record_hash"] != codec.ZERO_HASH:
        raise Invalid("checkpoint_mismatch", "ponto de sequência 0 deve ter hash com 64 zeros")
    if p["ledger_id"] != keyring.ledger_id:
        raise Invalid("ledger_id_mismatch", "o ponto de controle é de outro livro (ledger_id diferente)")

    index = keyring.index_of(p["key_id"])
    if index is None:
        raise Invalid("unknown_key", "o ponto de controle usa uma chave que não está no chaveiro")
    # a newer key may sign an older head (rotation); a replaced key may not sign a newer one
    in_force = keyring.index_for_sequence(p["sequence"])
    if in_force is not None and index < in_force:
        raise Invalid("key_out_of_range", "o ponto de controle foi assinado por chave já substituída")
    signature = codec.decode_base64(outer["signature_b64"], "signature_b64")
    if not signature_matches(keyring.entries[index].public_key, signature, codec.canonical_bytes(p)):
        raise Invalid("bad_signature", "assinatura do ponto de controle inválida")
    return Checkpoint(p["ledger_id"], p["sequence"], p["record_hash"], p["key_id"], p["created_at_utc"])


@dataclass(frozen=True)
class SealV1:
    payload: dict
    record_hash: str
    signature: bytes


def parse_seal_v1(document: object) -> SealV1:
    flat = codec.require_keys(
        document, set(codec.V1_FIELDS) | {"record_hash", "signature_b64"}, "selo v1"
    )
    _check_fields({
        "schema": flat["schema"] == SEAL_V1_SCHEMA,
        "algorithm": flat["algorithm"] == ALGORITHM,
        "envelope_sha256": codec.is_hash(flat["envelope_sha256"]),
        "ledger_sequence": codec.is_integer(flat["ledger_sequence"], 1),
        "previous_ledger_hash": codec.is_hash(flat["previous_ledger_hash"]),
        "nonce": isinstance(flat["nonce"], str),
        "record_hash": codec.is_hash(flat["record_hash"]),
    }, "selo v1")
    payload = {name: flat[name] for name in codec.V1_FIELDS}
    return SealV1(payload, flat["record_hash"], codec.decode_base64(flat["signature_b64"], "signature_b64"))


def parse_line_v1(document: object) -> SealV1:
    """A v1 ledger line: an envelope around the seal whose copies must agree with it."""
    line = codec.require_keys(
        document, {"sequence", "recorded_at_utc", "record_hash", "previous_hash", "seal"}, "linha v1"
    )
    seal = parse_seal_v1(line["seal"])
    if not (
        codec.is_integer(line["sequence"], 1)
        and line["sequence"] == seal.payload["ledger_sequence"]
        and line["record_hash"] == seal.record_hash
        and line["previous_hash"] == seal.payload["previous_ledger_hash"]
    ):
        raise Invalid("line_mismatch", "a linha v1 diverge do selo que ela contém")
    return seal
