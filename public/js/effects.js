/**
 * Ambient starlight bokeh background & golden confetti celebration physics.
 * Automatically honors prefers-reduced-motion.
 */

const reducedMotion = () =>
  window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function startAmbientStarlight(canvas) {
  if (!canvas || reducedMotion()) return () => {};
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};

  let width = 0;
  let height = 0;
  let rafId = 0;
  const particles = [];

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const initParticles = () => {
    particles.length = 0;
    const count = Math.min(54, Math.max(24, Math.floor((width * height) / 28000)));
    for (let i = 0; i < count; i++) {
      const isStar = i % 3 === 0;
      particles.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r: isStar ? 1.4 + Math.random() * 1.8 : 1.5 + Math.random() * 3.4,
        vx: (Math.random() - 0.5) * 0.16,
        vy: -0.08 - Math.random() * 0.22,
        phase: Math.random() * Math.PI * 2,
        speed: 0.008 + Math.random() * 0.014,
        isStar,
        hue: i % 5 === 0 ? '255, 214, 150' : '232, 198, 126',
      });
    }
  };

  resize();
  initParticles();

  const onResize = () => {
    resize();
    initParticles();
  };
  window.addEventListener('resize', onResize);

  const drawFourPointStar = (x, y, radius, alpha, rgb) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = `rgba(${rgb}, ${alpha})`;
    ctx.beginPath();
    const inner = radius * 0.34;
    for (let i = 0; i < 8; i++) {
      const r = i % 2 === 0 ? radius * 1.8 : inner;
      const angle = (i * Math.PI) / 4;
      const px = Math.cos(angle) * r;
      const py = Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  const tick = () => {
    ctx.clearRect(0, 0, width, height);

    for (const p of particles) {
      p.x += p.vx;
      p.y += p.vy;
      p.phase += p.speed;

      if (p.y < -20) {
        p.y = height + 20;
        p.x = Math.random() * width;
      }
      if (p.x < -20) p.x = width + 20;
      if (p.x > width + 20) p.x = -20;

      const alpha = 0.14 + 0.34 * (0.5 + 0.5 * Math.sin(p.phase));
      if (p.isStar) {
        drawFourPointStar(p.x, p.y, p.r, alpha, p.hue);
      } else {
        const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 3.2);
        grad.addColorStop(0, `rgba(${p.hue}, ${alpha * 0.9})`);
        grad.addColorStop(1, `rgba(${p.hue}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', onResize);
  };
}

let confettiPieces = [];
let confettiRaf = 0;

export function launchConfettiBurst(canvas, options = {}) {
  if (!canvas || reducedMotion()) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const originX = options.x ?? width * 0.5;
  const originY = options.y ?? height * 0.42;
  const count = options.count ?? 90;
  const palette = ['#f5dfa8', '#dfb969', '#c79a44', '#fcf8ef', '#d45a67', '#7ed1ae'];

  for (let i = 0; i < count; i++) {
    const angle = -Math.PI * 0.5 + (Math.random() - 0.5) * Math.PI * 1.45;
    const velocity = 5 + Math.random() * 9.5;
    confettiPieces.push({
      x: originX + (Math.random() - 0.5) * 36,
      y: originY + (Math.random() - 0.5) * 24,
      vx: Math.cos(angle) * velocity,
      vy: Math.sin(angle) * velocity - 2.2,
      size: 5 + Math.random() * 6,
      aspect: 0.45 + Math.random() * 0.55,
      rotation: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.24,
      color: palette[i % palette.length],
      life: 1,
      decay: 0.008 + Math.random() * 0.008,
      shape: i % 4 === 0 ? 'circle' : 'ribbon',
    });
  }

  if (confettiRaf) return;

  const animate = () => {
    ctx.clearRect(0, 0, width, height);
    const next = [];

    for (const c of confettiPieces) {
      c.x += c.vx;
      c.y += c.vy;
      c.vx *= 0.985;
      c.vy += 0.22;
      c.rotation += c.vr;
      c.life -= c.decay;

      if (c.life > 0 && c.y < height + 40) {
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.rotation);
        ctx.globalAlpha = Math.max(0, Math.min(1, c.life * 1.4));
        ctx.fillStyle = c.color;
        if (c.shape === 'circle') {
          ctx.beginPath();
          ctx.arc(0, 0, c.size * 0.42, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-c.size / 2, (-c.size * c.aspect) / 2, c.size, c.size * c.aspect);
        }
        ctx.restore();
        next.push(c);
      }
    }

    confettiPieces = next;
    if (confettiPieces.length > 0) {
      confettiRaf = requestAnimationFrame(animate);
    } else {
      ctx.clearRect(0, 0, width, height);
      confettiRaf = 0;
    }
  };

  confettiRaf = requestAnimationFrame(animate);
}
