ROOT := ..
PYTHON ?= python3
CONTRACTS_DIRECTORY := $(CURDIR)/node_modules/@ivanov-gv/map-contracts

.PHONY: verify lint check check-topology build-data build-fixture-archive test python-test python-check

verify: lint check test python-test python-check check-topology

lint:
	npx --no-install eslint tools tests eslint.config.mjs

check:
	npm run -s check

# Canonical validation includes the Shapely-backed owner geometry checks.
check-topology: check

build-data:
	cd $(ROOT) && node data/tools/build-canonical-archive.mjs --source-directory "$(abspath sources)" \
	  --output-directory "$(abspath artifacts)" --contracts-directory "$(CONTRACTS_DIRECTORY)" --python $(PYTHON)

build-fixture-archive:
	$(if $(strip $(BUNDLE)),,$(error Set BUNDLE to a canonical fixture directory))
	$(if $(strip $(OUTPUT)),,$(error Set OUTPUT to a new empty directory under the system temp directory))
	cd $(ROOT) && node data/tools/build-canonical-archive.mjs --fixture-bundle "$(abspath $(BUNDLE))" \
	  --output-directory "$(abspath $(OUTPUT))" --contracts-directory "$(CONTRACTS_DIRECTORY)" \
	  --python $(PYTHON)

test:
	cd $(ROOT) && node --test data/tests/*.test.mjs

python-check:
	cd $(ROOT) && python3 -m py_compile data/tools/*.py data/tools/osm_extract/*.py data/tools/relief/*.py

python-test:
	cd $(ROOT) && python3 -m unittest discover -s data/tests -p 'test_*.py'
