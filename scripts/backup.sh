#!/bin/sh
# Create a private daily custom-format Ops database backup and retain seven days.
set -eu

: "${OPS_DATABASE_URL:?OPS_DATABASE_URL is required}"
backup_dir=${OPS_BACKUP_DIR:-/home/ops/backups}
umask 077
mkdir -p "$backup_dir"

day=$(date +%Y-%m-%d)
final=$backup_dir/studio-ops-$day.dump
tmp=$final.tmp.$$
trap 'rm -f "$tmp"' 0
trap 'exit 1' 1 2 15

pg_dump -Fc --dbname="$OPS_DATABASE_URL" --file="$tmp"
chmod 600 "$tmp"
mv "$tmp" "$final"
trap - 0 1 2 15

# The ISO-date names sort oldest first. Remove only files beyond the newest seven.
set -- "$backup_dir"/studio-ops-????-??-??.dump
if [ -e "$1" ]; then
  while [ "$#" -gt 7 ]; do
    rm -f "$1"
    shift
  done
fi
