ROOT := ..
PYTHON ?= python3

.PHONY: verify lint check check-topology build-data build-canonical-archive build-fixture-archive build-relief apply-changeset reapply-corrections test python-test python-check transit-routes stage-canonical

verify: lint check test python-test python-check check-topology

lint:
	npx --no-install eslint tools tests eslint.config.mjs

check:
	npm run -s check

# GIS topology is a separate, Shapely-backed check; structural check-data stays dependency-free.
check-topology:
	cd $(ROOT) && python3 data/tools/check-shared-edges.py

build-data:
	npm run build

# Build a separate canonical archive candidate and comparison report; never adopt it.
build-canonical-archive:
	$(if $(strip $(CANDIDATE)),,$(error Set CANDIDATE to a completed canonical staging directory))
	$(if $(strip $(OUTPUT)),,$(error Set OUTPUT to a new empty directory under the system temp directory))
	cd $(ROOT) && node data/tools/build-canonical-archive.mjs --candidate "$(abspath $(CANDIDATE))" \
	  --output-directory "$(abspath $(OUTPUT))" --contracts-directory "$(abspath $(ROOT)/packages/contracts)" \
	  --python $(PYTHON)

build-fixture-archive:
	$(if $(strip $(BUNDLE)),,$(error Set BUNDLE to a canonical fixture directory))
	$(if $(strip $(OUTPUT)),,$(error Set OUTPUT to a new empty directory under the system temp directory))
	cd $(ROOT) && node data/tools/build-canonical-archive.mjs --fixture-bundle "$(abspath $(BUNDLE))" \
	  --output-directory "$(abspath $(OUTPUT))" --contracts-directory "$(abspath $(ROOT)/packages/contracts)" \
	  --python $(PYTHON)

# Rebuilds the five reviewed relief sources from external inputs outside Git.
build-relief:
	cd $(ROOT) && $(PYTHON) data/tools/build-relief.py

# Applies a reviewed editor export to data/sources: make -C data apply-changeset CHANGESET=<absolute path>. Never commits.
apply-changeset:
	$(if $(CHANGESET),,$(error Set CHANGESET to the absolute path of a changeset file))
	cd $(ROOT) && node data/tools/apply-changeset.mjs $(abspath $(CHANGESET)) --contracts-directory $(abspath $(ROOT)/packages/contracts)

# Puts the reviewed corrections back over freshly extracted sources and lists what needs a look. Never commits.
reapply-corrections:
	cd $(ROOT) && node data/tools/reapply-corrections.mjs --contracts-directory $(abspath $(ROOT)/packages/contracts)

# Regenerate transport-stops and transit-routes from current sources.
transit-routes:
	cd $(ROOT) && $(PYTHON) data/tools/enrich_stops.py
	cd $(ROOT) && $(PYTHON) data/tools/build_transit_routes.py

# Build a separate canonical candidate from committed defaults; never adopt it.
stage-canonical:
	$(if $(strip $(OUTPUT)),,$(error Set OUTPUT to a new empty directory under the system temp directory))
	cd $(ROOT) && PYTHONPATH=. $(PYTHON) data/tools/stage-canonical-candidate.py --output-directory "$(abspath $(OUTPUT))"

test:
	cd $(ROOT) && node --test data/tests/*.test.mjs

python-check:
	cd $(ROOT) && python3 -m py_compile data/tools/*.py data/tools/osm_extract/*.py data/tools/relief/*.py

python-test:
	cd $(ROOT) && python3 -m unittest discover -s data/tests -p 'test_*.py'
