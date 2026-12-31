if (window.tailwind) {
  const neutral = {
    50: '#fafafa', 100: '#f5f5f5', 200: '#e5e5e5', 300: '#d4d4d4', 400: '#a3a3a3',
    500: '#737373', 600: '#525252', 700: '#404040', 800: '#262626', 900: '#171717', 950: '#0a0a0a'
  };
  // "red" is the site accent: it follows the palette chosen in Settings > Theme (see /palette.js)
  const accent = {};
  [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].forEach((n) => {
    accent[n] = 'rgb(var(--red-' + n + ') / <alpha-value>)';
  });
  window.tailwind.config = {
    darkMode: 'class',
    theme: { extend: { colors: { gray: neutral, slate: neutral, red: accent } } }
  };
}
