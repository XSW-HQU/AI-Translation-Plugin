'use strict';

(function () {
  // Mobile navigation
  const toggle = document.getElementById('menuToggle');
  const nav = document.getElementById('nav');
  if (toggle && nav) {
    toggle.addEventListener('click', () => {
      const open = nav.classList.toggle('open');
      toggle.setAttribute('aria-expanded', String(open));
    });
    nav.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        nav.classList.remove('open');
        toggle.setAttribute('aria-expanded', 'false');
      });
    });
  }

  // Typewriter effect in HUD
  const target = document.getElementById('typeTarget');
  if (target) {
    const text = '你好，世界，这是一段选区文字。';
    let index = 0;
    const start = () => {
      if (index <= text.length) {
        target.textContent = text.slice(0, index++);
        setTimeout(start, index === 1 ? 1200 : 110);
      }
    };
    setTimeout(start, 1600);
  }

  // Scroll reveal
  const revealTargets = document.querySelectorAll('.section-head, .module-card, .list-item, .console-wrap, .step, .faq-item, .deploy-cta');
  if ('IntersectionObserver' in window && revealTargets.length) {
    revealTargets.forEach((el) => el.classList.add('reveal'));
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry, i) => {
        if (entry.isIntersecting) {
          setTimeout(() => entry.target.classList.add('visible'), i * 60);
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    revealTargets.forEach((el) => observer.observe(el));
  }
})();
