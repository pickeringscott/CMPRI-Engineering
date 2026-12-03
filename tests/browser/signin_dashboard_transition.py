"""Check the sign-in-to-desktop transition with local fixtures.

Run against the preview-mode local app with CMPRI_UI_BASE=http://localhost:3116.
The development hostname must be allowed by Next's HMR origin check.
"""
from types import SimpleNamespace
from cmpri_fixture import *

ARCHIVED_FRAME = 'iframe[src*="/backgrounds/thanksgiving-animated/"], iframe[src*="/backgrounds/illinois-iowa/"]'
ARCHIVED_ROUTES = ('/backgrounds/thanksgiving-animated/', '/backgrounds/illinois-iowa/')
SCENE_ASSETS = '/backgrounds/desktop-weather/'
PORTRAIT = SCENE_ASSETS + 'santa-and-grinch.webp'
MOBILE_BLUE = 'rgb(8, 15, 32)'
MOBILE_SCENE = '#seasonal-stage, #seasonal-weather-icons, [data-cmpri-weather-widget], [data-cmpri-weather-wallpaper]'
HOTEL_PRELOAD = 'link[rel="preload"][as="image"][href$="/hotel.png"]'
ADVISORY = 'Fixture advisory requesting radar wallpaper'


async def no_mobile_scene(page, weather_requests):
    await expect(page.locator(MOBILE_SCENE)).to_have_count(0)
    active_preload = await page.locator(HOTEL_PRELOAD).evaluate_all(
        'links => links.some(link => !link.media || window.matchMedia(link.media).matches)')
    assert not active_preload, 'A desktop hotel preload is active on mobile'
    assert not weather_requests, weather_requests


async def verify_first_paint():
    """The approved sign-in colors appear before app JavaScript runs."""
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
        context = await browser.new_context(viewport={'width': 390, 'height': 844}, java_script_enabled=False, service_workers='block')
        page = await context.new_page()
        api_requests = []
        scene_requests = []
        page.on('request', lambda request: api_requests.append(request.url) if '/api/' in request.url else None)
        page.on('request', lambda request: scene_requests.append(request.url)
                if urlparse(request.url).path.startswith(SCENE_ASSETS) else None)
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
                'body': MOBILE_BLUE,
            }, result
            await no_mobile_scene(page, [])
            await expect(page.locator('[data-cmpri-mobile-portrait]')).to_have_count(0)
            assert not scene_requests, scene_requests
            assert not api_requests, api_requests
            output = OUT / 'signin-first-paint-no-js.png'
            await page.screenshot(path=str(output), full_page=True)
            print(json.dumps({'firstPaintWithoutJavaScript': True, 'paletteBeforeHydration': result,
                'apiRequests': api_requests, 'screenshot': str(output)}), flush=True)
        finally:
            await context.close()
            await browser.close()


