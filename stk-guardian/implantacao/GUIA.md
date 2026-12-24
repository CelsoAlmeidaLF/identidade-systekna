# Guardian em homologação: passo a passo

**Estado deste guia: não executado.** O compose foi validado com `docker compose config`; Docker, imagem, Nginx,
certificado, scripts de banco, cópia e restauração ainda não foram rodados. Faça cada passo conferindo a saída.

`[sudo]` marca o que exige root. Nos exemplos o domínio é `guardian.example.com`: **troque pelo seu**. Não há domínio
padrão; sem `GUARDIAN_DOMAIN` o compose e o serviço param com uma mensagem.

## 0. Antes (no seu computador)

1. Escolha o subdomínio de `systekna.com.br` e crie o registro DNS apontando para a VPS.
2. Crie a chave GPG das cópias **neste computador** (a privada não vai para o servidor) e exporte só a pública:
   `gpg --quick-gen-key guardian-copia@example.com rsa3072 encr never` e
   `gpg --armor --export guardian-copia@example.com > guardian-copia.pub`.
3. Envie só o necessário, sem dados nem chaves de teste:

```bash
rsync -a --exclude bin --exclude obj --exclude App_Data \
  stk-api-vps-guardian stk-vps-guardian-ui implantacao USUARIO@VPS:stk-guardian/
```

Envie também `stk-api-vps-guardian/src/Stk.Api.VpsGuardian/App_Data/guardian-ledger.jsonl` (os 5 registros v1) para
`~/stk-guardian/guardian-ledger-v1.jsonl`, e a chave pública GPG.

## 1. Achar o MySQL `[sudo]`

```bash
sudo docker ps --format '{{.Names}}  {{.Image}}'
sudo docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}' CONTEINER_DO_MYSQL
```

A rede vai em `MYSQL_NETWORK` e o nome do contêiner (ou do serviço na rede) em `MYSQL_HOST`. O banco novo é
`stk_guardian_hom`; os bancos existentes não são tocados e nenhum MySQL novo é criado.

## 2. Segredos `[sudo]`

Abra um shell root (`sudo -i`) e fique nele até o passo 5.

```bash
umask 077
S=/srv/stk-guardian/segredos; mkdir -p $S /srv/stk-guardian/segredos-copia
openssl rand -hex 24 > $S/senha-chave
openssl rand -hex 24 > $S/senha-banco
openssl rand -hex 24 > $S/senha-migracao
openssl rand -base64 32 > $S/chave-dados          # sem ela o MFA e as 12 palavras dos operadores não abrem
openssl rand -hex 24 > /srv/stk-guardian/segredos-copia/senha-copia
openssl ecparam -name prime256v1 -genkey -noout \
  | openssl pkcs8 -topk8 -v2 aes-256-cbc -passout file:$S/senha-chave -out $S/chave-p256.pem
# O contêiner roda como o usuário 1654.
chown -R 1654:1654 $S; chmod 500 $S; chmod 400 $S/*
```

**Guarde fora do servidor, agora**, num cofre: `chave-p256.pem`, `senha-chave` e `chave-dados`. Perdê-los impede emitir
com a mesma identidade.

## 3. Configuração

```bash
cd /home/USUARIO/stk-guardian/implantacao
cp exemplo.env .env    # preencha GUARDIAN_DOMAIN, MYSQL_NETWORK, MYSQL_HOST
export GUARDIAN_SEGREDOS=/srv/stk-guardian/segredos   # antes de qualquer "docker compose" (o mesmo valor no .env)
docker compose config -q && echo ok
docker compose build
```

## 4. Banco `[sudo]`

```bash
export MYSQL_CONTAINER=CONTEINER_DO_MYSQL    # GUARDIAN_SEGREDOS já foi definido no passo 3
export GUARDIAN_SENHA_COPIA_FILE=/srv/stk-guardian/segredos-copia/senha-copia
read -rsp 'Senha do administrador do MySQL: ' MYSQL_PWD; echo; export MYSQL_PWD
./mysql/criar-banco.sh usuarios
docker compose --profile migracao run --rm migrar
./mysql/criar-banco.sh permissoes
unset MYSQL_PWD
```

Os usuários do serviço e da migração aceitam conexão de qualquer origem (`%`). Para restringir à sub-rede do Docker,
defina `GUARDIAN_ORIGEM` (ex.: `172.18.%`) antes do `criar-banco.sh usuarios` e use o mesmo valor em `permissoes`.

## 5. Livro e operador

