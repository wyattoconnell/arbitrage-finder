document.addEventListener('DOMContentLoaded', () => {
    // ==== Config ====
    const API_KEY    = '975e5a75f5ee2e679a5ed75cf41a4716';
    const PROXY_BASE = 'http://localhost:4000/api';
    const REGION     = 'us';
    const MARKETS    = ['h2h','spreads','totals'];
    const ODDS_FMT   = 'american';
    const BANKROLL   = 100;
    const MIN_EDGE   = 0.0001;  // show arbs > 0.01%
  
    // 4 leagues
    const SPORT_KEYS = [
      { key: 'basketball_nba',        title: 'NBA'   },
      { key: 'basketball_ncaab',      title: 'NCAAB' },
      { key: 'americanfootball_nfl',  title: 'NFL'   },
      { key: 'americanfootball_ncaaf',title: 'NCAAF' },
      { key: 'icehockey_nhl',title: 'NHL' }
    ];
  
    // ==== DOM ====
    const statusEl  = document.getElementById('status');
    const resultsEl = document.getElementById('results');
    const fetchBtn  = document.getElementById('fetchBtn');
    const setStatus = (msg) => statusEl.textContent = msg;

    const GRACE_MINUTES = 2;

    function isUpcoming(game) {
    const t = new Date(game.commence_time).getTime();
    const now = Date.now();
    return t - now > GRACE_MINUTES * 60 * 1000;
    }

  
    // ==== Fetch ====
    async function fetchJSON(pathAndQuery) {
      const url = `${PROXY_BASE}${pathAndQuery}`;
      const res = await fetch(url, { cache: 'no-store', mode: 'cors' });
      if (!res.ok) {
        const text = await res.text().catch(()=> '');
        throw new Error(`${res.status} ${res.statusText} – ${text}`);
      }
      return res.json();
    }
  
    // ==== Odds helpers ====
    const toDecimal = (american) => {
      if (american == null) return null;
      const a = Number(american);
      if (Number.isNaN(a)) return null;
      return a > 0 ? 1 + a/100 : 1 + 100/Math.abs(a);
    };
    const implied = (dec) => (dec ? 1/dec : null);
    function splitStakes(decimals, total = BANKROLL) {
      const S = decimals.reduce((s,d)=> s + (1/d), 0);
      const payout = total / S;
      const stakes = decimals.map(d => payout / d);
      const profit = payout - total;
      const margin = profit / total; // 1 - S
      return { stakes, payout, profit, margin, S };
    }
  
    // ==== Arb finders ====
    function findH2HArbs(game) {
      const books = game.bookmakers || [];
      const best = {};
      for (const bm of books) {
        const mk = (bm.markets || []).find(m => m.key === 'h2h');
        if (!mk) continue;
        for (const o of (mk.outcomes || [])) {
          if (o?.name == null || o?.price == null) continue;
          const dec = toDecimal(o.price);
          if (!dec) continue;
          const bmName = bm.title || bm.key;
          if (!best[o.name] || dec > best[o.name].dec) {
            best[o.name] = { bm: bmName, dec, price: o.price };
          }
        }
      }
      const arbs = [];
      const home = game.home_team, away = game.away_team;
      if (best[home] && best[away]) {
        const a = best[home], b = best[away];
        const { stakes, payout, profit, margin, S } = splitStakes([a.dec, b.dec]);
        if (S < 1) {
          arbs.push({
            sport: game.sport_key, type: 'H2H (2-way)',
            event: `${home} vs ${away}`, commence: game.commence_time,
            legs: [
              { outcome: home, book: a.bm, american: a.price, decimal: a.dec, imp: implied(a.dec) },
              { outcome: away, book: b.bm, american: b.price, decimal: b.dec, imp: implied(b.dec) },
            ],
            margin, payout, profit, stakes
          });
        }
      }
      if (best[home] && best['Draw'] && best[away]) {
        const a = best[home], d = best['Draw'], b = best[away];
        const { stakes, payout, profit, margin, S } = splitStakes([a.dec, d.dec, b.dec]);
        if (S < 1) {
          arbs.push({
            sport: game.sport_key, type: 'H2H (3-way)',
            event: `${home} vs ${away}`, commence: game.commence_time,
            legs: [
              { outcome: home, book: a.bm, american: a.price, decimal: a.dec, imp: implied(a.dec) },
              { outcome: 'Draw', book: d.bm, american: d.price, decimal: d.dec, imp: implied(d.dec) },
              { outcome: away, book: b.bm, american: b.price, decimal: b.dec, imp: implied(b.dec) },
            ],
            margin, payout, profit, stakes
          });
        }
      }
      return arbs;
    }
  
    function findTotalsArbs(game) {
      const books = game.bookmakers || [];
      const byPoint = new Map(); // point -> { over, under }
      for (const bm of books) {
        const mk = (bm.markets || []).find(m => m.key === 'totals');
        if (!mk) continue;
        for (const o of (mk.outcomes || [])) {
          const dec = toDecimal(o.price);
          if (!dec || o.point == null) continue;
          const key = String(o.point);
          if (!byPoint.has(key)) byPoint.set(key, { over:null, under:null });
          const bucket = byPoint.get(key);
          const bmName = bm.title || bm.key;
          if (/over/i.test(o.name)) {
            if (!bucket.over || dec > bucket.over.dec) bucket.over = { bm: bmName, dec, price:o.price, point:o.point };
          } else if (/under/i.test(o.name)) {
            if (!bucket.under || dec > bucket.under.dec) bucket.under = { bm: bmName, dec, price:o.price, point:o.point };
          }
        }
      }
      const arbs = [];
      byPoint.forEach((v, point) => {
        if (v.over && v.under) {
          const { stakes, payout, profit, margin, S } = splitStakes([v.over.dec, v.under.dec]);
          if (S < 1) {
            arbs.push({
              sport: game.sport_key, type: `Totals @ ${point}`,
              event: `${game.home_team} vs ${game.away_team}`, commence: game.commence_time,
              legs: [
                { outcome: 'Over',  book: v.over.bm,  american: v.over.price,  decimal: v.over.dec,  point: v.over.point,  imp: implied(v.over.dec) },
                { outcome: 'Under', book: v.under.bm, american: v.under.price, decimal: v.under.dec, point: v.under.point, imp: implied(v.under.dec) },
              ],
              margin, payout, profit, stakes
            });
          }
        }
      });
      return arbs;
    }
  
    function findSpreadsArbs(game) {
      const books = game.bookmakers || [];
      const byPoint = new Map(); // point -> { fav, dog }
      for (const bm of books) {
        const mk = (bm.markets || []).find(m => m.key === 'spreads');
        if (!mk) continue;
        for (const o of (mk.outcomes || [])) {
          if (o.point == null || o.price == null) continue;
          const dec = toDecimal(o.price);
          if (!dec) continue;
          const key = String(o.point);
          const entry = { bm: bm.title || bm.key, dec, price:o.price, point:o.point, name:o.name, imp: implied(dec) };
          const isFav = Number(o.point) < 0;
          if (!byPoint.has(key)) byPoint.set(key, { fav:null, dog:null });
          const bucket = byPoint.get(key);
          if (isFav) { if (!bucket.fav || dec > bucket.fav.dec) bucket.fav = entry; }
          else        { if (!bucket.dog || dec > bucket.dog.dec) bucket.dog = entry; }
        }
      }
      const arbs = [];
      byPoint.forEach((v, point) => {
        if (v.fav && v.dog) {
          const { stakes, payout, profit, margin, S } = splitStakes([v.fav.dec, v.dog.dec]);
          if (S < 1) {
            arbs.push({
              sport: game.sport_key, type: `Spreads @ ${point}`,
              event: `${game.home_team} vs ${game.away_team}`, commence: game.commence_time,
              legs: [
                { outcome: v.fav.name, book: v.fav.bm, american: v.fav.price, decimal: v.fav.dec, point: v.fav.point, imp: implied(v.fav.dec) },
                { outcome: v.dog.name, book: v.dog.bm, american: v.dog.price, decimal: v.dog.dec, point: v.dog.point, imp: implied(v.dog.dec) },
              ],
              margin, payout, profit, stakes
            });
          }
        }
      });
      return arbs;
    }
  
    function scanGameForArbs(game) {
      return [
        ...findH2HArbs(game),
        ...findTotalsArbs(game),
        ...findSpreadsArbs(game),
      ];
    }
  
    // ==== Visual rendering ====
    const st = (x) => (x == null ? '' : String(x));
    const money = (v) => Number.isFinite(v) ? `$${v.toFixed(2)}` : '';
    const pct   = (v) => Number.isFinite(v) ? `${(v*100).toFixed(2)}%` : '';
    const when  = (iso) => { try { return new Date(iso).toLocaleString(); } catch { return st(iso); } };
  
    function edgeClass(m) {
      if (!Number.isFinite(m)) return 'edge';
      if (m >= 0.02) return 'edge good'; // ≥2% green
      if (m >= 0.005) return 'edge ok';  // ≥0.5% light-green
      return 'edge';                     // else neutral
    }
  
    function stakeColors(n) {
      // pleasant distinct tones; repeats if >4 legs
      const palette = ['#4ea1ff','#7cff6b','#ffd166','#f78c6c'];
      return Array.from({length:n}, (_,i)=> palette[i%palette.length]);
    }
  
    function renderArbs(arbs) {
      const list = (arbs || []).filter(a => Number.isFinite(a.margin) && a.margin > MIN_EDGE);
  
      if (!list.length) {
        resultsEl.innerHTML = `<div class="panel">No arbitrage opportunities found right now${MIN_EDGE>0 ? ` (>${(MIN_EDGE*100).toFixed(2)}% edge only)` : ''}.</div>`;
        return;
      }
  
      // Sort: biggest edge first, then earliest commence time
      list.sort((a,b) => (b.margin - a.margin) || (new Date(a.commence) - new Date(b.commence)));
  
      const cards = list.map(a => {
        const legs = a.legs || [];
        const decs = legs.map(l => l.decimal).filter(Number.isFinite);
        const totalStake = (a.stakes || []).reduce((s,v) => s + (v||0), 0);
        const stakePct = (a.stakes || []).map(s => totalStake ? (s/totalStake) : 0);
        const colors = stakeColors(legs.length);
  
        const legsHtml = legs.map((l,i) => {
          const ip = Number.isFinite(l.imp) ? `${(l.imp*100).toFixed(1)}%` : '';
          const dec = Number.isFinite(l.decimal) ? l.decimal.toFixed(3) : st(l.decimal);
          const pt  = (l.point!=null) ? ` • pt ${st(l.point)}` : '';
          return `
            <div class="leg">
              <div class="left">
                <div class="book">${st(l.book)}</div>
                <div class="badge">${st(l.outcome)}${pt}</div>
              </div>
              <div class="odds">
                ${st(l.american)} &nbsp;|&nbsp; ${dec} &nbsp;|&nbsp; ${ip}
              </div>
            </div>`;
        }).join('');
  
        // stake bar
        const barHtml = stakePct.map((p,i)=> {
          const w = (p*100).toFixed(1)+'%';
          return `<div class="stakechunk" style="width:${w};background:${colors[i]};"></div>`;
        }).join('');
  
        const stakeInfo = (a.stakes||[]).map((s,i)=> {
          const w = stakePct[i]*100;
          return `Leg ${i+1}: ${money(s||0)} (${w.toFixed(1)}%)`;
        }).join(' · ');
  
        return `
          <div class="card">
            <div class="head">
              <div>
                <div class="evt">${st(a.event)}</div>
                <div class="meta">${st(a.sport)} • ${st(a.type)} • ${when(a.commence)}</div>
              </div>
              <div class="${edgeClass(a.margin)}">${pct(a.margin)}</div>
            </div>
            <div class="body">
              <div class="legs">${legsHtml}</div>
              <div class="stakebar">${barHtml}</div>
              <div class="stakeinfo">${stakeInfo}</div>
              <div class="foot">
                <div class="note">Equalized payout across legs</div>
                <div>Payout: <strong>${money(a.payout)}</strong> &nbsp;|&nbsp; Profit: <strong>${money(a.profit)}</strong></div>
              </div>
            </div>
          </div>`;
      }).join('');
  
      resultsEl.innerHTML = cards;
    }
  
    // ==== Fetch + scan 4 leagues, render only arbs ====
    async function fetchAndShowArbs() {
      resultsEl.innerHTML = '';
      setStatus('Scanning NBA, NCAAB, NFL, NCAAF…');
  
      const allArbs = [];
      let done = 0;
  
      for (const s of SPORT_KEYS) {
        try {
          const path = `/v4/sports/${s.key}/odds/?apiKey=${API_KEY}&regions=${encodeURIComponent(REGION)}&markets=${encodeURIComponent(MARKETS.join(','))}&oddsFormat=${ODDS_FMT}`;
          const games = await fetchJSON(path);
          if (Array.isArray(games)) {
            for (const g of games) {
                if (!isUpcoming(g)) continue;
                const arbs = scanGameForArbs(g);
                if (arbs && arbs.length) allArbs.push(...arbs);
              }
          }
          done++;
          setStatus(`Scanned ${done}/${SPORT_KEYS.length} leagues… found ${allArbs.length} arb(s) so far.`);
        } catch (e) {
          console.warn('Fetch/scan failed for', s.key, e.message);
          done++;
          setStatus(`Scanned ${done}/${SPORT_KEYS.length} leagues (some errors)… found ${allArbs.length} arb(s) so far.`);
        }
      }
  
      setStatus(`Done. Found ${allArbs.length} arbitrage opportunity(ies).`);
      renderArbs(allArbs);
    }
  
    // Wire up
    fetchBtn.addEventListener('click', () => {
      if (fetchBtn.disabled) return;
      fetchBtn.disabled = true;
      fetchAndShowArbs().finally(() => { fetchBtn.disabled = false; });
    });
  
    setStatus('Ready. Click “Find Arbitrages”.');
  });
  