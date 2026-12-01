import assert from 'node:assert/strict'
import test from 'node:test'
import { newsletterContactBlocks } from '../../shared/billing-model.ts'

test('newsletter billing includes 1,000 contacts and rounds additional contacts up to 1,000-contact blocks', () => {
  for (const [contacts, blocks] of [[0, 0], [999, 0], [1000, 0], [1001, 1], [1999, 1], [2000, 1], [2001, 2], [10000, 9]]) {
    assert.equal(newsletterContactBlocks(contacts!), blocks, `${contacts} retained contacts`)
  }
})

test('newsletter billing rejects missing, fractional, negative and unsafe contact counts', () => {
  for (const contacts of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => newsletterContactBlocks(contacts), /nonnegative integer/)
  }
})
