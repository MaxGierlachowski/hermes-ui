// The web build (app/dist-web, the Expo web export) as the browser gets it. The build is made with the
// placeholder base BASE_PLACEHOLDER (app: npm run web:export): Expo Router writes it into every URL of
// index.html, into the bundle's asset and chunk paths and into the router's base URL. Serving replaces it
// with HERMES_UI_BASE_PATH ('' at /), so one build works at / and below any prefix. index.html also gets
// <base href="{base}/"> (relative URLs of manifest, icons, service worker and vendor modules) and a meta
// tag with the base path, auth mode and pairing URL (app/src/lib/page-config.ts reads it).
// app/scripts/web-base.mjs does the same replacement for static copies (desktop app, GitHub Pages).

export const BASE_PLACEHOLDER = '/__hermes_ui_base__';

const escAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The placeholder base replaced by the real one ('' or '/prefix'). */
export const withBasePath = (text, basePath = '') => text.split(BASE_PLACEHOLDER).join(basePath);

/** Does a file of the build carry the placeholder (index.html, the JS bundles)? */
export const needsBasePath = (rel) => rel === 'index.html' || /^_expo\/static\/js\/.+\.js$/.test(rel);

export function renderIndex(html, { basePath = '', auth = 'token', pairingUrl = '' } = {}) {
  const pageConfig = { base: basePath, auth, pairingUrl: auth === 'proxy' ? pairingUrl || null : null };
  const head = `<base href="${escAttr(`${basePath}/`)}">\n    <meta name="hermes-ui-config" content="${escAttr(JSON.stringify(pageConfig))}">`;
  return withBasePath(html, basePath).replace(/<base\s[^>]*>\s*/i, '').replace(/<head>/i, `<head>\n    ${head}`);
}
