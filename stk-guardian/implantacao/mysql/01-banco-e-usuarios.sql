-- STK VPS Guardian: banco e usuários. Executar uma vez com um administrador do MySQL.
-- Os marcadores __...__ são substituídos pelo script criar-banco.sh (as senhas nunca ficam neste arquivo).
-- Pode ser repetido (restauração): banco e usuários que já existem ficam como estão, inclusive a senha deles.
-- Nas permissões por banco o "_" é curinga; __BANCO_GRANT__ é o nome com o "_" escapado.
CREATE DATABASE IF NOT EXISTS `__BANCO__` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
CREATE USER IF NOT EXISTS '__APP__'@'__ORIGEM__' IDENTIFIED BY '__SENHA_APP__';
CREATE USER IF NOT EXISTS '__MIG__'@'__ORIGEM__' IDENTIFIED BY '__SENHA_MIG__';
CREATE USER IF NOT EXISTS '__COPIA__'@'__ORIGEM_COPIA__' IDENTIFIED BY '__SENHA_COPIA__';
-- Migração: cria e altera o esquema. Só é usado pelo comando "migrar".
GRANT CREATE, ALTER, INDEX, REFERENCES, SELECT, INSERT ON `__BANCO_GRANT__`.* TO '__MIG__'@'__ORIGEM__';
-- Cópia de segurança: só leitura.
GRANT SELECT ON `__BANCO_GRANT__`.* TO '__COPIA__'@'__ORIGEM_COPIA__';
