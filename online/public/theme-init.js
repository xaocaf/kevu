try {
  var t = localStorage.getItem('kevu-theme');
  if (t === 'fog' || t === 'ink') document.documentElement.dataset.theme = t;
} catch { /* storage unavailable */ }
