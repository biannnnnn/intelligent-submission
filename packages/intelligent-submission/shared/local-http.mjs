// Keep the browser origin intact when /api is forwarded between loopback ports.
export function localOnly(req, res, next) {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'DENY');
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host || '')) {
    return res.status(403).send('仅限本机访问。');
  }
  next();
}

export function listen(server, port, name) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(name + '端口配置无效。');
  server.once('error', error => {
    if (error.code !== 'EADDRINUSE') throw error;
    console.error(name + '端口 ' + port + ' 已被占用，请先停止原服务或修改端口。');
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => console.log(name + ' · http://127.0.0.1:' + port));
}
