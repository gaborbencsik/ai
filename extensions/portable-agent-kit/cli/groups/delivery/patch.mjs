import { fail } from '../../common/core.mjs';
// Exact UTF-8 unified hunks only. No searching for context, offsets, fuzz, three-way or retries.
export function reconstruct(preimage, patch, member) {
  if (typeof patch !== 'string' || patch.includes('\0')) fail('patch-mismatch', 'Unsupported exact patch serialization', 1);
  let original; try { original = new TextDecoder('utf-8',{fatal:true}).decode(preimage); } catch { fail('patch-mismatch','Binary patch reconstruction unsupported',1); }
  const source = original.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const lines = patch.split('\n'); if (lines.at(-1)==='') lines.pop();
  if (lines[0] !== `--- a/${member}` || lines[1] !== `+++ b/${member}`) fail('patch-mismatch','Patch path must match exact approved member',1);
  let i=2; let cursor=0; const output=[]; let hunks=0;
  while(i<lines.length) {
    const header=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++]); if(!header) fail('patch-mismatch','Malformed exact hunk',1);
    const oldStart=Number(header[1]), oldCount=Number(header[2]??1), newStart=Number(header[3]), newCount=Number(header[4]??1);
    if([oldStart,oldCount,newStart,newCount].some(n=>!Number.isSafeInteger(n))) fail('patch-mismatch','Invalid hunk coordinates',1);
    const start=oldCount===0?oldStart:oldStart-1;
    if(start<cursor || start>source.length) fail('patch-mismatch','Overlapping or out-of-range hunk',1);
    for (let n=cursor;n<start;n++) output.push(source[n]); cursor=start;
    if((newCount===0?newStart:newStart-1)!==output.length) fail('patch-mismatch','Hunk position requires offset',1);
    let removed=0,added=0;
    while(i<lines.length&&!lines[i].startsWith('@@ ')) {
      const line=lines[i++]; const kind=line[0]; if(![' ','-','+'].includes(kind)) fail('patch-mismatch','Unsupported patch record',1);
      let value=line.slice(1)+'\n'; if(lines[i]==='\\ No newline at end of file') { value=value.slice(0,-1); i++; }
      if(kind!=='+' ) { if(source[cursor]!==value) fail('patch-mismatch','Exact hunk preimage/context mismatch; no offset or fuzz',1); cursor++; removed++; }
      if(kind!=='-') { output.push(value); added++; }
    }
    if(removed!==oldCount || added!==newCount) fail('patch-mismatch','Hunk count mismatch',1); hunks++;
  }
  if(!hunks) fail('patch-mismatch','Explicit reconstruction hunk required',1);
  for (let n=cursor;n<source.length;n++) output.push(source[n]); return Buffer.from(output.join(''));
}
