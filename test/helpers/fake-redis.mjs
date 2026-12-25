import { createServer } from 'node:net';

// Tests only: enough of the Redis protocol for the real client, with hang/stop for outages.
// Bytes are kept as latin1, because the protocol counts bytes and not characters.
export async function fakeRedis(t, port = 0) {
  const store = new Map(),
    sockets = new Set(),
    state = { hang: false };
  const bulk = (value) =>
    value === undefined ? '$-1\r\n' : '$' + value.length + '\r\n' + value + '\r\n';
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket)).on('error', () => {});
    let buffer = '';
    socket.setEncoding('latin1').on('data', (chunk) => {
      buffer += chunk;
      for (let match; (match = /^\*(\d+)\r\n/.exec(buffer));) {
        let at = match[0].length;
        const args = [];
        while (args.length < Number(match[1])) {
          const size = /^\$(\d+)\r\n/.exec(buffer.slice(at));
          if (!size || buffer.length < at + size[0].length + Number(size[1]) + 2) return;
          at += size[0].length;
          args.push(buffer.slice(at, at + Number(size[1])));
          at += Number(size[1]) + 2;
        }
        buffer = buffer.slice(at);
        if (state.hang) continue;
        const [name, key, value, ex, seconds] = args;
        if (name === 'HELLO') socket.write('%1\r\n' + bulk('proto') + ':3\r\n');
        else if (name === 'GET') socket.write(bulk(store.get(key)?.value), 'latin1');
        else {
          if (name === 'SET') store.set(key, { value, ex, seconds });
          socket.write('+OK\r\n');
        }
      }
    });
  });
  const stop = () =>
    new Promise((resolve) => {
      server.close(resolve);
      for (const socket of sockets) socket.destroy();
    });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  t.after(stop);
  return {
    store,
    state,
    stop,
    port: server.address().port,
    url: 'redis://127.0.0.1:' + server.address().port,
  };
}
