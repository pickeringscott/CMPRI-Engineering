"""Check the sign-in-to-desktop transition with local fixtures.

Run against the local app with CMPRI_UI_BASE=http://localhost:3116.
The development hostname must be allowed by Next's HMR origin check.
"""
from cmpri_fixture import *

ARCHIVED_FRAME = 'iframe[src*="/backgrounds/thanksgiving-animated/"], iframe[src*="/backgrounds/illinois-iowa/"]'
ARCHIVED_ROUTES = ('/backgrounds/thanksgiving-animated/', '/backgrounds/illinois-iowa/')


async def verify_first_paint():
    """The approved sign-in colors appear before app JavaScript runs."""
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
        context = await browser.new_context(viewport={'width': 390, 'height': 844}, java_script_enabled=False, service_workers='block')
        page = await context.new_page()
        api_requests = []
        page.on('request', lambda request: api_requests.append(request.url) if '/api/' in request.url else None)
        try:
            await page.goto(BASE + '/', wait_until='domcontentloaded')
            await page.locator('.cmpri-sign-in-card').wait_for(state='visible')
            await expect(page.locator(ARCHIVED_FRAME)).to_have_count(0)
            result = await page.evaluate('''() => {
              const style = target => getComputedStyle(document.querySelector(target));
              return {
                cardBackground: style('.cmpri-sign-in-card').backgroundImage,
                cardColor: style('.cmpri-sign-in-card').color,
                cardBorder: style('.cmpri-sign-in-card').borderColor,
                checkbox: style('input[type=checkbox]').accentColor,
                link: style('.cmpri-sign-in-link').color,
                body: style('body').backgroundColor
              };
            }''')
            assert result == {
                'cardBackground': 'linear-gradient(rgba(15, 23, 42, 0.95), rgba(2, 6, 23, 0.95))',
                'cardColor': 'rgb(241, 245, 249)',
                'cardBorder': 'rgb(51, 65, 85)',
                'checkbox': 'rgb(223, 172, 81)',
                'link': 'rgb(255, 219, 145)',
                'body': 'rgb(8, 15, 32)',
            }, result
            assert not api_requests, api_requests
            output = OUT / 'signin-first-paint-no-js.png'
            await page.screenshot(path=str(output), full_page=True)
            print(json.dumps({'firstPaintWithoutJavaScript': True, 'paletteBeforeHydration': result,
                'apiRequests': api_requests, 'screenshot': str(output)}), flush=True)
        finally:
            await context.close()
            await browser.close()


async def verify(role, destination, width, height):
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
        context = await browser.new_context(viewport={'width': width, 'height': height},
                                            is_mobile=width < 640, has_touch=width < 640,
                                            service_workers='block')
        await install(context, role)
        signin_released, dashboard_released = asyncio.Event(), asyncio.Event()
        signin_requested, dashboard_requested = asyncio.Event(), asyncio.Event()
        calls, errors, artwork_requests = 0, [], []

        async def session(route):
            nonlocal calls
            calls += 1
            if calls == 1:
                signin_requested.set()
                await signin_released.wait()
            else:
                dashboard_requested.set()
                await dashboard_released.wait()
            await route.fulfill(content_type='application/json', body=json.dumps({
                'user': {'id': UID, 'name': 'Alex Morgan', 'role': role, 'email': 'fixture@example.invalid'},
                'hotelId': HOTEL, 'landing': destination, 'capabilities': CAPS[role],
            }))

        await context.route('**/api/session', session)
        page = await context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('request', lambda request: artwork_requests.append(request.url)
                if urlparse(request.url).path.startswith(ARCHIVED_ROUTES) else None)
        try:
            await page.goto(BASE + '/', wait_until='domcontentloaded')
            await asyncio.wait_for(signin_requested.wait(), 60)
            await expect(page.locator(ARCHIVED_FRAME)).to_have_count(0)
            await expect(page.locator('#seasonal-stage')).to_have_count(1)
            await expect(page.locator('#seasonal-weather-playback')).to_have_count(0)
            await page.evaluate('''() => {
              window.signInStage = document.querySelector('#seasonal-stage');
              window.signInChrome = getComputedStyle(document.querySelector('.cmpri-sign-in-card')).backgroundImage;
            }''')
            signin_released.set()
            await asyncio.wait_for(dashboard_requested.wait(), 60)
            await page.wait_for_url('**' + destination, timeout=60000)
            loading = page.locator('main[aria-busy="true"]')
            await loading.wait_for(state='visible')
            await expect(page.locator(ARCHIVED_FRAME)).to_have_count(0)
            assert await page.locator('.cmpri-desktop-topbar:visible').count() == 0, 'Desktop controls appeared before authorization'
            assert await page.locator('[data-dashboard-account]').count() == 0, 'Account details appeared before authorization'
            dashboard_released.set()
            await page.locator('.cmpri-desktop-topbar').wait_for(state='visible', timeout=60000)
            assert await page.evaluate("window.signInStage === document.querySelector('#seasonal-stage')"), 'The weather scene was remounted on sign-in'
            assert await page.evaluate("window.signInChrome === getComputedStyle(document.querySelector('.cmpri-desktop-topbar')).backgroundImage"), 'Sign-in and desktop chrome differ'
            await page.wait_for_timeout(100)
            await expect(page.locator(ARCHIVED_FRAME)).to_have_count(0)
            assert not artwork_requests, artwork_requests
            assert not errors, errors
            output = OUT / f'signin-transition-{role}-{width}.png'
            await page.screenshot(path=str(output), full_page=True)
            print(json.dumps({'role': role, 'destination': destination, 'width': width,
                'authorizedControlsHiddenUntilVerified': True, 'archivedArtworkInactive': True,
                'artworkRequests': len(artwork_requests), 'errors': errors, 'screenshot': str(output)}), flush=True)
        finally:
            signin_released.set()
            dashboard_released.set()
            await context.close()
            await browser.close()


async def main():
    await verify_first_paint()
    if os.environ.get('CMPRI_SIGNIN_FIRST_PAINT_ONLY') == '1':
        return
    for role, destination in [('chief_engineer', '/engineering'), ('front_desk', '/front-desk')]:
        for width, height in [(1440, 900), (390, 844)]:
            await verify(role, destination, width, height)


asyncio.run(main())
