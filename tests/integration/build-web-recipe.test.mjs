import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const makefile = fs.readFileSync(new URL('../Makefile', import.meta.url), 'utf8');

test('the Web artifact build resolves Web’s pinned data and contracts packages', () => {
  assert.match(
    makefile,
    /^PINNED_DATA_ROOT = \$\$\(node .*apps\/web\/tests\/pinned-data\.mjs\)\)$/m
  );
  assert.match(
    makefile,
    /^PINNED_CONTRACTS_ROOT = \$\$\(node .*apps\/web\/tests\/pinned-contracts\.mjs\)\)$/m
  );
  assert.match(
    makefile,
    /^build-web:\n\tMAP_DATA_ROOT="\$\(PINNED_DATA_ROOT\)" MAP_CONTRACTS_ROOT="\$\(PINNED_CONTRACTS_ROOT\)" \$\(MAKE\) --no-print-directory -C \$\(ROOT\)\/apps\/web build-pinned-core$/m
  );
});
