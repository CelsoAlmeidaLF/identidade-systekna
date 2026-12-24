"""Builds ledgers with throwaway keys, following the contract independently of the tool."""

from __future__ import annotations

import base64
import hashlib
import json
from pathlib import Path

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

LEDGER_ID = "3f2b6a10-9c1e-4d7a-8b55-0a1b2c3d4e5f"
ZEROS = "0" * 64
WHEN = "2026-12-23T18:00:00.000Z"


def canonical(payload: dict) -> bytes:
    return json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()


class Key:
    def __init__(self) -> None:
        self.private = ec.generate_private_key(ec.SECP256R1())
        public = self.private.public_key()
        self.pem = public.public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
        ).decode()
        der = public.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        self.key_id = "p256-" + hashlib.sha256(der).hexdigest()

    def sign(self, data: bytes) -> str:
        return base64.b64encode(self.private.sign(data, ec.ECDSA(hashes.SHA256()))).decode()


def keyring(chain: list[tuple[Key, int]], ledger_id: str = LEDGER_ID, signers: dict[int, Key] | None = None) -> dict:
    """`chain` is [(key, valid_from)]; `signers` overrides who authorizes entry N."""
    entries = []
    for index, (key, start) in enumerate(chain):
        entry = {"key_id": key.key_id, "public_key_pem": key.pem, "valid_from_sequence": start,
                 "authorized_by": None, "authorization_b64": None}
        if index:
            previous = chain[index - 1][0]
            signer = (signers or {}).get(index, previous)
            entry["authorized_by"] = previous.key_id
            entry["authorization_b64"] = signer.sign(canonical({
                "schema": "stk.vps-guardian.key-authorization.v1", "ledger_id": ledger_id,
                "new_key_id": key.key_id, "previous_key_id": previous.key_id, "valid_from_sequence": start,
            }))
        entries.append(entry)
    return {"ledger_id": ledger_id, "created_at_utc": WHEN, "keys": entries}


def seal(key: Key, sequence: int, previous: str, **changes) -> dict:
    payload = {
        "schema": "stk.vps-guardian.seal.v2", "ledger_id": LEDGER_ID,
        "protocol_id": f"VG-20261223-{sequence:032X}", "guardian_service_id": "guardian-test",
        "guardian_did": "did:web:guardian.test", "algorithm": "ECDSA-P256-SHA256", "key_id": key.key_id,
        "envelope_sha256": hashlib.sha256(b"envelope %d" % sequence).hexdigest(),
        "vc_sha256": None, "certificate_sha256": None, "client_did": "did:key:z6MkTest",
        "credential_id": "abc123", "origin": "client", "issued_at_utc": WHEN,
        "nonce": f"nonce-{sequence:020d}", "ledger_sequence": sequence, "previous_ledger_hash": previous,
    }
    payload.update(changes)
    return resign(key, {"payload": payload})


def resign(key: Key, record: dict) -> dict:
    data = canonical(record["payload"])
    return {"payload": record["payload"], "record_hash": hashlib.sha256(data).hexdigest(), "signature_b64": key.sign(data)}


def ledger(count: int, key_for=None, key: Key | None = None) -> list[dict]:
    records, head = [], ZEROS
    for sequence in range(1, count + 1):
        record = seal(key_for(sequence) if key_for else key, sequence, head)
        head = record["record_hash"]
        records.append(record)
    return records


def checkpoint(key: Key, sequence: int, record_hash: str, ledger_id: str = LEDGER_ID, when: str = WHEN) -> dict:
    payload = {"schema": "stk.vps-guardian.checkpoint.v1", "ledger_id": ledger_id, "sequence": sequence,
               "record_hash": record_hash, "key_id": key.key_id, "created_at_utc": when}
    return {"payload": payload, "signature_b64": key.sign(canonical(payload))}


def point_of(key: Key, records: list[dict], sequence: int, **kwargs) -> dict:
    head = records[sequence - 1]["record_hash"] if sequence else ZEROS
    return checkpoint(key, sequence, head, **kwargs)


def v1_bytes(payload: dict) -> bytes:
    return json.dumps(payload, separators=(",", ":")).replace("+", "\\u002B").encode()


def ledger_v1(key: Key, count: int) -> list[dict]:
    lines, head = [], ZEROS
    for sequence in range(1, count + 1):
        when = "2026-10-08T23:27:31.2167858+00:00"
        payload = {
            "schema": "stk.vps-guardian.seal.v1", "protocol_id": f"VG-20261008-{sequence:012X}",
            "guardian_service_id": "guardian-test", "guardian_did": "did:web:guardian.test",
            "algorithm": "ECDSA-P256-SHA256", "envelope_sha256": "a" * 64, "client_did": "did:key:z6MkTest",
            "vc_sha256": None, "certificate_sha256": "b" * 64, "issued_at_utc": when,
            "nonce": f"nonce-{sequence}", "ledger_sequence": sequence, "previous_ledger_hash": head,
        }
        data = v1_bytes(payload)
        digest = hashlib.sha256(data).hexdigest()
        lines.append({"sequence": sequence, "recorded_at_utc": when, "record_hash": digest, "previous_hash": head,
                      "seal": {**payload, "record_hash": digest, "signature_b64": key.sign(data)}})
        head = digest
    return lines


def write_json(path: Path, document: object) -> str:
    path.write_text(json.dumps(document))
    return str(path)


def write_lines(path: Path, records: list[dict]) -> str:
    path.write_bytes(b"".join(json.dumps(record).encode() + b"\n" for record in records))
    return str(path)