Começa um livro novo; os 5 registros v1 entram como histórico (recomendação D4: confirme antes).

```bash
chmod 444 ../guardian-ledger-v1.jsonl
docker compose run --rm -v "$PWD/../guardian-ledger-v1.jsonl:/entrada/v1.jsonl:ro" \
  -e Guardian__V1LedgerPath=/entrada/v1.jsonl api iniciar-livro     # anote o key_id
docker compose run --rm api criar-operador celso                    # pede só a senha
```

Ponha o `key_id` em `GUARDIAN_PRIMEIRA_CHAVE` no `.env`.

Assim que o serviço subir (passo 6), **entre no painel imediatamente**: o primeiro acesso cadastra o autenticador e
mostra as 12 palavras (imprima a folha e apague o arquivo). Até isso, a conta é protegida só pela senha.

Para levar um livro que já exista em arquivo (em vez de iniciar outro): copie a pasta de dados e o `checkpoint.json`
para o volume do ponto, use a mesma chave e rode `importar-livro /entrada` no lugar de `iniciar-livro`.

## 6. Subir

```bash
docker compose up -d
docker compose ps            # "healthy" depois de cerca de um minuto
docker compose logs --tail 50 api
curl -fsS -H 'Host: guardian.example.com' http://127.0.0.1:5080/health/ready
ss -ltn | grep 5080          # tem de aparecer só 127.0.0.1
```

## 7. Nginx e certificado `[sudo]`

```bash
certbot certonly --nginx -d guardian.example.com
sed 's/guardian\.example\.com/SEU_DOMINIO/g' nginx/guardian.conf.exemplo > /etc/nginx/sites-available/guardian.conf
ln -s /etc/nginx/sites-available/guardian.conf /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
```

Entre no painel e abra os acessos: o IP registrado deve ser o seu. Se for um `172.x`, ajuste `GUARDIAN_PROXY` (o
endereço aceito como proxy) para o endereço mostrado e rode `docker compose up -d` (senão o limite por IP vale para
todos juntos). `GUARDIAN_PROXY` não mexe na rede: o gateway dela é `GUARDIAN_GATEWAY`, que só muda junto com
`GUARDIAN_SUBREDE`. Sem `GUARDIAN_PROXY`, o proxy aceito é o próprio gateway.

## 8. Conferir de fora (no seu computador)

```bash
curl -fsS https://guardian.example.com/health/ready
curl -fsS https://guardian.example.com/.well-known/did.json
```

**Ponto buscado de outra máquina.** Instale o verificador (ver `stk-guardian-verificador/README.md`) e agende:

```cron
7 * * * * cd /caminho/stk-guardian-verificador && /caminho/venv/bin/python -B -m stk_guardian_verificador buscar-ponto --url https://guardian.example.com --destino $HOME/guardian-pontos --primeira-chave p256-SEU_KEY_ID >> $HOME/guardian-pontos.log 2>&1 || logger -p user.err "Guardian: ponto NAO guardado"
```

É essa cópia que revela corte ou reescrita do livro por quem controla o servidor. O computador precisa estar ligado.

## 9. Cópia cifrada `[sudo]`

```bash
gpg --import /home/USUARIO/stk-guardian/guardian-copia.pub
install -m 700 copia/copiar-banco.sh /usr/local/sbin/guardian-copiar-banco
crontab -e    # do root
```

```cron
23 3 * * * GUARDIAN_BANCO=stk_guardian_hom MYSQL_CONTAINER=CONTEINER_DO_MYSQL GUARDIAN_COPIA_DESTINATARIO=guardian-copia@example.com MYSQL_PWD_FILE=/srv/stk-guardian/segredos-copia/senha-copia /usr/local/sbin/guardian-copiar-banco /srv/stk-guardian/copias >> /var/log/guardian-copia.log 2>&1 || logger -p user.err "Guardian: copia FALHOU"
```

Traga os arquivos `.gpg` e `.sha256` para outra máquina. A cópia tem o livro, chaveiro, operadores, credenciais e
acessos; não tem as chaves nem os segredos (passo 2).

## 10. Restaurar (teste antes de precisar)

Para um servidor ou MySQL limpo: sem o banco e sem os usuários do Guardian. São necessários, todos de **fora** do
servidor perdido: a cópia `.sql.gz.gpg` e o `.sha256`; `chave-p256.pem`, `senha-chave` e `chave-dados` (passo 2); o
último ponto guardado pelo `buscar-ponto` (passo 8); e o `guardian-ledger-v1.jsonl`, que não está no banco.

