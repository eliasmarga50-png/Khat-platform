#!/usr/bin/env bash
set -euo pipefail

# Restores a backup directory created by backup-mongo.sh and verifies collection counts.
if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <backup-dir> [mongodb-uri]"
  exit 1
fi

BACKUP_DIR="$1"
MONGODB_URI="${2:-mongodb://127.0.0.1:27017/?replicaSet=rs0}"

for DB in khat_identity khat_listings khat_trading khat_payments khat_notifications; do
  if [ -d "${BACKUP_DIR}/${DB}" ]; then
    echo "Restoring ${DB}..."
    mongorestore \
      --uri="${MONGODB_URI}" \
      --db="${DB}" \
      --drop \
      --gzip \
      "${BACKUP_DIR}/${DB}"
    mongosh "${MONGODB_URI}/${DB}" --quiet --eval "print('${DB} collections:', db.getCollectionNames().length)"
  else
    echo "Skipping ${DB} (not present in ${BACKUP_DIR})"
  fi
done

echo "Restoration and verification completed."
