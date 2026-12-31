'use strict';

// Turns the Alumnx AI Labs knowledge base document into retrieval chunks.
// Run with: npm run build:kb
// The output (kb/chunks.json) is committed, so the deployed app does no
// document processing at request time and needs no embedding service.

const fs = require('fs');
const path = require('path');

const SOURCE = path.join(__dirname, '..', 'kb', 'alumnx-kb.txt');
const OUT = path.join(__dirname, '..', 'kb', 'chunks.json');
const TARGET = 900;
const MAX = 1400;

const HEADING = /^(\d+(\.\d+)*\.\s+\S.*|[A-Z][A-Z &\-\/]{8,})$/;

function isHeading(line) {
  const t = line.trim();
  if (!t || t.length > 90) return false;
  if (!HEADING.test(t)) return false;
  if (/[.!?]$/.test(t)) return false;
  if (/\d/.test(t) && !/^\d+(\.\d+)*\./.test(t)) return false;
  return true;
}

const raw = fs.readFileSync(SOURCE, 'utf8');
const lines = raw.split(/\r?\n/).map((l) => l.replace(/\s+$/, ''));

const blocks = [];
let section = 'Alumnx AI Labs overview';
let buffer = [];

function flush() {
  const text = buffer.join('\n').trim();
  if (text.length > 40) blocks.push({ section, text });
  buffer = [];
}

for (const line of lines) {
  if (!line.trim()) {
    buffer.push('');
    continue;
  }
  if (isHeading(line)) {
    flush();
    section = line.trim().replace(/\s+/g, ' ');
    continue;
  }
  buffer.push(line);
}
flush();

// Split any block that is too long on paragraph boundaries so a chunk stays a
// readable unit and the prompt context stays small.
// A single paragraph can be far longer than a useful chunk, so break it on
// sentence boundaries before the block loop sees it.
function splitLong(para) {
  if (para.length <= MAX) return [para];
  const sentences = para.match(/[^.!?]+[.!?]+\s*|[^.!?]+$/g) || [para];
  const out = [];
  let current = '';
  for (const sentence of sentences) {
    if (current && current.length + sentence.length > TARGET) {
      out.push(current.trim());
      current = '';
    }
    current += sentence;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

const chunks = [];
for (const block of blocks) {
  const paragraphs = block.text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap(splitLong);
  let current = '';
  for (const para of paragraphs) {
    if (current && current.length + para.length > MAX) {
      chunks.push({ section: block.section, text: current.trim() });
      current = '';
    }
    current += (current ? '\n\n' : '') + para;
    if (current.length >= TARGET) {
      chunks.push({ section: block.section, text: current.trim() });
      current = '';
    }
  }
  if (current.trim()) chunks.push({ section: block.section, text: current.trim() });
}

const withIds = chunks.map((c, i) => ({ id: `kb-${String(i + 1).padStart(3, '0')}`, section: c.section, text: c.text }));
fs.writeFileSync(OUT, JSON.stringify(withIds, null, 1));
const sections = [...new Set(withIds.map((c) => c.section))];
console.log(`chunks: ${withIds.length}, sections: ${sections.length}, avg chars: ${Math.round(withIds.reduce((a, c) => a + c.text.length, 0) / withIds.length)}`);
console.log(sections.slice(0, 12).join('\n'));
