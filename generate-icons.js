#!/usr/bin/env node
// Run with: node generate-icons.js
const sharp = require('sharp');
const path  = require('path');
const fs    = require('fs');

const ASSETS = path.join(__dirname, 'assets');

// Read the original SVG, strip XML declaration and root <svg> wrapper
const originalSVG = fs.readFileSync(path.join(ASSETS, 'meditation-svgrepo-com.svg'), 'utf8');
const innerContent = originalSVG
  .replace(/^[\s\S]*?<svg[^>]*>/, '')   // remove everything up to and including <svg ...>
  .replace(/<\/svg>\s*$/, '')            // remove closing </svg>
  .trim();

// Build icon SVG: purple gradient bg + white meditation icon centered
function makeIconSVG(size, opts = {}) {
  const { rounded = true, paddingFactor = 0.165 } = opts;
  const pad       = Math.round(size * paddingFactor);
  const innerSize = size - pad * 2;
  const rx        = rounded ? Math.round(size * 0.22) : 0;
  const scale     = (innerSize / 512).toFixed(8);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1" gradientUnits="objectBoundingBox">
      <stop offset="0%" stop-color="#7C72FF"/>
      <stop offset="100%" stop-color="#A855F7"/>
    </linearGradient>
  </defs>
  <rect width="${size}" height="${size}" rx="${rx}" ry="${rx}" fill="url(#bg)"/>
  <g fill="white" transform="translate(${pad},${pad}) scale(${scale})">
    ${innerContent}
  </g>
</svg>`;
}

// Build splash SVG: full gradient bg + centered icon (no rounded bg on icon itself)
function makeSplashSVG(w, h) {
  const iconSize  = Math.round(Math.min(w, h) * 0.30);
  const pad       = Math.round(iconSize * 0.0);   // icon fills full iconSize, bg is the splash
  const innerSize = iconSize;
  const x         = Math.round((w - innerSize) / 2);
  const y         = Math.round((h - innerSize) / 2) - Math.round(h * 0.03); // slightly above center
  const scale     = (innerSize / 512).toFixed(8);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="bg" x1="0.2" y1="0" x2="0.8" y2="1" gradientUnits="objectBoundingBox">
      <stop offset="0%"   stop-color="#7C72FF"/>
      <stop offset="55%"  stop-color="#6C36C8"/>
      <stop offset="100%" stop-color="#150A2A"/>
    </linearGradient>
    <!-- soft glow behind icon -->
    <radialGradient id="glow" cx="50%" cy="50%" r="50%">
      <stop offset="0%"   stop-color="#A991FF" stop-opacity="0.35"/>
      <stop offset="100%" stop-color="#150A2A" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <!-- glow circle -->
  <ellipse cx="${w/2}" cy="${h/2 - h*0.03}" rx="${iconSize * 0.85}" ry="${iconSize * 0.85}" fill="url(#glow)"/>
  <g fill="white" transform="translate(${x},${y}) scale(${scale})">
    ${innerContent}
  </g>
</svg>`;
}

async function main() {
  console.log('Generating Mindful Tasks icons from SVG...\n');

  // 1. icon.png — 1024×1024 iOS app icon (rounded bg)
  await sharp(Buffer.from(makeIconSVG(1024, { rounded: true })))
    .png().toFile(path.join(ASSETS, 'icon.png'));
  console.log('✓ icon.png (1024×1024)');

  // 2. adaptive-icon.png — 1024×1024 Android adaptive icon (system handles shape)
  await sharp(Buffer.from(makeIconSVG(1024, { rounded: false, paddingFactor: 0.26 })))
    .png().toFile(path.join(ASSETS, 'adaptive-icon.png'));
  console.log('✓ adaptive-icon.png (1024×1024)');

  // 3. favicon.png — 48×48 web
  await sharp(Buffer.from(makeIconSVG(256, { rounded: true })))
    .resize(48, 48).png().toFile(path.join(ASSETS, 'favicon.png'));
  console.log('✓ favicon.png (48×48)');

  // 4. splash.png — 1284×2778 iPhone Pro Max full-screen splash
  await sharp(Buffer.from(makeSplashSVG(1284, 2778)))
    .png().toFile(path.join(ASSETS, 'splash.png'));
  console.log('✓ splash.png (1284×2778)');

  // 5. splash-icon.png — 200×200 small icon for expo splash
  await sharp(Buffer.from(makeIconSVG(512, { rounded: true })))
    .resize(200, 200).png().toFile(path.join(ASSETS, 'splash-icon.png'));
  console.log('✓ splash-icon.png (200×200)');

  console.log('\nAll icons generated successfully!');
}

main().catch(err => { console.error(err); process.exit(1); });
