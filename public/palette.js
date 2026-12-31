/* Auksion colour palettes. Loaded before the app so there is no colour flash.
   window.AuksionPalette = { PALETTES, get(), set(id), refresh() } */
(function () {
  var KEY = 'auksion_palette_v1';
  var PALETTES = [
    { id: 'default', name: 'Soft Black + Demonic', base: '#000000', baseName: 'Soft Black', accent: '#bb2234', accentName: 'Demonic', onAccent: '#ffffff' },
    { id: 'embed',   name: 'Embed + Juicy',        base: '#171717', baseName: 'Embed',      accent: '#f2572b', accentName: 'Juicy',   onAccent: '#ffffff' },
    { id: 'violet',  name: 'Soft Black + Violet',  base: '#000000', baseName: 'Soft Black', accent: '#7e3bed', accentName: 'Violet',  onAccent: '#ffffff' },
    { id: 'atomic',  name: 'Demonic + Atomic',     base: '#bb2234', baseName: 'Demonic',    accent: '#fb8603', accentName: 'Atomic',  onAccent: '#1a0a00', darkBase: '#2a090d' },
    { id: 'autumn',  name: 'Autumn + Firmament',   base: '#fae4cf', baseName: 'Autumn',     accent: '#0a0f23', accentName: 'Firmament', onAccent: '#fae4cf', cream: true,
      dark: { darkBase: '#0a0f23', accent: '#fae4cf', onAccent: '#0a0f23' } },
    { id: 'autumnviolet', name: 'Autumn + Violet', base: '#fae4cf', baseName: 'Autumn', accent: '#7e3bed', accentName: 'Violet', onAccent: '#ffffff', cream: true, darkBase: '#16110d' }
  ];

  function hex2rgb(h) { h = h.replace('#', ''); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; }
  function mix(a, b, t) { return [0, 1, 2].map(function (i) { return Math.round(a[i] + (b[i] - a[i]) * t); }); }
  function toHex(c) { return '#' + c.map(function (v) { return ('0' + Math.max(0, Math.min(255, v)).toString(16)).slice(-2); }).join(''); }
  function triplet(c) { return c.join(' '); }
  var WHITE = [255, 255, 255], BLACK = [0, 0, 0];

  // Accent scale: 600 is the accent itself (what buttons use)
  function scale(accentHex) {
    var base = hex2rgb(accentHex);
    return {
      50: mix(base, WHITE, 0.92), 100: mix(base, WHITE, 0.84), 200: mix(base, WHITE, 0.68), 300: mix(base, WHITE, 0.5),
      400: mix(base, WHITE, 0.26), 500: mix(base, WHITE, 0.12), 600: base, 700: mix(base, BLACK, 0.16),
      800: mix(base, BLACK, 0.32), 900: mix(base, BLACK, 0.46), 950: mix(base, BLACK, 0.62)
    };
  }

  // Dark-surface levels: same ladder the stylesheet used (v = old grey value), re-tinted from the palette base
  var LEVELS = [10, 17, 20, 22, 26, 29, 34, 36, 38, 42, 51, 58];
  function surfaces(baseHex) {
    var b = hex2rgb(baseHex), out = [];
    for (var i = 0; i < LEVELS.length; i++) out.push(toHex(mix(b, WHITE, (LEVELS[i] - 10) / 255 * 0.95)));
    return out;
  }

  function isDark() { return document.documentElement.classList.contains('dark'); }
  function find(id) { for (var i = 0; i < PALETTES.length; i++) if (PALETTES[i].id === id) return PALETTES[i]; return PALETTES[0]; }
  function get() { try { return find(localStorage.getItem(KEY) || 'default').id; } catch (e) { return 'default'; } }

  function refresh() {
    var root = document.documentElement, p = find(get()), dark = isDark();
    var accent = p.accent, onAccent = p.onAccent, darkBase = p.darkBase || p.base;
    if (dark && p.dark) { accent = p.dark.accent || accent; onAccent = p.dark.onAccent || onAccent; darkBase = p.dark.darkBase || darkBase; }
    var sc = scale(accent), st = root.style;
    for (var k in sc) st.setProperty('--red-' + k, triplet(sc[k]));
    st.setProperty('--accent', accent);
    st.setProperty('--accent-rgb', triplet(hex2rgb(accent)));
    st.setProperty('--on-accent', onAccent);
    var s = surfaces(darkBase);
    for (var i = 0; i < s.length; i++) st.setProperty('--s' + i, s[i]);
    st.setProperty('--s1-rgb', triplet(hex2rgb(s[1])));
    st.setProperty('--s5-rgb', triplet(hex2rgb(s[5])));
    root.dataset.palette = p.id;
    root.dataset.onAccent = onAccent.toLowerCase() === '#ffffff' ? 'white' : 'custom';
    // Light-mode page tint (only Autumn changes the light page)
    if (p.cream) root.dataset.cream = '1'; else delete root.dataset.cream;
    st.setProperty('--light-body', p.cream ? '#fae4cf' : '');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? s[0] : (p.cream ? '#fae4cf' : '#ffffff'));
  }
  function set(id) { try { localStorage.setItem(KEY, find(id).id); } catch (e) {} refresh(); try { window.dispatchEvent(new Event('auksion-palette')); } catch (e) {} }

  window.AuksionPalette = { PALETTES: PALETTES, get: get, set: set, refresh: refresh };
  refresh();
})();
