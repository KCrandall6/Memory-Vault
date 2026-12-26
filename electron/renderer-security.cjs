const path = require('node:path');

function sameDocument(candidate, trusted) {
  try {
    const url = new URL(candidate);
    const expected = new URL(trusted);
    url.hash = '';
    expected.hash = '';
    return url.href === expected.href;
  } catch {
    return false;
  }
}

function isTrustedSender(event, contents, trustedUrl) {
  const frame = event.senderFrame;
  const main = contents?.mainFrame;
  return Boolean(main && frame && event.sender === contents && !frame.parent &&
    frame.processId === main.processId && frame.routingId === main.routingId &&
    sameDocument(frame.url, trustedUrl));
}

function isInside(folder, target) {
  const relative = path.relative(folder, target);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function validId(value) {
  return (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) &&
    Number.isSafeInteger(Number(value)) && Number(value) > 0;
}

function safePayload(args) {
  let items = 0;
  function valid(value, depth) {
    if (++items > 5000 || depth > 6) return false;
    if (value == null || typeof value === 'boolean') return true;
    if (typeof value === 'string') return value.length <= 32000 && !value.includes('\0');
    if (typeof value === 'number') return Number.isFinite(value);
    if (Array.isArray(value)) return value.length <= 500 && value.every(item => valid(item, depth + 1));
    if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
    return Object.entries(value).every(([key, item]) => key.length <= 80 && valid(item, depth + 1));
  }
  return args.length <= 3 && args.every(value => valid(value, 0));
}

module.exports = { sameDocument, isTrustedSender, isInside, validId, safePayload };
