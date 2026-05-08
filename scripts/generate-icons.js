// Generates assets/icon.png, assets/adaptive-icon.png, assets/splash-icon.png
const sharp = require('sharp');
const path  = require('path');

const ASSETS = path.join(__dirname, '..', 'assets');

// ── SVG Design: Mindful Tasks logo ─────────────────────────────────────────
// Purple gradient bg · White checkmark · Task-list bullets
const iconSVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1024" y2="1024" gradientUnits="userSpaceOnUse">
      <stop offset="0%"   stop-color="#8B5CF6"/>
      <stop offset="50%"  stop-color="#6C63FF"/>
      <stop offset="100%" stop-color="#7C3AED"/>
    </linearGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
      <stop offset="0%"   stop-color="rgba(255,255,255,0.18)"/>
      <stop offset="100%" stop-color="rgba(255,255,255,0)"/>
    </linearGradient>
    <filter id="glow">
      <feGaussianBlur in="SourceGraphic" stdDeviation="8" result="blur"/>
      <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>

  <!-- Background rounded rect -->
  <rect width="1024" height="1024" rx="220" fill="url(#bg)"/>
  <!-- Sheen overlay -->
  <rect width="1024" height="520" rx="220" fill="url(#sheen)"/>

  <!-- Soft decorative ring -->
  <circle cx="512" cy="440" r="300" fill="none" stroke="rgba(255,255,255,0.10)" stroke-width="3"/>
  <circle cx="512" cy="440" r="240" fill="rgba(255,255,255,0.07)"/>

  <!-- Checkmark (main icon) with glow -->
  <path d="M 315 450 L 445 590 L 720 310"
        stroke="rgba(255,255,255,0.35)" stroke-width="96" fill="none"
        stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M 315 450 L 445 590 L 720 310"
        stroke="white" stroke-width="72" fill="none"
        stroke-linecap="round" stroke-linejoin="round"
        filter="url(#glow)"/>

  <!-- Task list lines with bullet dots -->
  <circle cx="296" cy="685" r="14" fill="rgba(255,255,255,0.90)"/>
  <rect   x="324" y="673" width="160" height="24" rx="12" fill="rgba(255,255,255,0.90)"/>

  <circle cx="296" cy="738" r="14" fill="rgba(255,255,255,0.55)"/>
  <rect   x="324" y="726" width="300" height="18" rx="9"  fill="rgba(255,255,255,0.55)"/>

  <circle cx="296" cy="784" r="14" fill="rgba(255,255,255,0.28)"/>
  <rect   x="324" y="773" width="220" height="14" rx="7"  fill="rgba(255,255,255,0.28)"/>
</svg>`;

// Foreground-only SVG for Android adaptive icon (transparent bg)
const adaptiveSVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <filter id="glow">
      <feGaussianBlur in="SourceGraphic" stdDeviation="8" result="blur"/>
      <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>
  <!-- Checkmark -->
  <path d="M 315 450 L 445 590 L 720 310"
        stroke="rgba(255,255,255,0.35)" stroke-width="96" fill="none"
        stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M 315 450 L 445 590 L 720 310"
        stroke="white" stroke-width="72" fill="none"
        stroke-linecap="round" stroke-linejoin="round"
        filter="url(#glow)"/>
  <!-- Task list -->
  <circle cx="296" cy="685" r="14" fill="rgba(255,255,255,0.90)"/>
  <rect   x="324" y="673" width="160" height="24" rx="12" fill="rgba(255,255,255,0.90)"/>
  <circle cx="296" cy="738" r="14" fill="rgba(255,255,255,0.55)"/>
  <rect   x="324" y="726" width="300" height="18" rx="9"  fill="rgba(255,255,255,0.55)"/>
  <circle cx="296" cy="784" r="14" fill="rgba(255,255,255,0.28)"/>
  <rect   x="324" y="773" width="220" height="14" rx="7"  fill="rgba(255,255,255,0.28)"/>
</svg>`;