**No seu computador** (a chave GPG privada não vai para o servidor):

```bash
sha256sum -c guardian-stk_guardian_hom-DATA.sql.gz.gpg.sha256
gpg --output copia.sql.gz --decrypt guardian-stk_guardian_hom-DATA.sql.gz.gpg
sha256sum copia.sql.gz > copia.sql.gz.sha256
mkdir -p restauracao && cp ~/guardian-pontos/PONTO_MAIS_RECENTE restauracao/checkpoint.json
cp guardian-ledger-v1.jsonl restauracao/v1.jsonl
scp -r copia.sql.gz copia.sql.gz.sha256 restauracao USUARIO@VPS:stk-guardian/
rm copia.sql.gz copia.sql.gz.sha256    # a cópia decifrada não fica guardada
```

**No servidor** `[sudo]`, depois dos passos 1 e 3 (rede, `.env` com o mesmo `GUARDIAN_PRIMEIRA_CHAVE`, imagem):

```bash
# Segredos: recoloque chave-p256.pem, senha-chave e chave-dados do cofre em $GUARDIAN_SEGREDOS, gere senha-banco,
# senha-migracao e senha-copia novas como no passo 2 (sem gerar chave nem chave-dados) e repita o chown/chmod.
export MYSQL_CONTAINER=CONTEINER_DO_MYSQL GUARDIAN_BANCO=stk_guardian_hom
export GUARDIAN_SENHA_COPIA_FILE=/srv/stk-guardian/segredos-copia/senha-copia
read -rsp 'Senha do administrador do MySQL: ' MYSQL_PWD; echo; export MYSQL_PWD
./mysql/criar-banco.sh usuarios                                      # banco vazio e usuários
./copia/restaurar-banco.sh ../copia.sql.gz "$GUARDIAN_BANCO"         # tabelas e dados (não precisa de "migrar")
./mysql/criar-banco.sh permissoes
unset MYSQL_PWD

# Ponto de controle e histórico v1 nos volumes. Sem o ponto o serviço não emite.
chmod 755 ../restauracao && chmod 444 ../restauracao/*
docker compose run --rm --no-deps --entrypoint sh -v "$PWD/../restauracao:/entrada:ro" api -c \
  'cp /entrada/checkpoint.json /ponto/checkpoint.json && chmod 600 /ponto/checkpoint.json &&
   mkdir -p /dados/historico && cp /entrada/v1.jsonl /dados/historico/guardian-ledger-v1.jsonl &&
   chmod 400 /dados/historico/guardian-ledger-v1.jsonl'
docker compose run --rm api verificar-livro     # só siga com saída 0
docker compose up -d
rm ../copia.sql.gz ../copia.sql.gz.sha256
```

Registros emitidos depois da cópia se perdem. Se o ponto guardado for mais novo que a cópia, o `verificar-livro` acusa
`truncated_below_checkpoint` e o serviço não emite: é o comportamento correto, porque há selos entregues que o livro
restaurado não tem. Procure uma cópia mais nova antes de decidir qualquer outra coisa.

**Ensaio da cópia** (no mesmo servidor, sem tocar o banco em uso) `[sudo]`. **Não** use o bloco acima: o ensaio tem
banco, usuários e pasta de segredos próprios e roda num subshell, para nada dele ficar no terminal. Os segredos do
serviço em uso só são lidos (as duas chaves e a senha da chave são copiadas). Antes, envie `copia.sql.gz`,
`copia.sql.gz.sha256` e `restauracao/` como em "No seu computador". Rode em `implantacao/`:

