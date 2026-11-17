#!/bin/sh
# Restore the newest Ops backup into a disposable database, report core row counts, then remove it.
set -eu

: "${OPS_DATABASE_URL:?OPS_DATABASE_URL is required}"
backup_dir=${OPS_BACKUP_DIR:-/home/ops/backups}
newest=
for dump in "$backup_dir"/studio-ops-????-??-??.dump; do
  [ -e "$dump" ] || continue
  newest=$dump
done
[ -n "$newest" ] || { echo "no backup found in $backup_dir" >&2; exit 1; }

live_name=$(psql "$OPS_DATABASE_URL" -X -A -t -v ON_ERROR_STOP=1 -c 'select current_database()')
target=ops_restore_drill_$(date +%Y%m%d_%H%M%S)_$$
[ "$target" != "$live_name" ] || { echo 'refusing to restore over the live database' >&2; exit 1; }

base_url=${OPS_DATABASE_URL%%\?*}
case $OPS_DATABASE_URL in
  *\?*) query=?${OPS_DATABASE_URL#*\?} ;;
  *) query= ;;
esac
case $base_url in
  postgres://*/*|postgresql://*/*) server_url=${base_url%/*} ;;
  *) echo 'OPS_DATABASE_URL must be a postgres:// or postgresql:// URL with a database name' >&2; exit 1 ;;
esac
target_url=$server_url/$target$query

cleanup() {
  psql "$OPS_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$target\" WITH (FORCE)" >/dev/null
}
trap cleanup EXIT HUP INT TERM

psql "$OPS_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$target\"" >/dev/null
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$target_url" "$newest"

echo "restored $newest into disposable database $target"
for table in audit decisions cases policies; do
  count=$(psql "$target_url" -X -A -t -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM $table")
  printf '%s: %s\n' "$table" "$count"
done

cleanup
trap - EXIT HUP INT TERM
