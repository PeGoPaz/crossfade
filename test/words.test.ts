import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { count } from '../src/words.ts';

describe('counting words', () => {
  test('one uses the singular form', () => {
    assert.equal(count(1, 'track'), '1 track');
  });

  test('anything else uses the plural form', () => {
    assert.equal(count(2, 'track'), '2 tracks');
    assert.equal(count(0, 'track'), '0 tracks');
  });

  test('a custom plural form is used when given', () => {
    assert.equal(count(1, 'person', 'people'), '1 person');
    assert.equal(count(3, 'person', 'people'), '3 people');
  });
});
