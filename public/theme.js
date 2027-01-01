// Loaded before the page is drawn, so the chosen theme never flashes.
const theme = localStorage.getItem('theme');
if (theme) document.documentElement.dataset.theme = theme;
