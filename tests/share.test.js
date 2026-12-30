import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const tag = name => page.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`))?.[1];

test('a shared link shows the title and a picture that exists at the size it claims', async () => {
  const words = 'Send An Anonymous Message Directly To My Receipt Printer';
  assert.equal(tag('og:title'), words);
  assert.equal(tag('description'), words);
  assert.equal(tag('twitter:card'), 'summary_large_image');
  const picture = new URL(tag('og:image'));
  assert.equal(picture.origin, 'https://receipts.cafe');
  const png = await readFile(new URL(`../public${picture.pathname}`, import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  assert.equal(tag('og:image:width'), '1200');
  assert.equal(tag('og:image:height'), '630');
});
