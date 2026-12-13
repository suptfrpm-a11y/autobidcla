try {
  var savedTheme = localStorage.getItem('autobid_theme_mode_v1');
  if (savedTheme === 'dark') {
    document.documentElement.classList.add('dark');
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.style.colorScheme = 'dark';
  }
} catch (e) {}
