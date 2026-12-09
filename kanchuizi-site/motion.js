const hero = document.querySelector('.hero');
const toggle = document.querySelector('.motion-toggle');

toggle.addEventListener('click', () => {
  const paused = hero.classList.toggle('motion-paused');
  toggle.setAttribute('aria-pressed', String(paused));
});

hero.classList.add('motion-ready');
toggle.hidden = false;
