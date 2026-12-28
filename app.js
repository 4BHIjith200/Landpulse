
    (function () {
      const STORAGE_KEY = 'landpulse_gps_v2';
      const R_EARTH = 6378137.0;
      const SQM_CENT = 40.468564224;
      const SQFT_M2 = 10.7639104167;
      const SQM_ACRE = 4046.8564224;
      const SQM_HA = 10000.0;

      const state = {
        tab: 'gps',
        points: [],
        baseId: null,
        watchId: null,
        liveFix: null,
        lastFixAt: null,
        averaging: false,
        avgSamples: [],
        highContrast: false
      };

      const $ = (id) => document.getElementById(id);

      let toastTimer = null;
      function toast(msg, tone = 'info') {
        const box = $('toast'), inner = $('toastInner');
        $('toastMsg').textContent = msg;
        const mapTone = {
          info: 'border-sky-400/35 text-sky-100',
          success: 'border-emerald-400/40 text-emerald-100',
          error: 'border-rose-400/45 text-rose-100'
        };
        inner.className = `glass-card rounded-2xl px-4 py-2.5 text-xs sm:text-sm font-medium flex items-center justify-between gap-3 ${mapTone[tone] || mapTone.info}`;
        box.classList.remove('hidden');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => box.classList.add('hidden'), 3400);
      }
      $('toastClose').onclick = () => $('toast').classList.add('hidden');

      function esc(s) {
        return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      }

      function uid() {
        return (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
      }

      function load() {
        try {
          const raw = localStorage.getItem(STORAGE_KEY);
          if (!raw) return;
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed.points)) state.points = parsed.points;
          state.baseId = parsed.baseId || (state.points[0] && state.points[0].id) || null;
        } catch (_) { $('storageError').hidden=false; }
      }

      function save() {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify({ points: state.points, baseId: state.baseId }));
        } catch (_) { $('storageError').hidden=false; }
      }

      function ensureBase() {
        if (!state.points.some((p) => p.id === state.baseId)) {
          state.baseId = state.points[0] ? state.points[0].id : null;
        }
      }

      function getBase() {
        ensureBase();
        return state.points.find((p) => p.id === state.baseId) || null;
      }

      // WGS84 local tangent scale, metres per radian for small parcels.
      function scales(phi) {
        const e2 = 0.00669437999014, q = 1-e2*Math.sin(phi)**2;
        return {east:R_EARTH*Math.cos(phi)/Math.sqrt(q), north:R_EARTH*(1-e2)/q**1.5};
      }
      function toENU(lat, lng, base) {
        const dLat = (lat - base.lat) * Math.PI / 180;
        const dLng = (lng - base.lng) * Math.PI / 180;
        const lat0 = base.lat * Math.PI / 180;
        const east = dLng * scales(lat0).east;
        const north = dLat * scales(lat0).north;
        const dist = Math.hypot(east, north);
        let bearing = (Math.atan2(east, north) * 180 / Math.PI) % 360;
        if (bearing < 0) bearing += 360;
        return { east, north, dist, bearing };
      }

      function shoelace(rows) {
        if (rows.length < 3) return 0;
        let sum = 0;
        for (let i = 0; i < rows.length; i++) {
          const a = rows[i], b = rows[(i + 1) % rows.length];
          sum += a.east * b.north - b.east * a.north;
        }
        return Math.abs(sum) * 0.5;
      }

      function sphericalArea(pts) {
        if (pts.length < 3) return 0;
        let total = 0;
        for (let i = 0; i < pts.length; i++) {
          const p1 = pts[i], p2 = pts[(i + 1) % pts.length];
          total += ((p2.lng - p1.lng) * Math.PI / 180) *
            (2 + Math.sin(p1.lat * Math.PI / 180) + Math.sin(p2.lat * Math.PI / 180));
        }
        return Math.abs(total * R_EARTH * R_EARTH * 0.5);
      }

      function perimeter(rows) {
        if (rows.length < 2) return 0;
        let p = 0;
        const limit = rows.length === 2 ? 1 : rows.length;
        for (let i = 0; i < limit; i++) {
          const a = rows[i], b = rows[(i + 1) % rows.length];
          p += Math.hypot(b.east - a.east, b.north - a.north);
        }
        return p;
      }

      function edgeInfo(a, b) {
        const dE = b.east - a.east, dN = b.north - a.north;
        let brg = (Math.atan2(dE, dN) * 180 / Math.PI) % 360;
        if (brg < 0) brg += 360;
        return { dist: Math.hypot(dE, dN), brg };
      }

      function addPoint({ label, lat, lng, accuracy = null, setBase = false }) {
        const pt = {
          id: uid(),
          label: (label || `Corner ${state.points.length + 1}`).trim(),
          lat: Number(lat),
          lng: Number(lng),
          accuracy: accuracy != null && Number.isFinite(Number(accuracy)) ? Number(accuracy) : null,
          active: true
        };
        state.points.push(pt);
        if (setBase || !state.baseId) state.baseId = pt.id;
        save();
        render(true);
        toast(`Added ${pt.label}`, 'success');
      }

      // Tabs
      function setTab(tab) {
        state.tab = tab;
        document.querySelectorAll('.tab-panel').forEach((el) => el.classList.toggle('active', el.id === `tab-${tab}`));
        document.querySelectorAll('.nav-btn').forEach((btn) => {
          const active = btn.dataset.tab === tab;
          btn.classList.toggle('text-emerald-400', active);
          btn.classList.toggle('text-slate-400', !active);
        });
        if (tab === 'map') {
          setTimeout(() => {
            drawFallbackMap();
          }, 80);
        }
      }
      document.querySelectorAll('.nav-btn').forEach((btn) => btn.addEventListener('click', () => setTab(btn.dataset.tab)));

      // GPS
      function setFixUI(label, dotClass, pulse = false) {
        $('fixLabel').textContent = label;
        $('fixDot').className = `w-2 h-2 rounded-full ${dotClass} ${pulse ? 'gps-ping' : ''}`;
      }

      let session = 0, avgStart = 0, nextRequest = 0, pending = false;
      const fresh = () => state.watchId != null && state.liveFix && Date.now()-state.lastFixAt <= 10000;
      const limit = () => Math.max(1, Number($('maxAccInput').value)||10);
      const weak = () => state.liveFix.accuracy == null || state.liveFix.accuracy > limit();
      function notice(message='') {
        $('envBanner').querySelector('p').textContent = message;
        $('envBanner').style.display = message ? 'flex' : 'none';
      }
      function cancelAvg() {
        state.averaging = false;
        state.avgSamples = [];
        $('avgBtn').textContent = 'Avg Pin';
        $('avgBadge').textContent = '';
      }
      const capture = createPrecision({state, $, startWatch, refresh, addPoint, limit, toENU, toast});
      function onFix(pos) {
        if (!Number.isFinite(pos.timestamp) || pos.timestamp <= state.lastFixAt ||
            Date.now()-pos.timestamp > 10000 || !Number.isFinite(pos.coords.latitude) ||
            !Number.isFinite(pos.coords.longitude)) return;
        notice();
        const c = pos.coords;
        state.liveFix = {
          lat: c.latitude,
          lng: c.longitude,
          accuracy: Number.isFinite(c.accuracy) ? c.accuracy : null,
          altitude: Number.isFinite(c.altitude) ? c.altitude : null,
          speed: Number.isFinite(c.speed) ? c.speed : null,
          heading: Number.isFinite(c.heading) ? c.heading : null
        };
        state.lastFixAt = pos.timestamp;

        const maxAcc = Math.max(1, parseFloat($('maxAccInput').value) || 10);
        const poor = weak();

        $('gLat').textContent = state.liveFix.lat.toFixed(6);
        $('gLng').textContent = state.liveFix.lng.toFixed(6);
        const accStr = state.liveFix.accuracy != null ? `±${state.liveFix.accuracy.toFixed(1)}m` : '—';
        $('gAcc').textContent = accStr;
        $('topAcc').textContent = accStr;
        $('gAcc').className = `text-sm font-bold mt-0.5 ${poor ? 'text-amber-300' : 'text-emerald-300'}`;

        const alt = state.liveFix.altitude != null ? `${state.liveFix.altitude.toFixed(0)}m` : '—';
        const spd = state.liveFix.speed != null ? `${(state.liveFix.speed * 3.6).toFixed(1)}km/h` : '—';
        $('gAltSpd').textContent = `${alt} / ${spd}`;

        const hdgStr = state.liveFix.heading != null ? `${state.liveFix.heading.toFixed(0)}°` : '—';
        $('gHdg').textContent = hdgStr;
        $('topHdg').textContent = hdgStr;
        $('gAge').textContent = '0s';

        setFixUI(state.watchId != null ? 'Live' : 'Locked', poor ? 'bg-amber-400' : 'bg-emerald-400', state.watchId != null);
        $('statusSub').textContent = poor ? `Weak fix (> ${maxAcc}m threshold)` : 'Location within limit';

        capture.fix(state.liveFix,pos.timestamp);
        if (state.averaging && pos.timestamp >= avgStart && !(poor && $('skipPoorCb').checked)) {
          state.avgSamples.push({ ...state.liveFix });
          const target = Math.max(2, Math.min(25, parseInt($('avgNInput').value, 10) || 5));
          $('avgBadge').textContent = `Avg ${state.avgSamples.length}/${target}`;
          if (state.avgSamples.length >= target) {
            const list = state.avgSamples;
            cancelAvg();
            $('avgBadge').textContent = '';
            const lat = list.reduce((s, x) => s + x.lat, 0) / list.length;
            const lng = list.reduce((s, x) => s + x.lng, 0) / list.length;
            const accs = list.map((x) => x.accuracy).filter((a) => a != null);
            const avgAcc = accs.length ? accs.reduce((s, a) => s + a, 0) / accs.length : null;
            addPoint({ label: `Avg ${state.points.length + 1} (N=${list.length})`, lat, lng, accuracy: avgAcc });
          }
        }
        drawFallbackMap();
      }

      function stopWatch() {
        capture.cancel();
        ++session;
        if (state.watchId != null) navigator.geolocation.clearWatch(state.watchId);
        state.watchId = state.liveFix = state.lastFixAt = null;
        pending = false;
        cancelAvg();
        for (const id of ['gLat','gLng','gAcc','topAcc','gAge','gHdg','topHdg','gAltSpd']) $(id).textContent = '—';
        drawFallbackMap();
        $('watchBtn').textContent = 'Start GPS';
        $('watchBtn').style.background = '';
        $('statusSub').textContent = 'GPS stopped';
        setFixUI('Idle','bg-slate-500');
        notice();
      }

      function fail(title, details) {
        stopWatch();
        $('watchBtn').textContent = 'Retry GPS';
        $('statusSub').textContent = title;
        setFixUI('Error','bg-rose-400');
        notice(title + '. ' + details);
        toast(title, 'error');
        window.scrollTo(0,0);
        return false;
      }
      function onFixErr(e) {
        if (e.code === 1) return fail('Location blocked (1)', 'Allow precise location for your browser and allow Location for this site. If using a preview or local file, open the HTTPS page directly in Chrome or Safari.');
        if (e.code === 2) return fail('Location unavailable (2)', 'Turn on phone Location, move outdoors and retry. Check whether your Maps app can locate you.');
        if (e.code === 3) return fail('GPS timed out (3)', 'Move under open sky, keep this tab visible and retry.');
        return fail('GPS could not start', e.message || 'Open the HTTPS page directly in your browser.');
      }
      const options = { enableHighAccuracy:true, maximumAge:0, timeout:45000 };
      function startWatch() {
        if (state.watchId != null) return true;
        if (!window.isSecureContext) return fail('Secure page required','Use an HTTPS address or localhost on this phone. A plain HTTP address on another device cannot request GPS.');
        const policy = document.permissionsPolicy || document.featurePolicy;
        if (policy?.allowsFeature && !policy.allowsFeature('geolocation'))
          return fail('Page blocks location','Open the HTTPS page outside the preview. The host must allow geolocation.');
        if (!navigator.geolocation) return fail('Location unsupported','Open the HTTPS page in Chrome or Safari.');
        const token = ++session;
        setFixUI('Searching','bg-sky-400',true);
        $('statusSub').textContent = 'Waiting for location';
        notice('Allow precise location and keep this tab open outdoors. The first fix may take 45 seconds.');
        $('watchBtn').textContent = 'Stop GPS';
        $('watchBtn').style.background = '#fda4af';
        try {
          state.watchId = navigator.geolocation.watchPosition(
            p => { if (session === token) onFix(p); },
            e => { if (session === token) onFixErr(e); }, options);
          return true;
        } catch(e) { return onFixErr(e); }
      }
      // Stationary devices may not send watch updates. Request a fresh reading when needed.
      function refresh() {
        if (pending || state.watchId == null || Date.now()<nextRequest) return;
        const token = session;
        pending = true;
        nextRequest = Date.now()+1500;
        try {
          navigator.geolocation.getCurrentPosition(p => {
            if (session !== token) return;
            pending = false;
            onFix(p);
          }, e => {
            if (session !== token) return;
            pending = false;
            if (e.code === 1 || !fresh()) onFixErr(e);
          }, options);
        } catch(e) { onFixErr(e); }
      }
      $('watchBtn').onclick = () => state.watchId == null ? startWatch() : stopWatch();
      $('dropBtn').onclick = () => {
        if (capture.active()) return toast('Finish Precision Pin first.');
        if (state.averaging) return toast('Finish or cancel averaging first.');
        if (!fresh()) {
          if (state.watchId == null) { if (!startWatch()) return; }
          else refresh();
          return toast('Wait for a fresh fix, then tap Drop Pin again.');
        }
        if ($('skipPoorCb').checked && weak()) return toast('Weak fix. Wait for better accuracy.', 'error');
        addPoint({...state.liveFix, label:'Pin '+(state.points.length+1)});
      };
      $('avgBtn').onclick = () => {
        if (capture.active()) return toast('Finish Precision Pin first.');
        if (state.averaging) { cancelAvg(); return toast('Averaging cancelled.'); }
        if (!startWatch()) return;
        avgStart = Date.now();
        state.averaging = true;
        $('avgBtn').textContent = 'Cancel';
        $('avgBadge').textContent = 'Hold still';
        toast('Stay at this corner until the pin is saved.');
      };
      setInterval(() => {
        if (state.watchId == null) return;
        if (state.averaging && Date.now()-avgStart > 90000) {
          cancelAvg();
          notice('Too few usable fixes in 90 seconds. No averaged pin saved. Move into clear sky and try again.');
          toast('Averaging timed out. No pin saved.', 'error');
        }
        if (state.lastFixAt) {
          $('gAge').textContent = Math.floor((Date.now()-state.lastFixAt)/1000)+'s';
          if (!fresh()) {
            setFixUI('Stale','bg-amber-400'); drawFallbackMap();
            $('statusSub').textContent = 'Refreshing location';
          }
        }
        if (state.averaging || (state.liveFix && !fresh())) refresh();
      },1000);
      window.addEventListener('pagehide', stopWatch);
      document.addEventListener('visibilitychange',()=>{ if(document.hidden && state.averaging) cancelAvg(); });

      // Manual form
      $('fillLiveBtn').onclick = () => {
        if (!fresh() || ($('skipPoorCb').checked && weak())) return toast('Wait for a fresh, accurate location.', 'info');
        $('mLat').value = state.liveFix.lat.toFixed(6);
        $('mLng').value = state.liveFix.lng.toFixed(6);
        if (state.liveFix.accuracy != null) $('mAcc').value = state.liveFix.accuracy.toFixed(1);
      };

      $('manualForm').onsubmit = (e) => {
        e.preventDefault();
        const lat = parseFloat($('mLat').value), lng = parseFloat($('mLng').value);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
          return toast('Enter valid latitude (-90..90) and longitude (-180..180).', 'error');
        }
        addPoint({
          label: $('mLabel').value || `Manual ${state.points.length + 1}`,
          lat, lng,
          accuracy: $('mAcc').value ? parseFloat($('mAcc').value) : null,
          setBase: $('mSetBase').checked
        });
        $('mLabel').value = ''; $('mLat').value = ''; $('mLng').value = ''; $('mAcc').value = ''; $('mSetBase').checked = false;
      };

      // Local plot rendered directly from GPS coordinates
      function drawFallbackMap() {
        const canvas = $('mapFallbackCanvas');
        canvas.style.display = 'block';
        if (state.tab !== 'map') return;
        const rect = canvas.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.max(300, rect.width * dpr);
        canvas.height = Math.max(260, rect.height * dpr);
        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const w = rect.width, h = rect.height;
        ctx.fillStyle = '#070d19';
        ctx.fillRect(0, 0, w, h);
        const active = state.points.filter((p) => p.active);
        const live = fresh() ? state.liveFix : null;
        const base = active[0] || live;
        if (!base) {
          ctx.fillStyle='#94a3b8'; ctx.font='14px sans-serif';
          ctx.fillText('Start GPS or add a corner to see the plot.',14,h/2);
          return;
        }
        const coords = active.map(p=>({...p,...toENU(p.lat,p.lng,base)}));
        const dot = live && toENU(live.lat,live.lng,base);
        const all = dot ? [...coords,dot] : coords;
        const xs=all.map(c=>c.east), ys=all.map(c=>c.north);
        const left=Math.min(...xs), right=Math.max(...xs), top=Math.max(...ys), bottom=Math.min(...ys);
        const scale=Math.min((w-80)/Math.max(20,right-left),(h-80)/Math.max(20,top-bottom));
        ctx.save();
        ctx.translate(w/2-(left+right)*scale/2,h/2+(top+bottom)*scale/2);
        if (coords.length >= 3) {
          ctx.beginPath();
          coords.forEach((c, i) => (i ? ctx.lineTo(c.east * scale, -c.north * scale) : ctx.moveTo(c.east * scale, -c.north * scale)));
          ctx.closePath();
          ctx.fillStyle = 'rgba(16,185,129,0.22)';
          ctx.fill();
          ctx.strokeStyle = '#34d399';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        coords.forEach((c, i) => {
          const x = c.east * scale, y = -c.north * scale;
          ctx.beginPath();
          ctx.arc(x, y, c.id === state.baseId ? 7 : 5, 0, Math.PI * 2);
          ctx.fillStyle = c.id === state.baseId ? '#fbbf24' : '#38bdf8';
          ctx.fill();
          ctx.fillStyle = '#f8fafc';
          ctx.font = '600 11px Inter, sans-serif';
          ctx.fillText(`P${i + 1}`, x + 9, y - 4);
        });
        if(dot) {
          ctx.beginPath(); ctx.arc(dot.east*scale,-dot.north*scale,8,0,Math.PI*2);
          ctx.fillStyle='#2563eb';ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.stroke();
        }
        ctx.restore();
      }

      $('centerMapBtn').onclick = drawFallbackMap;
      window.addEventListener('resize',drawFallbackMap);

      function renderENU(base, rows) {
        const svg = $('enuSvg');
        if (!rows.length || !base) {
          svg.innerHTML = `<text x="0" y="0" text-anchor="middle" fill="#64748b" font-size="14">Add corners to plot ENU offsets</text>`;
          return;
        }
        const s = 205;
        const maxR = Math.max(15, ...rows.map((r) => Math.hypot(r.east, r.north) * 1.25));
        const sc = 165 / maxR;
        const parts = [
          `<circle cx="0" cy="0" r="65" fill="none" stroke="#1e293b" stroke-dasharray="4 4" />`,
          `<circle cx="0" cy="0" r="130" fill="none" stroke="#1e293b" stroke-dasharray="4 4" />`,
          `<line x1="-${s}" y1="0" x2="${s}" y2="0" stroke="#334155" stroke-width="1.2" />`,
          `<line x1="0" y1="-${s}" x2="0" y2="${s}" stroke="#334155" stroke-width="1.2" />`,
          `<text x="${s - 8}" y="-8" text-anchor="end" fill="#94a3b8" font-size="12" font-weight="700">E (+m)</text>`,
          `<text x="8" y="-${s - 14}" fill="#94a3b8" font-size="12" font-weight="700">N (+m)</text>`,
          `<text x="-${s - 8}" y="-${s - 14}" fill="#64748b" font-size="11" font-weight="700">NW</text>`,
          `<text x="${s - 8}" y="-${s - 14}" text-anchor="end" fill="#64748b" font-size="11" font-weight="700">NE</text>`
        ];

        const px = rows.map((r) => ({ ...r, x: r.east * sc, y: -r.north * sc }));
        if (px.length >= 3) {
          parts.push(`<polygon points="${px.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}" fill="rgba(16,185,129,0.22)" stroke="#34d399" stroke-width="2.2" />`);
        }

        const edgeCount = px.length === 2 ? 1 : px.length;
        for (let i = 0; i < edgeCount; i++) {
          const a = px[i], b = px[(i + 1) % px.length];
          const info = edgeInfo(rows[i], rows[(i + 1) % rows.length]);
          parts.push(`<text x="${((a.x + b.x) * 0.5).toFixed(1)}" y="${((a.y + b.y) * 0.5 - 5).toFixed(1)}" text-anchor="middle" fill="#a7f3d0" font-size="10.5">${info.dist.toFixed(1)}m</text>`);
        }

        px.forEach((p, i) => {
          const isBase = p.id === base.id;
          parts.push(`<line x1="0" y1="0" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="${isBase ? '#fbbf24' : '#38bdf8'}" stroke-opacity="0.35" stroke-dasharray="3 3" />`);
          parts.push(`<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${isBase ? 7.5 : 5.5}" fill="${isBase ? '#fbbf24' : '#38bdf8'}" stroke="#060b14" stroke-width="2" />`);
          parts.push(`<text x="${(p.x + 9).toFixed(1)}" y="${(p.y - 6).toFixed(1)}" fill="#f8fafc" font-size="11.5" font-weight="600">${i + 1}</text>`);
        });
        svg.innerHTML = parts.join('');
      }

      // Points list
      $('pointsContainer').onclick = (e) => {
        const btn = e.target.closest('[data-act]');
        if (!btn) return;
        const { act, id } = btn.dataset;
        const idx = state.points.findIndex((p) => p.id === id);
        if (idx === -1) return;
        if (act === 'base') state.baseId = id;
        else if (act === 'toggle') state.points[idx].active = !state.points[idx].active;
        else if (act === 'rename') {
          const p = state.points[idx];
          p.label = p.label.endsWith('*') ? p.label.slice(0, -1) : `Corner ${idx + 1}*`;
        } else if (act === 'up' && idx > 0) [state.points[idx - 1], state.points[idx]] = [state.points[idx], state.points[idx - 1]];
        else if (act === 'down' && idx < state.points.length - 1) [state.points[idx + 1], state.points[idx]] = [state.points[idx], state.points[idx + 1]];
        else if (act === 'del') { state.points.splice(idx, 1); ensureBase(); }
        save();
        render(false);
      };

      $('sortAngleBtn').onclick = () => {
        if (state.points.length < 3) return toast('Need at least 3 corners to sort.', 'info');
        const cLat = state.points.reduce((s, p) => s + p.lat, 0) / state.points.length;
        const cLng = state.points.reduce((s, p) => s + p.lng, 0) / state.points.length;
        state.points.sort((a, b) => Math.atan2(a.lat - cLat, a.lng - cLng) - Math.atan2(b.lat - cLat, b.lng - cLng));
        save();
        render(false);
        toast('Sorted corners around centroid.', 'success');
      };

      $('sampleBtn').onclick = () => {
        if (state.points.length && !confirm('Replace all saved corners?')) return;
        capture.cancel();
        cancelAvg();
        const baseLat = state.liveFix ? state.liveFix.lat : 9.9312;
        const baseLng = state.liveFix ? state.liveFix.lng : 76.2673;
        const dLat = 24 / scales(baseLat*Math.PI/180).north * 180 / Math.PI;
        const dLng = 18 / scales(baseLat*Math.PI/180).east * 180 / Math.PI;
        state.points = [
          { id: uid(), label: 'Base Gate', lat: baseLat, lng: baseLng, accuracy: 3.2, active: true },
          { id: uid(), label: 'East Corner', lat: baseLat, lng: baseLng + dLng, accuracy: 3.5, active: true },
          { id: uid(), label: 'NE Corner', lat: baseLat + dLat, lng: baseLng + dLng, accuracy: 4.0, active: true },
          { id: uid(), label: 'North Corner', lat: baseLat + dLat, lng: baseLng, accuracy: 3.8, active: true }
        ];
        state.baseId = state.points[0].id;
        save();
        render(true);
        toast('Loaded sample 432 m² plot.', 'info');
      };

      $('clearBtn').onclick = () => {
        if (state.points.length && !confirm('Replace all saved corners?')) return;
        capture.cancel();
        cancelAvg();
        state.points = [];
        state.baseId = null;
        save();
        render(false);
        toast('Cleared all corners.', 'info');
      };

      // Export & Import
      function summaryText(rows, areaSqM, perim, errBand, base) {
        return [
          `LandPulse GPS Summary`,
          `Base: ${base ? `${base.label} (${base.lat.toFixed(6)}, ${base.lng.toFixed(6)})` : 'None'}`,
          `Area: ${areaSqM.toFixed(2)} m² | ${(areaSqM / SQM_CENT).toFixed(3)} cents | ${(areaSqM * SQFT_M2).toFixed(2)} sq ft | ${(areaSqM / SQM_ACRE).toFixed(4)} ac | ${(areaSqM / 100).toFixed(2)} ares | ${(areaSqM / SQM_HA).toFixed(4)} ha`,
          `Perimeter: ${perim.toFixed(1)} m | Rough sensitivity: ${errBand == null ? 'unknown' : errBand.toFixed(1)+' m²'}`,
          ...rows.map((r, i) => `${i + 1}. ${r.label}: E=${r.east.toFixed(2)}m, N=${r.north.toFixed(2)}m, D=${r.dist.toFixed(2)}m, Brg=${r.bearing.toFixed(1)}°`)
        ].join('\n');
      }

      function downloadFile(name, content, mime) {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = name; a.click();
        URL.revokeObjectURL(url);
      }

      $('copySumBtn').onclick = () => {
        const ta = document.createElement('textarea');
        ta.value = $('summaryPreview').textContent;
        ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); toast('Summary copied to clipboard.', 'success'); }
        catch (_) { toast('Copy failed.', 'error'); }
        finally { ta.remove(); }
      };

      $('csvBtn').onclick = () => {
        const base = getBase();
        const lines = ['index,label,is_base,active,lat,lng,accuracy_m,east_m,north_m,dist_m,bearing_deg'];
        state.points.forEach((p, i) => {
          const enu = base ? toENU(p.lat, p.lng, base) : { east: 0, north: 0, dist: 0, bearing: 0 };
          lines.push(`${i + 1},"${p.label.replace(/"/g, '""')}",${p.id === state.baseId},${p.active},${p.lat},${p.lng},${p.accuracy ?? ''},${enu.east.toFixed(3)},${enu.north.toFixed(3)},${enu.dist.toFixed(3)},${enu.bearing.toFixed(2)}`);
        });
        downloadFile('landpulse_corners.csv', lines.join('\n'), 'text/csv');
      };

      $('geoBtn').onclick = () => {
        const active = state.points.filter((p) => p.active);
        const ring = active.map((p) => [p.lng, p.lat]);
        if (ring.length >= 3) ring.push(ring[0]);
        const gj = {
          type: 'FeatureCollection',
          features: [
            ...(ring.length >= 4 ? [{ type: 'Feature', properties: { name: 'Land Plot' }, geometry: { type: 'Polygon', coordinates: [ring] } }] : []),
            ...active.map((p, i) => ({
              type: 'Feature',
              properties: { index: i + 1, label: p.label, isBase: p.id === state.baseId, accuracy_m: p.accuracy },
              geometry: { type: 'Point', coordinates: [p.lng, p.lat] }
            }))
          ]
        };
        downloadFile('landpulse_plot.geojson', JSON.stringify(gj, null, 2), 'application/geo+json');
      };

      $('importInput').onchange = (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const text = String(reader.result || '').trim();
            const imported = [];
            if (text.startsWith('{')) {
              const gj = JSON.parse(text);
              const feats = gj.features || [];
              feats.forEach((f, i) => {
                if (f.geometry && f.geometry.type === 'Point') {
                  const [lng, lat] = f.geometry.coordinates;
                  imported.push({ id: uid(), label: (f.properties && f.properties.label) || `Imp ${i + 1}`, lat, lng, accuracy: null, active: true });
                }
              });
            } else {
              text.split(/\r?\n/).slice(1).forEach((line, i) => {
                const cols = line.split(',');
                const lat = parseFloat(cols[4] ?? cols[1]), lng = parseFloat(cols[5] ?? cols[2]);
                if (Number.isFinite(lat) && Number.isFinite(lng)) {
                  imported.push({ id: uid(), label: (cols[1] || `Row ${i + 1}`).replace(/^"|"$/g, ''), lat, lng, accuracy: null, active: true });
                }
              });
            }
            if (!imported.length) return toast('No valid coordinates found.', 'error');
            capture.cancel(); cancelAvg();
            state.points = imported;
            state.baseId = imported[0].id;
            save();
            render(true);
            toast(`Imported ${imported.length} corners.`, 'success');
          } catch (_) { toast('Invalid import file.', 'error'); }
        };
        reader.readAsText(file);
        e.target.value = '';
      };

      // Theme contrast toggle
      $('themeBtn').onclick = () => {
        state.highContrast = !state.highContrast;
        document.documentElement.style.setProperty('--glass', state.highContrast ? 'rgba(2, 6, 23, 0.94)' : 'rgba(15, 23, 42, 0.72)');
        toast(state.highContrast ? 'High-contrast OLED mode' : 'Glassmorphic slate mode', 'info');
      };

      function render(fit = false) {
        capture.sync();
        const base = getBase();
        const active = state.points.filter((p) => p.active);
        const rows = base ? active.map((p) => ({ ...p, ...toENU(p.lat, p.lng, base) })) : [];
        const areaSqM = shoelace(rows);
        const areaSph = sphericalArea(active);
        const perim = perimeter(rows);
        const accs = rows.map((r) => r.accuracy).filter((a) => a != null);
        const rmsAcc = accs.length ? Math.sqrt(accs.reduce((s, a) => s + a * a, 0) / accs.length) : 0;
        const errBand = rows.length >= 3 && accs.length === rows.length ? 0.5 * perim * rmsAcc : null;

        $('topArea').textContent = `${areaSqM.toFixed(1)} m²`;
        $('topPts').textContent = `${active.length} active`;
        $('aSqM').textContent = areaSqM.toFixed(2);
        $('aGeo').textContent = active.length >= 3 ? `Spherical: ${areaSph.toFixed(1)} m²` : 'Spherical: —';
        $('aCents').textContent = (areaSqM / SQM_CENT).toFixed(3);
        $('aSqFt').textContent = (areaSqM * SQFT_M2).toFixed(2);
        $('aPerim').textContent = `Perim: ${perim.toFixed(1)} m`;
        $('aAcres').textContent = (areaSqM / SQM_ACRE).toFixed(4);
        $('aAres').textContent = (areaSqM / 100).toFixed(2);
        $('aHa').textContent = (areaSqM / SQM_HA).toFixed(4);
        $('errBandPill').textContent = errBand == null ? "Uncertainty unknown" : `Rough ±${errBand.toFixed(1)} m²`;
        $('baseTxt').textContent = base ? `Base (0,0): ${base.label}` : 'Base: None';
        $('ptCount').textContent = String(state.points.length);

        $('pointsContainer').innerHTML = state.points.length ? state.points.map((p, i) => {
          const isBase = p.id === state.baseId;
          return `
            <div class="rounded-2xl bg-slate-950/65 border ${isBase ? 'border-amber-400/50' : 'border-slate-800/90'} p-3 space-y-2">
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 min-w-0">
                  <input type="checkbox" data-act="toggle" data-id="${p.id}" ${p.active ? 'checked' : ''} class="accent-emerald-400 w-4 h-4" />
                  <span class="font-bold text-sm truncate">${i + 1}. ${esc(p.label)}</span>
                  ${isBase ? '<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-400/20 text-amber-300">BASE</span>' : ''}
                </div>
                <span class="text-[11px] text-slate-400 tabular-nums shrink-0">${p.accuracy != null ? `±${p.accuracy.toFixed(1)}m` : ''}</span>
              </div>
              <div class="text-xs text-slate-400 font-mono tabular-nums">${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}</div>
              <div class="flex flex-wrap gap-1.5">
                <button type="button" data-act="base" data-id="${p.id}" class="px-2.5 py-1 rounded-xl text-xs bg-amber-400/15 text-amber-200 border border-amber-400/30">Set Base</button>
                <button type="button" data-act="rename" data-id="${p.id}" class="px-2.5 py-1 rounded-xl text-xs bg-slate-800 text-slate-200 border border-slate-700">Tag</button>
                <button type="button" data-act="up" data-id="${p.id}" ${i === 0 ? 'disabled' : ''} class="px-2 py-1 rounded-xl text-xs bg-slate-800 disabled:opacity-30">↑</button>
                <button type="button" data-act="down" data-id="${p.id}" ${i === state.points.length - 1 ? 'disabled' : ''} class="px-2 py-1 rounded-xl text-xs bg-slate-800 disabled:opacity-30">↓</button>
                <button type="button" data-act="del" data-id="${p.id}" class="ml-auto px-2.5 py-1 rounded-xl text-xs bg-rose-500/15 text-rose-300 border border-rose-500/30">Delete</button>
              </div>
            </div>
          `;
        }).join('') : `<div class="text-center py-8 text-xs text-slate-500">No corners yet. Tap <strong>+ Drop Pin</strong> or <strong>Sample</strong>.</div>`;

        $('enuBody').innerHTML = rows.length ? rows.map((r, i) => {
          const edge = rows.length >= 2 && !(rows.length === 2 && i === 1) ? edgeInfo(r, rows[(i + 1) % rows.length]) : null;
          return `
            <tr class="${base && r.id === base.id ? 'bg-amber-400/10' : ''}">
              <td class="py-2 pr-2 text-slate-400">${i + 1}</td>
              <td class="py-2 pr-2 font-semibold truncate max-w-[110px]">${esc(r.label)}</td>
              <td class="py-2 pr-2 text-right">${r.east.toFixed(1)}</td>
              <td class="py-2 pr-2 text-right">${r.north.toFixed(1)}</td>
              <td class="py-2 pr-2 text-right">${r.dist.toFixed(1)}</td>
              <td class="py-2 text-right text-emerald-300">${edge ? `${edge.dist.toFixed(1)}m (${edge.brg.toFixed(0)}°)` : '—'}</td>
            </tr>
          `;
        }).join('') : `<tr><td colspan="6" class="py-5 text-center text-slate-500">No active points.</td></tr>`;

        renderENU(base, rows);
        $('summaryPreview').textContent = summaryText(rows, areaSqM, perim, errBand, base);

        drawFallbackMap();
      }

      $('protoBadge').textContent = location.protocol === 'https:' ? 'HTTPS' : window.isSecureContext ? 'LOCAL' : 'HTTP';
      if (window.isSecureContext) notice(location.protocol === 'file:' ? 'Local file. If GPS is blocked, open an HTTPS copy directly in your browser.' : '');
      load();
      render(true);
      let promptEvent;
      const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
      $('install').hidden = !!installed();
      window.addEventListener('beforeinstallprompt', e => {e.preventDefault(); promptEvent=e;});
      window.addEventListener('appinstalled',()=>{ $('install').hidden=true; $('installHelp').hidden=true; });
      $('install').onclick = async () => {
        if (!promptEvent) { $('installHelp').hidden = !$('installHelp').hidden; return; }
        const event = promptEvent;
        promptEvent=null;
        await event.prompt();
      };
      if (location.protocol==='file:' || !window.isSecureContext || !('serviceWorker' in navigator)) {
        $('offline').textContent='Use HTTPS or localhost to install';
      } else {
        navigator.serviceWorker.register('./sw.js').then(reg=>{
          const check = worker => {
            if (!worker) return;
            worker.addEventListener('statechange',()=>{
              if(worker.state==='redundant' && !reg.active) $('offline').textContent='Offline setup failed. Reload online.';
            });
          };
          check(reg.installing);
          return navigator.serviceWorker.ready;
        }).then(()=>{ $('offline').textContent='Ready offline'; })
          .catch(()=>{ $('offline').textContent='Offline setup failed. Reload online.'; });
      }
    })();
  