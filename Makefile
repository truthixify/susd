.PHONY: setup build dev dev\:web test e2e lint fmt fmt-check ci clean testnet-init testnet-status testnet-fund-hub testnet-verify

setup:
	npm ci

build:
	npm run build

dev:
	npm run dev

dev\:web:
	npm run dev:web

test:
	npm test

e2e:
	npm run test:e2e

lint:
	npm run lint

fmt:
	npm run fmt

fmt-check:
	npm run fmt:check

ci: fmt-check lint test build

clean:
	rm -rf dist www/dist node_modules www/node_modules

testnet-init: build
	node scripts/testnet-bootstrap.mjs init $(ARGS)

testnet-status: build
	node scripts/testnet-bootstrap.mjs status $(ARGS)

testnet-fund-hub: build
	node scripts/testnet-bootstrap.mjs fund-hub $(ARGS)

testnet-verify: build
	node scripts/testnet-bootstrap.mjs verify $(ARGS)
