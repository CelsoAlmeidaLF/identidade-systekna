"""Public keys, signatures and the keyring authorization chain (contract sections 1 and 3)."""

from __future__ import annotations

from dataclasses import dataclass

from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from . import codec
from .report import Invalid, Unverifiable

MAX_KEYRING_BYTES = 256 * 1024
AUTHORIZATION_SCHEMA = "stk.vps-guardian.key-authorization.v1"
ENTRY_FIELDS = {"key_id", "public_key_pem", "valid_from_sequence", "authorized_by", "authorization_b64"}


def load_public_key(pem: object) -> ec.EllipticCurvePublicKey:
    if not isinstance(pem, str) or not pem.isascii():
        raise Invalid("bad_key", "chave pública deve ser um PEM em texto")
    try:
        key = serialization.load_pem_public_key(pem.encode("ascii"))
    except (ValueError, UnsupportedAlgorithm) as error:
        raise Invalid("bad_key", "PEM de chave pública ilegível") from error
    if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(key.curve, ec.SECP256R1):
        raise Invalid("bad_key", "a chave pública não é ECDSA P-256")
    return key


def key_id_of(key: ec.EllipticCurvePublicKey) -> str:
    der = key.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    return "p256-" + codec.sha256_hex(der)


def signature_matches(key: ec.EllipticCurvePublicKey, signature: bytes, message: bytes) -> bool:
    try:
        key.verify(signature, message, ec.ECDSA(hashes.SHA256()))
    except InvalidSignature:
        return False
    return True


@dataclass(frozen=True)
class KeyEntry:
    key_id: str
    public_key: ec.EllipticCurvePublicKey
    valid_from_sequence: int


@dataclass(frozen=True)
class Keyring:
    ledger_id: str
    entries: tuple[KeyEntry, ...]

    @property
    def first_key_id(self) -> str:
        return self.entries[0].key_id

    def index_of(self, key_id: str) -> int | None:
        return next((i for i, entry in enumerate(self.entries) if entry.key_id == key_id), None)

    def index_for_sequence(self, sequence: int) -> int | None:
        """Index of the key in force at `sequence`; a later key replaces the earlier one."""
        found = None
        for index, entry in enumerate(self.entries):
            if entry.valid_from_sequence <= sequence:
                found = index
        return found


def build_keyring(ledger_id: object, raw_keys: object) -> Keyring:
    """Validate every key and the chain in which each one is authorized by the previous."""
    if not codec.is_text(ledger_id):
        raise Invalid("keyring", "chaveiro sem ledger_id válido")
    if not isinstance(raw_keys, list) or not raw_keys:
        raise Invalid("keyring", "chaveiro sem chaves")

    entries: list[KeyEntry] = []
    for position, raw in enumerate(raw_keys, start=1):
        item = codec.require_keys(raw, ENTRY_FIELDS, f"chave {position} do chaveiro")
        public_key = load_public_key(item["public_key_pem"])
        key_id = key_id_of(public_key)
        if item["key_id"] != key_id:
            raise Invalid("key_id_mismatch", f"chave {position}: key_id não corresponde à chave pública")
        valid_from = item["valid_from_sequence"]
        if not codec.is_integer(valid_from, 1):
            raise Invalid("keyring", f"chave {position}: valid_from_sequence inválido")

        if not entries:
            if item["authorized_by"] is not None or item["authorization_b64"] is not None:
                raise Invalid("key_not_authorized", "a primeira chave não pode declarar autorização")
        else:
            previous = entries[-1]
            if any(entry.key_id == key_id for entry in entries):
                raise Invalid("keyring", f"chave {position} repetida no chaveiro")
            if valid_from < previous.valid_from_sequence:
                raise Invalid("keyring", f"chave {position}: início anterior ao da chave que a precede")
            if item["authorized_by"] != previous.key_id or item["authorization_b64"] is None:
                raise Invalid("key_not_authorized", f"chave {position} não foi autorizada pela chave anterior")
            statement = codec.canonical_bytes({
                "schema": AUTHORIZATION_SCHEMA,
                "ledger_id": ledger_id,
                "new_key_id": key_id,
                "previous_key_id": previous.key_id,
                "valid_from_sequence": valid_from,
            })
            signature = codec.decode_base64(item["authorization_b64"], "authorization_b64")
            if not signature_matches(previous.public_key, signature, statement):
                raise Invalid("key_not_authorized", f"autorização da chave {position} tem assinatura inválida")

        entries.append(KeyEntry(key_id, public_key, valid_from))
    return Keyring(ledger_id, tuple(entries))


def parse_keyring(data: bytes) -> Keyring:
    document = codec.require_keys(codec.parse_json(data), {"ledger_id", "created_at_utc", "keys"}, "chaveiro")
    return build_keyring(document["ledger_id"], document["keys"])


def load_keyring(path: str) -> Keyring:
    return parse_keyring(codec.read_small_file(path, MAX_KEYRING_BYTES))


def check_first_key(keyring: Keyring, expected: str | None, warnings: list[str]) -> None:
    """Pin the root of trust, or say plainly that it was not confirmed."""
    if expected is None:
        warnings.append(
            "Origem da chave NÃO confirmada: o chaveiro vem do próprio servidor. "
            f"Confira por outro meio e use --primeira-chave {keyring.first_key_id}"
        )
    elif keyring.first_key_id != expected:
        raise Invalid("first_key_mismatch", "a primeira chave do chaveiro não é a informada em --primeira-chave")


def load_public_key_file(path: str) -> ec.EllipticCurvePublicKey:
    data = codec.read_small_file(path, 16 * 1024)
    try:
        return load_public_key(data.decode("ascii"))
    except (UnicodeDecodeError, Invalid) as error:
        raise Unverifiable("bad_key", "o arquivo de --chave-publica não é uma chave pública P-256 em PEM") from error
