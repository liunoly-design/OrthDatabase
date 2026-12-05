#!/usr/bin/env bash
set -euo pipefail
umask 077
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
cd "$root"
mode=${1:-}
case "$mode" in
  upgrade|restore) ;;
  *) printf 'Usage: %s {upgrade [old-commit]|restore}\n' "$0" >&2; exit 2 ;;
esac
sha=$(git rev-parse HEAD)
mkdir -p .orth-data/evidence
receipt=$(mktemp -d "$root/.orth-data/evidence/$mode-${sha:0:7}.XXXXXX")
printf 'Evidence: %s\n' "$receipt"
printf '%s\n' "$sha" > "$receipt/commit.txt"
pg_restore --version > "$receipt/postgres-version.txt"
node --version > "$receipt/node-version.txt"
shasum -a 256 package-lock.json > "$receipt/package-lock.sha256"

cluster="$receipt/pg"
socket=$(mktemp -d /tmp/orth-web-release.XXXXXX)
finish() {
  if pg_ctl -D "$cluster" status >/dev/null 2>&1; then
    pg_ctl -D "$cluster" -m fast -w stop >> "$receipt/postgres.log" 2>&1
  fi
  rmdir "$socket"
}
trap finish EXIT
bootstrap=orth_release_local
if [[ "$mode" == restore ]]; then bootstrap=orth17_owner; fi
initdb -D "$cluster" -U "$bootstrap" -A trust --locale=en_US.UTF-8 > "$receipt/initdb.log" 2>&1
pg_ctl -D "$cluster" -l "$receipt/postgres.log" -w start -o "-h '' -k '$socket'" >> "$receipt/postgres.log" 2>&1
encoded_socket=$(node -p 'encodeURIComponent(process.argv[1])' "$socket")
target() {
  printf 'postgresql://%s@localhost/%s?host=%s' "$1" "$2" "$encoded_socket"
}
owner=$(target "$bootstrap" postgres)
migration_list() {
  psql "$1" -XAt -v ON_ERROR_STOP=1 -c 'SELECT filename FROM orth_migrations.applied ORDER BY filename'
}

if [[ "$mode" == upgrade ]]; then
  old=$(git rev-parse --verify "${2:-1a4422b98c2d5fb7e316bf96e5baf73780960824}^{commit}")
  printf '%s\n' "$old" > "$receipt/previous-commit.txt"
  mkdir "$receipt/old"
  git archive "$old" db src contracts package.json | tar -xf - -C "$receipt/old"
  createdb --maintenance-db="$owner" legacy
  createdb --maintenance-db="$owner" fresh
  legacy=$(target orth_release_local legacy)
  fresh=$(target orth_release_local fresh)
  DATABASE_URL="$legacy" node "$receipt/old/src/migrate.ts" > "$receipt/old-migrate.log" 2>&1
  migration_list "$legacy" > "$receipt/legacy-before.txt"
  ORTH_RELEASE_LEGACY_KEY=$(ORTH_APPLICATION_DATABASE_URL="$legacy" \
    node "$receipt/old/src/application/issue-web-key.ts" '升级验收既有账号')
  export ORTH_RELEASE_LEGACY_KEY
  DATABASE_URL="$legacy" node scripts/acceptance/unified-web-release-legacy.mjs seed >> "$receipt/old-migrate.log" 2>&1
  DATABASE_URL="$fresh" npm run migrate > "$receipt/fresh-migrate.log" 2>&1
  DATABASE_URL="$legacy" npm run migrate > "$receipt/upgrade-migrate.log" 2>&1
  migration_list "$fresh" > "$receipt/fresh.txt"
  migration_list "$legacy" > "$receipt/legacy-upgraded.txt"
  diff -u "$receipt/fresh.txt" "$receipt/legacy-upgraded.txt"
  DATABASE_URL="$legacy" npm run migrate > "$receipt/repeat-migrate.log" 2>&1
  DATABASE_URL="$fresh" npm run migrate > "$receipt/fresh-repeat-migrate.log" 2>&1
  migration_list "$legacy" > "$receipt/legacy-repeated.txt"
  migration_list "$fresh" > "$receipt/fresh-repeated.txt"
  diff -u "$receipt/legacy-upgraded.txt" "$receipt/legacy-repeated.txt"
  diff -u "$receipt/fresh.txt" "$receipt/fresh-repeated.txt"
  DATABASE_URL="$legacy" ORTH_APPLICATION_DATABASE_URL=$(target orth_legacy_reader legacy) \
    node scripts/acceptance/unified-web-release-legacy.mjs verify > "$receipt/legacy-web.log" 2>&1
  printf 'Fresh and upgraded database migrations agree. Both reruns and legacy account verification passed.\n'
  exit
fi

source scripts/acceptance/issue17-env.sh
[[ $(psql "$DATABASE_URL" -XAtc 'SHOW data_directory') == "$root/.orth-data/pg" ]]
[[ $(psql "$DATABASE_URL" -XAtc "SELECT count(*) FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid()") == 0 ]] || {
  printf 'Stop the replay applications and workers before taking the backup.\n' >&2
  exit 1
}
export ORTH_RELEASE_SNAPSHOT_ID=aj_8ccf6bc8657afcaaa14a3a3e901056fc
node scripts/acceptance/unified-web-release-snapshot.mjs > "$receipt/before.json"
pg_dumpall --database="$DATABASE_URL" --globals-only --no-role-passwords > "$receipt/roles.sql"
pg_dump --dbname="$DATABASE_URL" --format=custom --file="$receipt/database.dump"
tar -cf "$receipt/attachments.tar" -C "$ORTH_DATA_DIR" .
(
  cd "$receipt"
  shasum -a 256 roles.sql database.dump attachments.tar > backup.sha256
  shasum -a 256 -c backup.sha256
)
# Preserve the source bootstrap grantor. initdb has already created this role.
sed '/^CREATE ROLE orth17_owner;$/d' "$receipt/roles.sql" |
  psql "$owner" -Xq -v ON_ERROR_STOP=1 > "$receipt/restore.log" 2>&1
createdb --maintenance-db="$owner" --owner=orth17_owner restored
pg_restore --dbname="$(target orth17_owner restored)" --exit-on-error "$receipt/database.dump" >> "$receipt/restore.log" 2>&1
mkdir "$receipt/attachments"
tar -xf "$receipt/attachments.tar" -C "$receipt/attachments"
ORTH_APPLICATION_DATABASE_URL=$(target orth17_application restored) \
ORTH_GOVERNANCE_DATABASE_URL=$(target orth17_governance restored) \
ORTH_PUBLISHER_DATABASE_URL=$(target orth17_publisher restored) \
ORTH_DATA_DIR="$receipt/attachments" \
  node scripts/acceptance/unified-web-release-snapshot.mjs > "$receipt/restored.json"
diff -u "$receipt/before.json" "$receipt/restored.json"
printf 'Restored application price, governance revision, and official attachment hashes match.\n'
