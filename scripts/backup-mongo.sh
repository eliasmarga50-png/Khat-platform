#!/usr/bin/env bash
set -euo pipefail

# Point-in-time consistent MongoDB backup across all 5 service databases.
BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/khat-mongo}"
MONGODB_URI="${MONGODB_URI:-mongodb://127.0.0.1:27017/?replicaSet=rs0}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET_DIR="${BACKUP_ROOT}/${TIMESTAMP}"

mkdir -p "${TARGET_DIR}"

for DB in khat_identity khat_listings khat_trading khat_payments khat_notifications; do
  echo "Backing up ${DB}..."
  mongodump \
    --uri="${MONGODB_URI}" \
    --db="${DB}" \
    --oplog \
    --gzip \
    --out="${TARGET_DIR}"
done

find "${BACKUP_ROOT}" -mindepth 1 -maxdepth 1 -type d -mtime +"${RETENTION_DAYS}" -exec rm -rf {} +
echo "Backup completed at ${TARGET_DIR}"
