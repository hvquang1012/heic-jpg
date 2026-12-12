// Hiệu ứng tuyết rơi nhẹ toàn màn hình (tự dừng khi mở hộp thoại, ẩn tab, hoặc tắt chế độ Giáng sinh).

const FLAKE_COUNT = 65;

let canvas = null;
let ctx = null;
let flakes = [];
let rafId = 0;
let width = 0;
let height = 0;
let dpr = 1;
let initialized = false;
let reduceMotionQuery = null;

function isDarkMode() {
  const t = document.documentElement.dataset.theme;
  if (t) return t === 'dark';
  return matchMedia('(prefers-color-scheme: dark)').matches;
}

function shouldRunSnow() {
  if (!canvas) return false;
  if (document.documentElement.dataset.xmas === '0') return false;
  if (document.hidden) return false;
  if (reduceMotionQuery?.matches) return false;
  if (document.querySelector('dialog[open]')) return false;
  return true;
}

function makeFlake(randomY = false) {
  const roll = Math.random();
  let tier = 0;
  if (roll > 0.85) tier = 2; // tinh thể 6 cánh rơi gần
  else if (roll > 0.45) tier = 1; // bông tuyết vừa

  const w = width || window.innerWidth || 1280;
  const h = height || window.innerHeight || 800;

  if (tier === 0) {
    return {
      tier,
      x: Math.random() * w,
      y: randomY ? Math.random() * h : -8 - Math.random() * 40,
      r: 1.2 + Math.random() * 1.0,
      vy: 0.35 + Math.random() * 0.4,
      vx: (Math.random() - 0.5) * 0.2,
      swayAmp: 0.2 + Math.random() * 0.35,
      swayFreq: 0.008 + Math.random() * 0.01,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.35 + Math.random() * 0.3,
    };
  }
  if (tier === 1) {
    return {
      tier,
      x: Math.random() * w,
      y: randomY ? Math.random() * h : -12 - Math.random() * 50,
      r: 2.3 + Math.random() * 1.5,
      vy: 0.75 + Math.random() * 0.6,
      vx: (Math.random() - 0.5) * 0.25,
      swayAmp: 0.35 + Math.random() * 0.55,
      swayFreq: 0.01 + Math.random() * 0.012,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.5 + Math.random() * 0.35,
    };
  }
  return {
    tier,
    x: Math.random() * w,
    y: randomY ? Math.random() * h : -16 - Math.random() * 60,
    r: 4.0 + Math.random() * 2.0,
    vy: 1.0 + Math.random() * 0.6,
    vx: (Math.random() - 0.5) * 0.3,
    swayAmp: 0.45 + Math.random() * 0.65,
    swayFreq: 0.009 + Math.random() * 0.01,
    phase: Math.random() * Math.PI * 2,
    angle: Math.random() * Math.PI,
    spin: (Math.random() - 0.5) * 0.018,
    alpha: 0.55 + Math.random() * 0.3,
  };
}

function resize() {
  if (!canvas) return;
  width = window.innerWidth;
  height = window.innerHeight;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function drawCrystal(x, y, r, angle) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI) / 3;
    const dx = Math.cos(a) * r;
    const dy = Math.sin(a) * r;
    ctx.moveTo(-dx, -dy);
    ctx.lineTo(dx, dy);
  }
  ctx.stroke();
  ctx.restore();
}

function tick() {
  if (!shouldRunSnow()) {
    stopLoop();
    return;
  }
  ctx.clearRect(0, 0, width, height);
  const dark = isDarkMode();

  ctx.save();
  if (!dark) {
    ctx.shadowColor = 'rgba(120, 90, 80, 0.24)';
    ctx.shadowBlur = 3;
  }

  for (let i = 0; i < flakes.length; i++) {
    const f = flakes[i];
    f.phase += f.swayFreq;
    f.x += f.vx + Math.sin(f.phase) * f.swayAmp;
    f.y += f.vy;

    if (f.y > height + 16) {
      flakes[i] = makeFlake(false);
      continue;
    }
    if (f.x < -16) f.x = width + 16;
    else if (f.x > width + 16) f.x = -16;

    const a = dark ? f.alpha * 0.82 : Math.min(0.92, f.alpha + 0.12);
    if (f.tier === 2) {
      f.angle += f.spin;
      ctx.strokeStyle = `rgba(255, 255, 255, ${a.toFixed(3)})`;
      ctx.lineWidth = 1.25;
      ctx.lineCap = 'round';
      drawCrystal(f.x, f.y, f.r, f.angle);
    } else {
      ctx.fillStyle = `rgba(255, 255, 255, ${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
  rafId = requestAnimationFrame(tick);
}

function startLoop() {
  if (rafId || !canvas) return;
  canvas.classList.remove('snow-paused');
  rafId = requestAnimationFrame(tick);
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  if (canvas) {
    canvas.classList.add('snow-paused');
    if (ctx) ctx.clearRect(0, 0, width, height);
  }
}

export function syncSnowState() {
  if (!canvas) return;
  if (shouldRunSnow()) startLoop();
  else stopLoop();
}

export function initSnow() {
  if (initialized) return syncSnowState();
  canvas = document.getElementById('snow-canvas');
  if (!canvas) return;
  ctx = canvas.getContext('2d');
  if (!ctx) return;
  initialized = true;

  reduceMotionQuery = matchMedia('(prefers-reduced-motion: reduce)');
  resize();
  flakes = Array.from({ length: FLAKE_COUNT }, () => makeFlake(true));

  window.addEventListener('resize', resize, { passive: true });
  document.addEventListener('visibilitychange', syncSnowState);
  reduceMotionQuery.addEventListener?.('change', syncSnowState);

  const observer = new MutationObserver(syncSnowState);
  for (const dlg of document.querySelectorAll('dialog')) {
    observer.observe(dlg, { attributes: true, attributeFilter: ['open'] });
  }

  syncSnowState();
}
