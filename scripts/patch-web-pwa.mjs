import fs from 'node:fs';
import path from 'node:path';

const htmlPath = path.resolve(process.cwd(), 'dist', 'index.html');
let html = fs.readFileSync(htmlPath, 'utf8');

const pwaHead = `
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="default" />
    <meta name="apple-mobile-web-app-title" content="Astro" />
    <meta name="theme-color" content="#F6EFE6" />
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/manifest.json" />`;

html = html
  .replace(
    '<meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />'
  )
  .replace(
    'height: 100%;\n      }',
    'height: 100%;\n        background-color: #F6EFE6;\n      }'
  )
  .replace('<title>Astro POS</title>', `<title>Astro</title>${pwaHead}`);

fs.writeFileSync(htmlPath, html, 'utf8');
console.log('Patched dist/index.html with iOS Safari PWA tags.');
