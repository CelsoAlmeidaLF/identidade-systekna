"""Strict JSON reading, canonical forms (contract sections 1 and 4) and safe file access."""

from __future__ import annotations

import base64
import binascii
import datetime
import hashlib
import json
import os
import re
import stat
from typing import BinaryIO

from .report import Invalid, Unverifiable

MAX_INTEGER = 2**53 - 1
ZERO_HASH = "0" * 64

_HEX64 = re.compile(r"[0-9a-f]{64}")
_TIMESTAMP = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", re.ASCII)

V1_FIELDS = (
    "schema", "protocol_id", "guardian_service_id", "guardian_did", "algorithm",
    "envelope_sha256", "client_did", "vc_sha256", "certificate_sha256",
    "issued_at_utc", "nonce", "ledger_sequence", "previous_ledger_hash",
)


def shown(value: object) -> str:
    """Untrusted content made safe to print (no control characters, bounded)."""
    text = ascii(value)
    return text if len(text) <= 80 else text[:77] + "..."


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise Invalid("duplicate_key", f"JSON com chave duplicada: {shown(key)}")
        result[key] = value
    return result


def _reject_number(text: str) -> object:
    raise Invalid("format", f"número não inteiro não é aceito: {shown(text)}")


def parse_json(data: bytes) -> object:
    try:
        return json.loads(
            data.decode("utf-8"),
            object_pairs_hook=_unique_object,
            parse_float=_reject_number,
            parse_constant=_reject_number,
        )
    except (UnicodeDecodeError, ValueError, RecursionError) as error:
        raise Invalid("format", f"JSON ilegível: {type(error).__name__}") from error


def require_keys(value: object, required: set[str], what: str, optional: set[str] = frozenset()) -> dict:
    if not isinstance(value, dict):
        raise Invalid("format", f"{what}: esperado um objeto JSON")
    missing = required - value.keys()
    unknown = value.keys() - required - optional
    if missing:
        raise Invalid("format", f"{what}: campos ausentes: {', '.join(sorted(missing))}")
    if unknown:
        raise Invalid("format", f"{what}: campos desconhecidos: {shown(sorted(unknown))}")
    return value


def is_text(value: object) -> bool:
    """Non-empty printable ASCII, as required by the canonical subset."""
    return isinstance(value, str) and bool(value) and all(" " <= c <= "~" for c in value)


def is_hash(value: object) -> bool:
    return isinstance(value, str) and _HEX64.fullmatch(value) is not None


def is_integer(value: object, minimum: int = 0) -> bool:
    # bool is a subclass of int and must not pass
    return type(value) is int and minimum <= value <= MAX_INTEGER


def is_timestamp(value: object) -> bool:
    if not isinstance(value, str) or _TIMESTAMP.fullmatch(value) is None:
        return False
    try:
        datetime.datetime.strptime(value, "%Y-%m-%dT%H:%M:%S.%fZ")
    except ValueError:
        return False
    return True


def canonical_bytes(payload: dict) -> bytes:
    """RFC 8785 restricted to flat objects with ASCII text, integers and null."""
    for key, value in payload.items():
        if value is not None and not is_text(value) and value != "" and not is_integer(value):
            raise Invalid("format", f"tipo ou texto não aceito no campo {shown(key)}")
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("ascii")


# System.Text.Json default encoder, used by the v1 records.
_V1_SHORT = {"\\": "\\\\", "\b": "\\b", "\t": "\\t", "\n": "\\n", "\f": "\\f", "\r": "\\r"}
_V1_ESCAPED = set('"&\'+<>`')


def _v1_string(text: str) -> str:
    out = ['"']
    for char in text:
        if char in _V1_SHORT:
            out.append(_V1_SHORT[char])
        elif char in _V1_ESCAPED or not " " <= char <= "~":
            units = char.encode("utf-16-be", "surrogatepass")
            out.extend(f"\\u{int.from_bytes(units[i:i + 2], 'big'):04X}" for i in range(0, len(units), 2))
        else:
            out.append(char)
    out.append('"')
    return "".join(out)


def v1_bytes(payload: dict) -> bytes:
    """Compact JSON of the v1 payload, in the fixed field order of the contract."""
    parts = []
    for name in V1_FIELDS:
        value = payload.get(name)
        if value is None:
            encoded = "null"
        elif isinstance(value, str):
            encoded = _v1_string(value)
        elif is_integer(value):
            encoded = str(value)
        else:
            raise Invalid("format", f"tipo não aceito no campo {name}")
        parts.append(f'"{name}":{encoded}')
    return ("{" + ",".join(parts) + "}").encode("ascii")


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def decode_base64(value: object, what: str) -> bytes:
    if not isinstance(value, str) or not value:
        raise Invalid("format", f"{what}: esperado texto em Base64")
    try:
        return base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as error:
        raise Invalid("format", f"{what}: Base64 inválido") from error


def open_regular(path: str) -> BinaryIO:
    """Open a regular file read-only; devices and pipes are refused."""
    try:
        if not stat.S_ISREG(os.stat(path).st_mode):
            raise Unverifiable("unreadable", f"não é um arquivo comum: {shown(path)}")
        return open(path, "rb")
    except OSError as error:
        raise Unverifiable("unreadable", f"não foi possível ler {shown(path)}: {error.strerror}") from error


def read_small_file(path: str, limit: int) -> bytes:
    with open_regular(path) as handle:
        data = handle.read(limit + 1)
    if len(data) > limit:
        raise Invalid("too_large", f"arquivo maior que o limite de {limit} bytes: {shown(path)}")
    return data


def file_sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open_regular(path) as handle:
        while chunk := handle.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()
