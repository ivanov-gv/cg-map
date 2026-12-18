#!/bin/sh
set -eu

script_directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
module_directory=$(dirname "$script_directory")
pg_bin=${PG_BIN:-}

if [ -z "$pg_bin" ]; then
	for candidate in $(printf '%s\n' /usr/lib/postgresql/*/bin | sort -Vr); do
		if [ -x "$candidate/initdb" ]; then
			pg_bin=$candidate
			break
		fi
	done
fi

if [ -z "$pg_bin" ] || [ ! -x "$pg_bin/initdb" ] || [ ! -x "$pg_bin/pg_ctl" ]; then
	if [ -n "${CI:-}" ]; then
		printf '%s\n' 'PostgreSQL server tools not found; set PG_BIN to the PostgreSQL bin directory' >&2
		exit 1
	fi
	printf '%s\n' 'skipped: PostgreSQL server tools not found; set PG_BIN to the PostgreSQL bin directory'
	exit 0
fi

if [ -x "$pg_bin/createdb" ]; then
	createdb_command=$pg_bin/createdb
elif command -v createdb >/dev/null 2>&1; then
	createdb_command=$(command -v createdb)
else
	if [ -n "${CI:-}" ]; then
		printf '%s\n' 'PostgreSQL createdb client not found' >&2
		exit 1
	fi
	printf '%s\n' 'skipped: PostgreSQL createdb client not found'
	exit 0
fi

if [ -x "$pg_bin/psql" ]; then
	psql_command=$pg_bin/psql
elif command -v psql >/dev/null 2>&1; then
	psql_command=$(command -v psql)
else
	if [ -n "${CI:-}" ]; then
		printf '%s\n' 'PostgreSQL psql client not found' >&2
		exit 1
	fi
	printf '%s\n' 'skipped: PostgreSQL psql client not found'
	exit 0
fi

temporary_directory=$(mktemp -d "${TMPDIR:-/tmp}/cg-map-postgres.XXXXXX")
data_directory=$temporary_directory/data
socket_directory=$temporary_directory/socket
infra_config=$temporary_directory/encore-infra.json
postgres_started=false

cleanup() {
	if [ "$postgres_started" = true ]; then
		if ! "$pg_bin/pg_ctl" -D "$data_directory" -m fast -w stop >/dev/null; then
			"$pg_bin/pg_ctl" -D "$data_directory" -m immediate -w stop >/dev/null
		fi
	fi
	rm -rf "$temporary_directory"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p "$socket_directory"
"$pg_bin/initdb" -D "$data_directory" --no-locale --encoding=UTF8 --auth=trust --username=postgres
port=$(python3 -c 'import socket; server = socket.socket(); server.bind(("127.0.0.1", 0)); print(server.getsockname()[1]); server.close()')
"$pg_bin/pg_ctl" -D "$data_directory" -l "$temporary_directory/postgres.log" \
	-o "-h 127.0.0.1 -p $port -k $socket_directory" -w start
postgres_started=true
"$createdb_command" --host=127.0.0.1 --port="$port" --username=postgres live
for migration in "$module_directory"/live/migrations/*.up.sql; do
	"$psql_command" --host=127.0.0.1 --port="$port" --username=postgres \
		--dbname=live --set=ON_ERROR_STOP=1 --file="$migration"
done

printf '%s\n' \
	"{\"metadata\":{\"app_id\":\"cg-map-test\",\"env_name\":\"local\",\"env_type\":\"development\",\"cloud\":\"local\"},\"hosted_services\":[\"live\"],\"sql_servers\":[{\"host\":\"127.0.0.1:$port\",\"tls_config\":{\"disabled\":true},\"databases\":{\"live\":{\"username\":\"postgres\",\"password\":\"x\"}}}]}" \
	> "$infra_config"

cd "$module_directory"
ENCORE_INFRA_CONFIG_PATH="$infra_config" go test -count=1 -race ./...