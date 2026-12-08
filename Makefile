PYTHON ?= python3

.PHONY: verify verify-strict build pack-web docs lint-ui repo-check release-dry release

verify:
	$(PYTHON) tools/verify.py fast

verify-strict:
	$(PYTHON) tools/verify.py fast --strict

build:
	npm run components:build
	npm run build

pack-web:
	npm run pack:web

docs:
	$(PYTHON) tools/build_manual.py
	$(PYTHON) tools/build_quickstart.py

lint-ui:
	node tools/ui-lint.mjs src/client

repo-check:
	$(PYTHON) tools/repo-check.py --strict

release-dry:
	$(PYTHON) tools/release_github.py --dry-run

release:
	$(PYTHON) tools/release_github.py
