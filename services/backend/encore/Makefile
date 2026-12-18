ROOT := ../../..
# Go 1.26 CI needs the Encore module's Go 1.27.4 toolchain.
export GOTOOLCHAIN := auto
export GOLANGCI_LINT_CACHE ?= $(abspath $(ROOT)/.build/golangci-lint-cache)
GOLANGCI_LINT := go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@v2.16.0

.PHONY: check format-check vet lint test build

check: format-check vet lint test build

format-check:
	@unformatted=$$(gofmt -l .) && if [ -n "$$unformatted" ]; then echo "gofmt needed (run gofmt -w):" >&2; echo "$$unformatted" >&2; exit 1; fi

vet:
	go vet ./...
	go vet -tags realredis ./...

lint:
	$(GOLANGCI_LINT) run --build-tags realredis ./...

test:
	sh tools/test-with-redis.sh

build:
	mkdir -p $(ROOT)/.build
	go build -o $(ROOT)/.build/encore-live ./live