// ── Splash: FULL canvas 1242×2688 with dark gradient background baked in
// resizeMode "cover" in app.json → fills every screen size perfectly
const splashSVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="1242" height="2688" viewBox="0 0 1242 2688">
  <defs>
    <linearGradient id="bgSp" x1="0" y1="0" x2="1242" y2="2688" gradientUnits="userSpaceOnUse">
      <stop offset="0%"   stop-color="#0F0C29"/>
      <stop offset="50%"  stop-color="#1a1550"/>
      <stop offset="100%" stop-color="#0F0C29"/>
    </linearGradient>
    <linearGradient id="iconBg" x1="0" y1="0" x2="1" y2="1" gradientUnits="objectBoundingBox">
      <stop offset="0%"   stop-color="#8B5CF6"/>
      <stop offset="100%" stop-color="#6C63FF"/>
    </linearGradient>
    <filter id="glow">
      <feGaussianBlur in="SourceGraphic" stdDeviation="12" result="blur"/>
      <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>

  <!-- Dark gradient background -->
  <rect width="1242" height="2688" fill="url(#bgSp)"/>

  <!-- Soft ambient glow behind icon -->
  <circle cx="621" cy="1240" r="380" fill="rgba(108,99,255,0.12)"/>
  <circle cx="621" cy="1240" r="260" fill="rgba(108,99,255,0.10)"/>

  <!-- Decorative rings -->
  <circle cx="621" cy="1240" r="320" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="2"/>
  <circle cx="621" cy="1240" r="420" fill="none" stroke="rgba(255,255,255,0.03)" stroke-width="1"/>

  <!-- App icon rounded square -->
  <rect x="371" y="990" width="500" height="500" rx="110" fill="url(#iconBg)"/>
  <!-- Sheen on icon -->
  <rect x="371" y="990" width="500" height="250" rx="110" fill="rgba(255,255,255,0.10)"/>

  <!-- Checkmark inside icon -->
  <path d="M 490 1255 L 585 1360 L 765 1140"
        stroke="rgba(255,255,255,0.30)" stroke-width="84" fill="none"
        stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M 490 1255 L 585 1360 L 765 1140"
        stroke="white" stroke-width="64" fill="none"
        stroke-linecap="round" stroke-linejoin="round"
        filter="url(#glow)"/>

  <!-- Task list bullets inside icon -->
  <circle cx="466" cy="1408" r="14" fill="rgba(255,255,255,0.80)"/>
  <rect   x="492"  y="1396" width="130" height="22" rx="11" fill="rgba(255,255,255,0.80)"/>
  <circle cx="466" cy="1450" r="14" fill="rgba(255,255,255,0.45)"/>
  <rect   x="492"  y="1440" width="220" height="16" rx="8"  fill="rgba(255,255,255,0.45)"/>

  <!-- App name -->
  <text x="621" y="1590"
        text-anchor="middle"
        font-family="-apple-system, Helvetica Neue, Arial, sans-serif"
        font-size="78" font-weight="800" letter-spacing="2"
        fill="white">Mindful Tasks</text>

  <!-- Tagline -->
  <text x="621" y="1664"
        text-anchor="middle"
        font-family="-apple-system, Helvetica Neue, Arial, sans-serif"
        font-size="34" font-weight="400" letter-spacing="0.5"
        fill="rgba(255,255,255,0.50)">Organiza tu mente. Un paso a la vez.</text>