async def verify(role, destination, width, height):
    mobile = width < 701
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
        context = await browser.new_context(viewport={'width': width, 'height': height},
                                            is_mobile=width < 640, has_touch=width < 640,
                                            service_workers='block')
        async def seed_auth_once(script):
            await context.add_init_script(f'''try {{
                if (!sessionStorage.getItem('cmpri-test-signin-fixture-seeded')) {{
                    {script}
                    sessionStorage.setItem('cmpri-test-signin-fixture-seeded', 'true');
                }}
            }} catch {{}}''')

        # Real sign-out reloads the page. The fixture session belongs only to the first document.
        fixture = SimpleNamespace(add_init_script=seed_auth_once, route=context.route)
        await install(fixture, role, layouts={role: {'groups': ['Account'], 'positions': {'Account': 0}}})
        signin_released, dashboard_released = asyncio.Event(), asyncio.Event()
        signin_requested, dashboard_requested = asyncio.Event(), asyncio.Event()
        calls, errors, artwork_requests, scene_requests, weather_requests = 0, [], [], [], []
        radar_requested = False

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

        async def manual_alert(route):
            assert route.request.method == 'GET'
            alert = {'severity': 'advisory', 'custom': True, 'text': ADVISORY, 'override': True,
                     'attention': False, 'color': '#ac6800', 'textColor': '#ffffff',
                     'expires': int((time.time() + 3600) * 1000)} if radar_requested else None
            await route.fulfill(json={'revision': 'fixture-radar' if alert else 'fixture-clear',
                                      'alert': alert, 'official': None, 'nwsActive': False})

        await context.route('**/api/weather-preview/manual-alert*', manual_alert)
        page = await context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        def track_request(request):
            parsed = urlparse(request.url)
            if parsed.path.startswith(ARCHIVED_ROUTES):
                artwork_requests.append(parsed.path)
            if parsed.path.startswith(SCENE_ASSETS):
                scene_requests.append(parsed.path)
            if parsed.path in ('/api/weather-preview', '/previews/cmpri-weather-preview.html'):
                weather_requests.append(request.url)

        page.on('request', track_request)
        try:
            await page.goto(BASE + '/', wait_until='domcontentloaded')
            await asyncio.wait_for(signin_requested.wait(), 60)
            await expect(page.locator(ARCHIVED_FRAME)).to_have_count(0)
            portrait = page.locator('[data-cmpri-mobile-portrait]')
            await expect(page.locator('#seasonal-stage')).to_have_count(0 if mobile else 1)
            await expect(page.locator('#seasonal-weather-playback')).to_have_count(0)
            await expect(portrait).to_have_count(0)
            if mobile:
                await no_mobile_scene(page, weather_requests)
                assert not scene_requests, scene_requests
                assert await page.locator('body').evaluate('node => getComputedStyle(node).backgroundColor') == MOBILE_BLUE
            await page.evaluate('''() => {
              window.signInStage = document.querySelector('#seasonal-stage');
              window.signInChrome = getComputedStyle(document.querySelector('.cmpri-sign-in-card')).backgroundImage;
            }''')
            signin_released.set()
            await asyncio.wait_for(dashboard_requested.wait(), 60)
            await page.wait_for_url('**' + destination, timeout=60000)
            loading = page.locator('main[data-cmpri-technician-desktop]' if role == 'technician' else 'main[aria-busy="true"]')
            await loading.wait_for(state='visible')
            await expect(page.locator(ARCHIVED_FRAME)).to_have_count(0)
            assert await page.locator('.cmpri-desktop-topbar:visible').count() == 0, 'Desktop controls appeared before authorization'
            await expect(page.locator('header.cmpri-dashboard-titlebar')).to_have_count(0)
            assert await page.locator('[data-dashboard-account]').count() == 0, 'Account details appeared before authorization'
            await expect(portrait).to_have_count(0)
            if mobile:
                await no_mobile_scene(page, weather_requests)
                assert not scene_requests, scene_requests
            dashboard_released.set()
            await page.locator('header.cmpri-dashboard-titlebar').wait_for(state='visible', timeout=60000)
            if mobile:
                await expect(portrait).to_be_visible()
                paint = await portrait.evaluate('''node => {
                  const style = getComputedStyle(node);
                  return { image:style.backgroundImage, motion:node.getAnimations({ subtree:true }).length,
                    desktop:getComputedStyle(node.closest('main')).backgroundColor };
                }''')
                assert PORTRAIT in paint['image'] and paint['desktop'] == MOBILE_BLUE and paint['motion'] == 0, paint
                await page.wait_for_function('asset => performance.getEntriesByType("resource").some(entry => new URL(entry.name).pathname === asset)', arg=PORTRAIT)
                assert set(scene_requests) == {PORTRAIT}, scene_requests
                radar_requested = True
                await expect(page.locator('[data-weather-manual-alert-ticker]').get_by_text(ADVISORY)).to_be_visible(timeout=15000)
                await no_mobile_scene(page, weather_requests)
            else:
                assert await page.evaluate("window.signInStage === document.querySelector('#seasonal-stage')"), 'The weather scene was remounted on sign-in'
                assert await page.evaluate("window.signInChrome === getComputedStyle(document.querySelector('header.cmpri-dashboard-titlebar')).backgroundImage"), 'Sign-in and desktop chrome differ'
                await expect(portrait).to_have_count(0)
            await page.wait_for_timeout(100)
            await expect(page.locator(ARCHIVED_FRAME)).to_have_count(0)
            assert not artwork_requests, artwork_requests
            assert not errors, errors
            output = OUT / f'signin-transition-{role}-{width}.png'
            await page.screenshot(path=str(output), full_page=True)
            if mobile:
                portrait_requests_at_signout = len(scene_requests)
                sign_out = await reveal_dashboard_launcher(page.locator('.anchored-menu [data-key="sign-out"]'))
                await sign_out.click()
                await page.wait_for_url(BASE + '/', timeout=60000)
                await expect(page.get_by_role('button', name='Continue with Google')).to_be_enabled()
                await expect(portrait).to_have_count(0)
                await no_mobile_scene(page, weather_requests)
                assert await page.locator('body').evaluate('node => getComputedStyle(node).backgroundColor') == MOBILE_BLUE
                assert len(scene_requests) == portrait_requests_at_signout, scene_requests
                assert not errors, errors
            print(json.dumps({'role': role, 'destination': destination, 'width': width,
                'authorizedControlsHiddenUntilVerified': True, 'archivedArtworkInactive': True,
                'mobilePortraitAndSignOut': mobile, 'mobileRadarWallpaperSuppressed': mobile,
                'artworkRequests': scene_requests, 'errors': errors, 'screenshot': str(output)}), flush=True)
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
    await verify('technician', '/technician', 390, 844)


asyncio.run(main())
