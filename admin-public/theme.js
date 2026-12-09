try {
  const theme = localStorage.getItem('ops-theme');
  if (theme) document.documentElement.dataset.theme = theme;
} catch {}
