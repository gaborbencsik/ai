import test from 'node:test';
import assert from 'node:assert/strict';
import { reconstruct } from '../patch.mjs';
test('addition: exact no-newline reconstruction',()=>{const patch='--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n\\ No newline at end of file\n';assert.equal(reconstruct(Buffer.from('old'),patch,'file').toString(),'new');});
test('addition: exact CRLF content records',()=>{const patch='--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\r\n+new\r\n';assert.equal(reconstruct(Buffer.from('old\r\n'),patch,'file').toString(),'new\r\n');});
test('addition: exact multiple hunks',()=>{const patch='--- a/file\n+++ b/file\n@@ -1 +1 @@\n-a\n+A\n@@ -3 +3 @@\n-c\n+C\n';assert.equal(reconstruct(Buffer.from('a\nb\nc\n'),patch,'file').toString(),'A\nb\nC\n');});
test('no-offset-fuzz-or-reset: hunk positions/counts and path exactness',()=>{for(const patch of ['--- a/file\n+++ b/file\n@@ -2 +2 @@\n-a\n+A\n','--- a/file\n+++ b/file\n@@ -1,2 +1,2 @@\n-a\n+A\n','--- a/other\n+++ b/file\n@@ -1 +1 @@\n-a\n+A\n'])assert.throws(()=>reconstruct(Buffer.from('a\nb\n'),patch,'file'),e=>e.code==='patch-mismatch'&&e.exitCode===1);});
test('addition: large untouched line prefix avoids call-argument bounds',()=>{const base='a\n'.repeat(200000)+'old\n';const patch='--- a/file\n+++ b/file\n@@ -200001 +200001 @@\n-old\n+new\n';const result=reconstruct(Buffer.from(base),patch,'file');assert.equal(result.toString(),'a\n'.repeat(200000)+'new\n');});
