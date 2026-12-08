#!/usr/bin/env bash
# Backup do banco SNOP direto no servidor (nada vai para o PC).
# Uso: backup_db_server.sh [rotulo]   -> /opt/sites_dev/snop-backups/db/snop_backup_<rotulo>_<AAAAMMDD_HHMMSS>.sql.gz
set -euo pipefail
LABEL="${1:-manual}"
DEST_DIR="${SNOP_BACKUP_DIR:-/opt/sites_dev/snop-backups/db}"
mkdir -p "$DEST_DIR"
TS=$(date +%Y%m%d_%H%M%S)
OUT="$DEST_DIR/snop_backup_${LABEL}_${TS}.sql.gz"
TMP="$OUT.partial"
trap 'rm -f "$TMP"' EXIT
docker exec snop-db sh -c 'mariadb-dump -u"$MARIADB_USER" -p"$MARIADB_PASSWORD" --single-transaction --routines --triggers --events "$MARIADB_DATABASE"' 2> >(grep -v "Using a password" >&2) | gzip -6 > "$TMP"
gzip -t "$TMP"
TABLES=$(zcat "$TMP" | grep -c '^CREATE TABLE' || true)
if ! zcat "$TMP" | tail -c 400 | grep -q 'Dump completed'; then
  echo "ERRO: dump incompleto (sem 'Dump completed')" >&2
  exit 1
fi
mv "$TMP" "$OUT"
trap - EXIT
SHA=$(sha256sum "$OUT" | cut -d' ' -f1)
echo "OK backup=$OUT bytes=$(stat -c %s "$OUT") tables=$TABLES sha256=$SHA dump_completed=yes"
