const http = require('http'), fs = require('fs'), chat = require('./api/chat.js');
http.createServer((req, res) => {
  if (req.url === '/api/chat') {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 20000) req.destroy(); });
    req.on('end', () => {
      try { req.body = JSON.parse(body || '{}'); } catch { req.body = {}; }
      res.status = c => { res.statusCode = c; return res; };
      res.json = o => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
      chat(req, res);
    });
    return;
  }
  const file = req.url === '/report.pdf' ? 'report.pdf' : 'index.html';
  fs.readFile(__dirname + '/' + file, (err, data) => {
    if (err) { res.statusCode = 404; return res.end('File not found'); }
    res.setHeader('Content-Type', file.endsWith('.pdf') ? 'application/pdf' : 'text/html; charset=utf-8');
    res.end(data);
  });
}).listen(3000, '127.0.0.1', () => console.log('Open http://localhost:3000'));
