-- Permissões do usuário do serviço. Executar com um administrador DEPOIS do comando "migrar".
-- Sem DDL, sem DELETE em nenhuma tabela e sem UPDATE no livro, no chaveiro e no registro de acessos.
GRANT SELECT ON `__BANCO__`.guardian_schema TO '__APP__'@'__ORIGEM__';
GRANT SELECT, INSERT ON `__BANCO__`.guardian_ledger_origin TO '__APP__'@'__ORIGEM__';
GRANT SELECT, INSERT ON `__BANCO__`.guardian_ledger TO '__APP__'@'__ORIGEM__';
GRANT SELECT, INSERT ON `__BANCO__`.guardian_keyring TO '__APP__'@'__ORIGEM__';
GRANT SELECT, INSERT ON `__BANCO__`.guardian_audit TO '__APP__'@'__ORIGEM__';
GRANT SELECT, INSERT, UPDATE ON `__BANCO__`.guardian_operator TO '__APP__'@'__ORIGEM__';
GRANT SELECT, INSERT, UPDATE ON `__BANCO__`.guardian_client TO '__APP__'@'__ORIGEM__';
