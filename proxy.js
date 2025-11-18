// proxy.js
import express from 'express';
import cors from 'cors';
import fetch from 'node-fetch';

const app = express();
app.use(cors());

// Catch ALL methods under /api (GET, POST, etc.)
app.use('/api', async (req, res) => {
  const upstreamPath = req.originalUrl.replace(/^\/api/, ''); // keep query string
  const targetUrl = 'https://api.the-odds-api.com' + upstreamPath;

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers: {
        // forward minimal headers (avoid origin)
        'accept': req.headers['accept'] || '*/*',
      }
    });

    const text = await upstream.text();
    res.status(upstream.status);
    // set JSON content type if applicable
    const ct = upstream.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      res.set('content-type', ct);
      return res.send(text);
    }
    // otherwise send as text
    res.send(text);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.listen(4000, () => {
  console.log('Proxy on http://localhost:4000 (forwarding /api → https://api.the-odds-api.com)');
});