```bash
(
  set -euo pipefail
  umask 077
  ORIGINAIS=/srv/stk-guardian/segredos
  export GUARDIAN_SEGREDOS=/srv/stk-guardian/ensaio-segredos
  export GUARDIAN_SENHA_COPIA_FILE=$GUARDIAN_SEGREDOS/senha-copia
  export GUARDIAN_BANCO=stk_guardian_teste
  export GUARDIAN_USUARIO=guardian_ensaio_app GUARDIAN_USUARIO_MIGRACAO=guardian_ensaio_mig
  export GUARDIAN_COPIA_USUARIO=guardian_ensaio_copia
  export MYSQL_CONTAINER=CONTEINER_DO_MYSQL
  mkdir "$GUARDIAN_SEGREDOS"    # para aqui se sobrou de um ensaio anterior
  cp "$ORIGINAIS/chave-p256.pem" "$ORIGINAIS/senha-chave" "$ORIGINAIS/chave-dados" "$GUARDIAN_SEGREDOS/"
  for f in senha-banco senha-migracao senha-copia; do openssl rand -hex 24 > "$GUARDIAN_SEGREDOS/$f"; done
  chown -R 1654:1654 "$GUARDIAN_SEGREDOS"; chmod 500 "$GUARDIAN_SEGREDOS"; chmod 400 "$GUARDIAN_SEGREDOS"/*
  read -rsp 'Senha do administrador do MySQL: ' MYSQL_PWD; echo; export MYSQL_PWD
  ./mysql/criar-banco.sh usuarios
  ./copia/restaurar-banco.sh ../copia.sql.gz "$GUARDIAN_BANCO"
  ./mysql/criar-banco.sh permissoes
  unset MYSQL_PWD
  chmod 755 ../restauracao && chmod 444 ../restauracao/*
  docker compose run --rm -e Guardian__CheckpointDir=/entrada -v "$PWD/../restauracao:/entrada:ro" api verificar-livro
  echo "Ensaio APROVADO: a cópia restaura e confere."
)
```

Só considere a cópia válida se aparecer "Ensaio APROVADO". Depois, com ou sem sucesso, limpe (cada linha é do ensaio;
confira os nomes antes de confirmar) e apague o arquivo decifrado:

```bash
docker exec -i CONTEINER_DO_MYSQL mysql -u root -p -e "DROP DATABASE IF EXISTS stk_guardian_teste;
  DROP USER IF EXISTS 'guardian_ensaio_app'@'%', 'guardian_ensaio_mig'@'%', 'guardian_ensaio_copia'@'localhost';"
rm -rf /srv/stk-guardian/ensaio-segredos
rm ../copia.sql.gz ../copia.sql.gz.sha256
```

Se você definiu `GUARDIAN_ORIGEM` no passo 4, troque o `%` pelo mesmo valor.

## 11. Rotina

- Atualizar: copie o código, `docker compose build && docker compose up -d`.
- Atualizar do 2.2.0 (esquema 1 para 2): faça a cópia do banco, `docker compose build`, pare o serviço, rode
  `docker compose run --rm api migrar` e suba com `docker compose up -d`. Sem o `migrar` o serviço recusa subir.
  Os operadores continuam com o MFA que já têm; gere as 12 palavras pelo painel.
- Voltar de versão: mantenha a imagem anterior (`docker tag`) e suba-a. O 2.2.0 só abre o esquema 1: depois do
  `migrar`, voltar exige restaurar a cópia do banco feita antes.
- Perdeu o celular ou a senha e não tem as 12 palavras:
  `docker compose run --rm api redefinir-acesso celso` e entre no painel em seguida.
- Trocar a chave (serviço parado): gere a nova como no passo 2 e rode
  `docker compose run --rm -v /srv/stk-guardian/nova:/nova:ro -e Guardian__NewKeyPath=/nova/chave.pem -e STK_GUARDIAN_NEW_KEY_PASSWORD_FILE=/nova/senha api trocar-chave`;
  depois substitua `chave-p256.pem` e `senha-chave`.
- Exportar para o verificador:
  `docker compose run --rm -v /srv/stk-guardian/exportado:/saida api exportar-livro /saida` (pasta vazia, dono 1654).
- Queda ou reinício do MySQL: a emissão é suspensa (`unhealthy`, painel "Livro indisponível") e volta sozinha (até 30 s depois do banco) assim
  que o serviço retoma a trava e confere o livro inteiro. Não precisa reiniciar o contêiner.
- Divergência (`diverged`): a emissão fica parada até `docker compose restart api`, o que só se faz depois de achar a
  causa no painel ou nos logs. O Docker **não** reinicia sozinho por isso. Avisos automáticos ainda não existem.
- Conferência periódica do livro inteiro: a cada `GUARDIAN_VERIFICAR_MINUTOS` (10). Um registro do meio adulterado no
  banco só é visto nela, ao iniciar ou no botão do painel; o intervalo é o tempo máximo sem alarme.
  Custo medido neste computador (16 núcleos, MySQL 8.4 local, livro de 100 mil registros, 94 MB): cada conferência
  leva 2,6 a 3 s, gasta 15 a 17 s de processador e, enquanto ela roda, uma emissão pode esperar até 1,6 s. Em 10 min
  isso é cerca de 2,5 a 3% de um núcleo. Numa VPS com menos núcleos a conferência demora mais: meça e, se preciso,
  aumente o intervalo. Com livro pequeno o custo é desprezível.