</svg>`;

// ── Feature Graphic: 1024×500 for Play Store listing ─────────────────────────
const featureSVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="500" viewBox="0 0 1024 500">
  <defs>
    <linearGradient id="bgFG" x1="0" y1="0" x2="1024" y2="500" gradientUnits="userSpaceOnUse">
      <stop offset="0%"   stop-color="#1a1040"/>
      <stop offset="50%"  stop-color="#6C63FF"/>
      <stop offset="100%" stop-color="#9B59B6"/>
    </linearGradient>
    <linearGradient id="wh" x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
      <stop offset="0%"   stop-color="rgba(255,255,255,0.14)"/>
      <stop offset="100%" stop-color="rgba(255,255,255,0)"/>
    </linearGradient>
    <filter id="softglow">
      <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur"/>
      <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>
  <!-- Background -->
  <rect width="1024" height="500" fill="url(#bgFG)"/>
  <!-- Top-left sheen -->
  <ellipse cx="180" cy="120" rx="320" ry="200" fill="rgba(255,255,255,0.06)"/>
  <!-- Bottom-right circle -->
  <circle cx="900" cy="430" r="260" fill="rgba(0,0,0,0.18)"/>
  <circle cx="900" cy="430" r="180" fill="rgba(108,99,255,0.25)"/>
  <!-- Large decorative ring -->
  <circle cx="900" cy="250" r="220" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="2"/>

  <!-- Icon box (left side) -->
  <rect x="80" y="100" width="260" height="260" rx="56" fill="rgba(255,255,255,0.12)"/>
  <rect x="80" y="100" width="260" height="260" rx="56" fill="url(#wh)"/>
  <!-- Checkmark inside icon box -->
  <path d="M 148 242 L 200 302 L 300 182"
        stroke="rgba(255,255,255,0.25)" stroke-width="44" fill="none"
        stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M 148 242 L 200 302 L 300 182"
        stroke="white" stroke-width="32" fill="none"
        stroke-linecap="round" stroke-linejoin="round"
        filter="url(#softglow)"/>
  <!-- Bullets in icon box -->
  <circle cx="153" cy="318" r="7"  fill="rgba(255,255,255,0.80)"/>
  <rect   x="168"  y="312" width="72" height="12" rx="6" fill="rgba(255,255,255,0.80)"/>
  <circle cx="153" cy="340" r="7"  fill="rgba(255,255,255,0.45)"/>
  <rect   x="168"  y="334" width="100" height="9" rx="4" fill="rgba(255,255,255,0.45)"/>

  <!-- App name & tagline (right side) -->
  <text x="390" y="218"
        font-family="-apple-system, Helvetica Neue, Arial, sans-serif"
        font-size="60" font-weight="800" fill="white" letter-spacing="1">Mindful Tasks</text>
  <text x="393" y="260"
        font-family="-apple-system, Helvetica Neue, Arial, sans-serif"
        font-size="22" font-weight="400" fill="rgba(255,255,255,0.75)" letter-spacing="0.5">Organiza tu mente. Un paso a la vez.</text>

  <!-- Feature pills -->
  <rect x="393" y="296" width="170" height="38" rx="19" fill="rgba(255,255,255,0.15)"/>
  <text x="478" y="320" text-anchor="middle"
        font-family="-apple-system, Helvetica Neue, Arial, sans-serif"
        font-size="15" font-weight="600" fill="white">✓ Sesiones de foco</text>

  <rect x="578" y="296" width="150" height="38" rx="19" fill="rgba(255,255,255,0.15)"/>
  <text x="653" y="320" text-anchor="middle"
        font-family="-apple-system, Helvetica Neue, Arial, sans-serif"
        font-size="15" font-weight="600" fill="white">✓ Gamificación</text>

  <rect x="393" y="348" width="138" height="38" rx="19" fill="rgba(255,255,255,0.15)"/>
  <text x="462" y="372" text-anchor="middle"
        font-family="-apple-system, Helvetica Neue, Arial, sans-serif"
        font-size="15" font-weight="600" fill="white">✓ Recordatorios</text>

  <rect x="546" y="348" width="136" height="38" rx="19" fill="rgba(255,255,255,0.15)"/>
  <text x="614" y="372" text-anchor="middle"
        font-family="-apple-system, Helvetica Neue, Arial, sans-serif"
        font-size="15" font-weight="600" fill="white">✓ Sin publicidad</text>

  <rect x="697" y="348" width="160" height="38" rx="19" fill="rgba(255,255,255,0.15)"/>
  <text x="777" y="372" text-anchor="middle"
        font-family="-apple-system, Helvetica Neue, Arial, sans-serif"
        font-size="15" font-weight="600" fill="white">✓ iOS &amp; Android</text>
</svg>`;

async function run() {
  const buf      = Buffer.from(iconSVG.trim());
  const adaptBuf = Buffer.from(adaptiveSVG.trim());
  const splBuf   = Buffer.from(splashSVG.trim());
  const featBuf  = Buffer.from(featureSVG.trim());

  await sharp(buf).resize(1024, 1024).png().toFile(path.join(ASSETS, 'icon.png'));
  console.log('✓ icon.png (1024x1024)');

  await sharp(adaptBuf).resize(1024, 1024).png().toFile(path.join(ASSETS, 'adaptive-icon.png'));
  console.log('✓ adaptive-icon.png (1024x1024)');

  await sharp(buf).resize(512, 512).png().toFile(path.join(ASSETS, 'icon-512.png'));
  console.log('✓ icon-512.png  (Play Store upload)');

  // Splash: full 1242×2688 with dark bg baked in, resizeMode "cover" in app.json
  await sharp(splBuf).resize(1242, 2688).png().toFile(path.join(ASSETS, 'splash.png'));
  console.log('✓ splash.png (1242x2688 full canvas)');

  // Feature Graphic for Play Store
  await sharp(featBuf).resize(1024, 500).png().toFile(path.join(ASSETS, 'feature-graphic.png'));
  console.log('✓ feature-graphic.png (1024x500 Play Store)');

  console.log('\nDone! All assets written to assets/');
}

run().catch(err => { console.error(err); process.exit(1); });
