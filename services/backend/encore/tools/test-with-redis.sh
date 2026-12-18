#!/bin/sh
set -eu

script_directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
module_directory=$(dirname "$script_directory")
redis_server=${REDIS_SERVER:-}

if [ -z "$redis_server" ] && command -v redis-server >/dev/null 2>&1; then
	redis_server=$(command -v redis-server)
fi

use_docker=false
if [ -z "$redis_server" ] || [ ! -x "$redis_server" ]; then
	if [ -n "${CI:-}" ]; then
		if ! command -v docker >/dev/null 2>&1; then
			printf '%s\n' 'redis-server and docker not found; set REDIS_SERVER or enable Docker in CI' >&2
			exit 1
		fi
		use_docker=true
	else
		printf '%s\n' 'skipped: redis-server not found; set REDIS_SERVER to the redis-server binary'
		exit 0
	fi
fi

temporary_directory=$(mktemp -d "${TMPDIR:-/tmp}/cg-map-redis.XXXXXX")
infra_config=$temporary_directory/encore-infra.json
redis_pid=""
container_id=""

cleanup() {
	if [ -n "$redis_pid" ]; then
		kill "$redis_pid" >/dev/null 2>&1 || true
		wait "$redis_pid" 2>/dev/null || true
	fi
	if [ -n "$container_id" ]; then
		docker rm -f "$container_id" >/dev/null 2>&1 || true
	fi
	rm -rf "$temporary_directory"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

port=$(python3 -c 'import socket; server = socket.socket(); server.bind(("127.0.0.1", 0)); print(server.getsockname()[1]); server.close()')

if [ "$use_docker" = true ]; then
	container_id=$(docker run --rm -d -p "127.0.0.1:$port:6379" redis:8.0-alpine)
else
	"$redis_server" \
		--bind 127.0.0.1 \
		--port "$port" \
		--dir "$temporary_directory" \
		--logfile "$temporary_directory/redis.log" \
		--save '' \
		--appendonly no &
	redis_pid=$!
fi

python3 - "$port" <<'PY'
import socket
import sys
import time

port = int(sys.argv[1])
deadline = time.monotonic() + 10.0
last_error = None
while time.monotonic() < deadline:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5) as client:
            client.sendall(b"*1\r\n$4\r\nPING\r\n")
            if client.recv(64).startswith(b"+PONG"):
                sys.exit(0)
    except OSError as error:
        last_error = error
    time.sleep(0.05)

raise SystemExit(f"Redis on 127.0.0.1:{port} did not become ready: {last_error}")
PY

printf '%s\n' \
	"{\"metadata\":{\"app_id\":\"cg-map-test\",\"env_name\":\"local\",\"env_type\":\"development\",\"cloud\":\"local\"},\"hosted_services\":[\"live\"],\"redis\":{\"live\":{\"host\":\"127.0.0.1:$port\",\"database_index\":0,\"tls_config\":{\"disabled\":true}}}}" \
	> "$infra_config"

cd "$module_directory"
ENCORE_INFRA_CONFIG_PATH="$infra_config" go test -tags realredis -count=1 -race ./...
