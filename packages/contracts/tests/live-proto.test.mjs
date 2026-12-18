import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const liveProto = readFileSync(new URL('../proto/cgmap/live/v1/live.proto', import.meta.url), 'utf8');

test('live protocol streams full states and accepts home-server reports', () => {
  assert.match(
    liveProto,
    /rpc Watch\(WatchRequest\) returns \(stream WatchResponse\)\s*\{\s*option idempotency_level = NO_SIDE_EFFECTS;/
  );
  assert.match(
    liveProto,
    /rpc SubmitReport\(SubmitReportRequest\) returns \(SubmitReportResponse\)/
  );
});