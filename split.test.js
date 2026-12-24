import test from 'node:test';
import assert from 'node:assert/strict';
import { changeShares, tapShares, sumShares, byPieces, splitCents } from './split.js';

test('jedno dotkniecie bierze calosc, druga osoba dzieli po rowno', () => {
  assert.deepEqual(tapShares({}, 'a'), { a: 1 });
  assert.deepEqual(tapShares({ a: 1 }, 'b'), { a: 1, b: 1 });
  assert.deepEqual(tapShares({ a: 1, b: 1 }, 'a'), { b: 1 });
});

test('3 steki na dwoje: 2 i 1 w strone klikniecia', () => {
  assert.deepEqual(changeShares(3, { a: 1, b: 1 }, 'a', 1), { a: 2, b: 1 });
  assert.deepEqual(changeShares(3, { a: 1, b: 1 }, 'a', -1), { a: 1, b: 2 });
});

test('nowa osoba bierze sztuke od tego, kto ma najwiecej', () => {
  assert.deepEqual(changeShares(6, { a: 4, b: 2 }, 'c', 1), { a: 3, b: 2, c: 1 });
});

test('ostatnia sztuka zdejmuje osobe i trafia do kogos innego', () => {
  assert.deepEqual(changeShares(6, { a: 3, b: 2, c: 1 }, 'c', -1), { a: 3, b: 3 });
});

test('mniej sztuk niz osob i ilosci ulamkowe: udzialy', () => {
  assert.deepEqual(changeShares(2, { a: 1, b: 1, c: 1 }, 'a', 1), { a: 2, b: 1, c: 1 });
  assert.deepEqual(changeShares(2.5, { a: 1, b: 1 }, 'b', 1), { a: 1, b: 2 });
});

test('losowe klikanie nigdy nie psuje podzialu', () => {
  for (const qty of [1, 2, 2.5, 3, 5, 6, 9]) {
    let s = {};
    for (let i = 0; i < 5000; i++) {
      s = changeShares(qty, s, 'abcdef'[Math.floor(Math.random() * 6)], Math.random() < 0.55 ? 1 : -1);
      const v = Object.values(s);
      assert.ok(v.every(x => Number.isInteger(x) && x > 0), JSON.stringify([qty, s]));
      if (byPieces(qty, v.length) && new Set(v).size > 1) assert.equal(sumShares(s), qty, JSON.stringify([qty, s]));
    }
  }
});

test('grosze sumuja sie do calosci', () => {
  assert.deepEqual(splitCents(100, 3), [33.34, 33.33, 33.33]);
  assert.deepEqual(splitCents(-5, 2), [0, 0]);
});
