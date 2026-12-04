import type { Browser, BrowserContext } from '@playwright/test';
import { APP_URL, AUTHORITY_URL, Guard } from './test';
import { FixtureAuthority } from './authority';

/** A second isolated browser with its own synthetic authority and deny-by-default network. */
export async function secondLearner(browser: Browser) {
  const authority = new FixtureAuthority();
  authority.appOrigin = APP_URL;
  authority.publicOrigin = AUTHORITY_URL;
  const server = await authority.listen();
  const context: BrowserContext = await browser.newContext({ baseURL: APP_URL, serviceWorkers: 'block' });
  const guard = new Guard();
  context.on('page', page => guard.attach(page));
  const forbidden: string[] = [];
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(AUTHORITY_URL).origin) {
      if (url.pathname === '/v1/account') {
        const response = await route.fetch({ url: server.origin + url.pathname + url.search });
        const body = await response.json();
        if (body.account) { body.account.id = 'fixture-invitee'; body.account.did = 'did:plc:invitee'; }
        return route.fulfill({ response, json: body });
      }
      return route.continue({ url: server.origin + url.pathname + url.search });
    }
    if (url.origin === new URL(APP_URL).origin || url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
    if (/^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) return route.fulfill({ status: 200, body: '', contentType: url.hostname.includes('gstatic') ? 'font/woff2' : 'text/css' });
    if (/notorganic\.info$|openai\.com$|anthropic\.com$|generativelanguage\.googleapis\.com$|aiplatform\.googleapis\.com$|typesafe\.ai$|stripe\.com$|polar\.sh$|tavus\.io$|daily\.co$|keating\.help$|railway\.app$|posthog\.com$/i.test(url.hostname)) forbidden.push(url.origin);
    guard.blockedUrls.add(route.request().url());
    return route.abort('blockedbyclient');
  });
  await context.addInitScript(() => window.addEventListener('unhandledrejection', event => console.error(`[e2e-unhandledrejection] ${String(event.reason)}`)));
  return { context, authority, guard, forbidden, close: async () => { await context.close(); await server.close(); } };
}
