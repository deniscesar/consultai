#!/usr/bin/env bash
# Gera o arquivo de variáveis da stack (deploy/stack.env) com chaves aleatórias novas
# e o hash da senha do painel. Rode no seu computador, na raiz do projeto:
#
#   bash deploy/gerar-stack-env.sh
#
# Depois, copie o conteúdo de deploy/stack.env para o Portainer
# (Stack → Environment variables → Advanced mode). O arquivo não vai para o git.
set -euo pipefail

cd "$(dirname "$0")/.."
OUT=deploy/stack.env

if [ -f "$OUT" ]; then
  echo "Já existe $OUT. Apague-o antes se quiser gerar de novo." >&2
  exit 1
fi

# o hash da senha precisa do Node 20+; usa o nvm se o Node padrão for antigo
if ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' 2>/dev/null; then
  if [ -s "$HOME/.nvm/nvm.sh" ]; then
    # shellcheck disable=SC1091
    . "$HOME/.nvm/nvm.sh" && nvm use 22 >/dev/null
  else
    echo "Precisa do Node 20 ou mais novo (nvm use 22)." >&2
    exit 1
  fi
fi
if [ ! -d back/api-gateway/node_modules ]; then
  (cd back/api-gateway && npm install --silent)
fi

key() { openssl rand -hex 32; }

read -r -p "Usuário do Simples Dental (e-mail): " SD_USER
read -r -s -p "Senha do Simples Dental (não aparece): " SD_PASS; echo
read -r -p "ID da clínica no Simples Dental [58696 se for a mesma]: " SD_COMPANY
read -r -p "IDs das profissionais, separados por vírgula (opcional): " SD_PROFS
read -r -p "Usuário do painel [admin]: " PANEL_USER
PANEL_USER=${PANEL_USER:-admin}

echo "Agora a senha do painel:"
HASH_LINE=$(cd back/api-gateway && npx --yes tsx scripts/hash-password.ts | grep '^ADMIN_PASSWORD_HASH=')

# "$" vira "$$" (o Compose trata "$" como variável)
esc() { printf '%s' "$1" | sed 's/\$/$$/g'; }

umask 077
cat > "$OUT" <<EOF
PANEL_PORT=8080
ADMIN_USERNAME=$(esc "$PANEL_USER")
$HASH_LINE
SESSION_SECRET=$(key)
SESSION_HOURS=12
COOKIE_SECURE=false
WHATSAPP_API_KEY=$(key)
SCHEDULING_API_KEY=$(key)
SIMPLES_DENTAL_USERNAME=$(esc "$SD_USER")
SIMPLES_DENTAL_PASSWORD=$(esc "$SD_PASS")
SIMPLES_DENTAL_COMPANY_ID=$SD_COMPANY
SIMPLES_DENTAL_PROFESSIONAL_IDS=$SD_PROFS
TIMEZONE=America/Sao_Paulo
WORK_HOURS=08:00-12:00,13:00-18:00
WA_SEND_INTERVAL_MS=60000
LOG_LEVEL=info
EOF

echo
case "$SD_PASS" in
  *\$*)
    echo "Atenção: a senha do Simples Dental tem \"\$\" e foi escrita como \"\$\$\"."
    echo "Se nos logs aparecer \"Login no Simples Dental falhou\", troque \$\$ por \$ no Portainer."
    ;;
esac
echo "Pronto: $OUT"
echo "Copie o conteúdo para o Portainer (Environment variables → Advanced mode)."
echo "Para copiar no Mac:  pbcopy < $OUT"
