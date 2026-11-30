import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slipSignature, copyState, COPY_STAKE_DEFAULT } from '../src/lib/proto/bets.js';

test('slipSignature: 레그 순서·타입과 무관하게 같은 조합이면 같은 서명', () => {
  const a = slipSignature([{ game_id: 12, pick_idx: 0 }, { game_id: 5, pick_idx: 2 }]);
  const b = slipSignature([{ game_id: '5', pick_idx: '2' }, { game_id: 12, pick_idx: 0 }]);
  assert.equal(a, b);
  assert.notEqual(a, slipSignature([{ game_id: 12, pick_idx: 1 }, { game_id: 5, pick_idx: 2 }])); // 선택지 다르면 다른 조합
  assert.notEqual(a, slipSignature([{ game_id: 12, pick_idx: 0 }])); // 부분집합은 다른 조합
  assert.equal(slipSignature(null), '');
});

test('copyState: 모든 레그가 킥오프 전·결과 없음일 때만 open', () => {
  const now = Date.parse('2026-11-30T05:00:00Z');
  const g = (iso, result_idx = null) => ({ game: { game_ts: iso, result_idx } });
  assert.equal(copyState({ legs: [g('2026-11-30T10:00:00Z'), g('2026-12-01T01:00:00Z')] }, now), 'open');
  assert.equal(copyState({ legs: [g('2026-11-30T04:59:00Z'), g('2026-12-01T01:00:00Z')] }, now), 'closed'); // 한 경기 시작
  assert.equal(copyState({ legs: [g('2026-12-01T01:00:00Z', 0)] }, now), 'closed'); // 결과 확정
  assert.equal(copyState({ legs: [g(null)] }, now), 'closed'); // 킥오프 모름
  assert.equal(copyState({ legs: [] }, now), 'closed');
});

test('COPY_STAKE_DEFAULT: 1만원, 100원 단위', () => {
  assert.equal(COPY_STAKE_DEFAULT, 10000);
});
