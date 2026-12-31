ROOT := ../..
# A separate origin keeps this preview outside the public app's service worker. Override with PORT=...
PORT ?= $(shell node $(ROOT)/platform/tools/dev-port.mjs --app editor)
E2E_ARGS ?=
# Every editor build uses this app's pinned core, data and contracts.
PINNED_DATA_ROOT = $(shell node tests/pinned-data.mjs)
PINNED_CONTRACTS_ROOT = $(shell node tests/pinned-contracts.mjs)
PINNED_CORE_ROOT = $(shell node tests/pinned-core.mjs)
verify test e2e e2e-built build-release: export MAP_DATA_ROOT = $(if $(PINNED_DATA_ROOT),$(PINNED_DATA_ROOT),$(error Cannot resolve @ivanov-gv/map-data; run make setup))
verify test e2e e2e-built build-release: export MAP_CONTRACTS_ROOT = $(if $(PINNED_CONTRACTS_ROOT),$(PINNED_CONTRACTS_ROOT),$(error Cannot resolve @ivanov-gv/map-contracts; run make setup))
verify test e2e e2e-built build-release: export MAP_CORE_ROOT = $(if $(PINNED_CORE_ROOT),$(PINNED_CORE_ROOT),$(error Cannot resolve @ivanov-gv/map-core; run make setup))
# Stays fixed: the browser ties an installed app to its origin, and a new port would be a new app.
LAN_PORT ?= 8443
LAN_TLS := $(ROOT)/.build/lan-tls

.PHONY: verify lint test build build-release dev lan e2e e2e-built measure-datasets

verify: lint build test

lint:
	npm run lint

# Some tests read the built data, and an old build would let them pass for code that is gone.
test: build
	npm test

build:
	npm run build

# What a release ships: the exact core, data and contracts this app pins.
build-release:
	EDITOR_RELEASE=1 npm run build

dev: build
	python3 $(ROOT)/platform/tools/serve.py --port $(PORT) --app editor

# Serves the installable editor to this LAN over HTTPS. See README.md, "Install on your devices".
lan: build
	python3 $(ROOT)/platform/tools/lan_certificate.py --output-directory $(LAN_TLS) --install-port $(LAN_PORT)
	python3 $(ROOT)/platform/tools/serve.py --host 0.0.0.0 --port $(LAN_PORT) --app editor --tls-directory $(LAN_TLS)

# Builds this app first, then runs its browser tests.
e2e:
	npm run test:e2e -- $(E2E_ARGS)

# Reuses the artifact from a successful build, as CI does after verify.
e2e-built:
	npm run test:e2e:built -- $(E2E_ARGS)

# How startup and mode switches grow with source size, in a real browser. See README.md, "Larger datasets".
measure-datasets: build
	node tools/measure-datasets.mjs
