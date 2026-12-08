// Hermetic sandbox validation helper; never registered or selected by a tool.
import fs from 'node:fs';
import net from 'node:net';
const outcomes = {};
try { fs.writeFileSync(`${process.argv[2]}/must-not-exist`, 'forbidden'); outcomes.write = 'ALLOWED'; } catch (e) { outcomes.write = e.code; }
try { fs.readFileSync(process.argv[3]); outcomes.outside = 'ALLOWED'; } catch (e) { outcomes.outside = e.code; }
outcomes.network = await new Promise(resolve => {
  const socket = net.connect({ host: '127.0.0.1', port: 9 });
  socket.on('error', e => resolve(e.code)); socket.on('connect', () => { socket.destroy(); resolve('ALLOWED'); });
  socket.setTimeout(2000, () => { socket.destroy(); resolve('TIMEOUT'); });
});
console.log(JSON.stringify(outcomes));
