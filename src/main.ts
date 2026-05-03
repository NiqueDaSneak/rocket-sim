import { boot } from './boot';

boot().catch((err) => {
  console.error('[rocket-sim] fatal:', err);
  const fatal = document.getElementById('fatal');
  const msg = document.getElementById('fatal-msg');
  if (fatal && msg) {
    fatal.classList.add('show');
    msg.textContent = String(err?.message ?? err);
  }
});
