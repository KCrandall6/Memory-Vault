const assert = require('node:assert/strict');
const { test } = require('node:test');
const { sameDocument, isTrustedSender, isInside, validId, safePayload } = require('../electron/renderer-security.cjs');

test('only the expected application document and its hash routes match', () => {
  const trusted = 'file:///C:/scratch/app/dist/index.html';
  assert.equal(sameDocument(trusted + '#/vault-settings', trusted), true);
  assert.equal(sameDocument(trusted + '?other=true', trusted), false);
  assert.equal(sameDocument('https://example.invalid', trusted), false);
  assert.equal(sameDocument('file:///C:/scratch/another.html', trusted), false);
});

test('only the intended top-level web contents can send IPC', () => {
  const trusted = 'file:///C:/scratch/app/dist/index.html';
  const contents = { mainFrame: { processId: 1, routingId: 2 } };
  const frame = { parent: null, processId: 1, routingId: 2, url: trusted + '#/upload' };
  assert.equal(isTrustedSender({ sender: contents, senderFrame: frame }, contents, trusted), true);
  assert.equal(isTrustedSender({ sender: {}, senderFrame: frame }, contents, trusted), false);
  assert.equal(isTrustedSender({ sender: contents, senderFrame: null }, contents, trusted), false);
  assert.equal(isTrustedSender({ sender: contents, senderFrame: { ...frame, parent: {} } }, contents, trusted), false);
  assert.equal(isTrustedSender({ sender: contents, senderFrame: { ...frame, url: 'https://example.invalid' } }, contents, trusted), false);
});

test('IPC accepts normal media metadata and rejects invalid identifiers and oversized values', () => {
  assert.equal(safePayload([{ operationId: 'local', metadata: { title: 'Scratch', tags: [{ id: -1, name: 'Trip' }] } }]), true);
  assert.equal(safePayload([{ title: 'x'.repeat(32001) }]), false);
  assert.equal(safePayload([{ tags: Array(501).fill('x') }]), false);
  assert.equal(safePayload([{ filePath: 'invalid\0file' }]), false);
  assert.equal(safePayload([{ ratio: Infinity }]), false);
  assert.equal(validId(21), true);
  assert.equal(validId('21'), true);
  assert.equal(validId(-1), false);
  assert.equal(validId('2.5'), false);
});

test('archive containment excludes the root, sibling prefixes and traversal', () => {
  const path = require('node:path');
  const root = path.resolve('scratch', 'archive');
  assert.equal(isInside(root, path.join(root, 'photo.png')), true);
  assert.equal(isInside(root, root), false);
  assert.equal(isInside(root, path.join(root, '..', 'archive-other', 'photo.png')), false);
});
