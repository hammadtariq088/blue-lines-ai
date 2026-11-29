import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';

const routes = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/widget.js': ['widget.js', 'text/javascript; charset=utf-8'],
};
await access(new URL('../dist/index.html', import.meta.url));
const server = createServer((req, res) => {
    const file = req.method === 'GET' && Object.hasOwn(routes, req.url) ? routes[req.url] : undefined;
    if (!file) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    createReadStream(new URL('../dist/' + file[0], import.meta.url)).on('error', () => res.destroy()).pipe(res);
});
const port = Number(process.env.WIDGET_DEMO_PORT ?? 4176);
server.listen(port, '127.0.0.1', () => console.info(`Widget demo running at http://127.0.0.1:${port}`));
