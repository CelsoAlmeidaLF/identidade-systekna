-- STK VPS Guardian, schema 2 (MySQL 8.4 LTS). Applied by the "migrar" command with the migration user.
-- Binary columns keep the signed bytes and make nonce and protocol comparisons case sensitive.
CREATE TABLE IF NOT EXISTS guardian_schema (
    version INT NOT NULL PRIMARY KEY,
    applied_at_utc CHAR(24) CHARACTER SET ascii NOT NULL
) ENGINE=InnoDB;

-- A row here means "the ledger was created", as the existence of the file does in file mode.
CREATE TABLE IF NOT EXISTS guardian_ledger_origin (
    id TINYINT NOT NULL PRIMARY KEY,
    created_at_utc CHAR(24) CHARACTER SET ascii NOT NULL,
    CHECK (id = 1)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS guardian_ledger (
    seq BIGINT NOT NULL PRIMARY KEY,
    payload VARBINARY(4096) NOT NULL,
    record_hash VARBINARY(64) NOT NULL,
    signature_b64 VARBINARY(200) NOT NULL,
    nonce VARBINARY(128) NOT NULL,
    protocol_id VARBINARY(64) NOT NULL,
    UNIQUE KEY uq_guardian_ledger_nonce (nonce),
    UNIQUE KEY uq_guardian_ledger_protocol (protocol_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS guardian_keyring (
    position INT NOT NULL PRIMARY KEY,
    ledger_id VARCHAR(64) NOT NULL,
    created_at_utc VARCHAR(64) NOT NULL,
    key_id VARCHAR(80) NOT NULL,
    public_key_pem TEXT NOT NULL,
    valid_from_sequence BIGINT NOT NULL,
    authorized_by VARCHAR(80) NULL,
    authorization_b64 VARCHAR(255) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS guardian_operator (
    username VARCHAR(64) NOT NULL PRIMARY KEY,
    password_hash VARCHAR(255) NOT NULL,
    totp_secret_protected VARCHAR(255) NOT NULL,
    last_totp_step BIGINT NOT NULL,
    active BOOLEAN NOT NULL,
    recovery_protected VARCHAR(255) NOT NULL DEFAULT ''
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS guardian_client (
    ordinal BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    credential_id VARCHAR(64) NOT NULL,
    name VARCHAR(100) NOT NULL,
    client_did VARCHAR(255) NOT NULL,
    secret_sha256 CHAR(64) NOT NULL,
    status VARCHAR(16) NOT NULL,
    created_at_utc VARCHAR(32) NOT NULL,
    revoked_at_utc VARCHAR(32) NULL,
    last_used_at_utc VARCHAR(32) NULL,
    UNIQUE KEY uq_guardian_client_credential (credential_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS guardian_audit (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    at_utc VARCHAR(32) NOT NULL,
    actor VARCHAR(128) NOT NULL,
    action VARCHAR(32) NOT NULL,
    target VARCHAR(255) NULL,
    result VARCHAR(32) NOT NULL,
    remote_ip VARCHAR(64) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
