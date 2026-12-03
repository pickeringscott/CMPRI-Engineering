"""Synthetic Daily Room Ops desktop lifecycle. All API writes are fixture-only."""
import asyncio
from datetime import datetime, timezone
from urllib.parse import urlparse

from playwright.async_api import async_playwright, expect

from cmpri_fixture import BASE, WID, install


DAY = '2026-12-02'
ROOM_OPS = '/engineering/room-operations'


def room(guest, checkout='11:00:00', checkout_date='2026-12-03'):
    return {'room': '204', 'room_status': 'Occupied', 'guest_name': guest,
            'guest_arrival_date': DAY, 'checkout_date': checkout_date, 'checkout_time': checkout}


async def main():
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path='/usr/bin/chromium', args=['--no-sandbox'])
        context = await browser.new_context(viewport={'width': 1440, 'height': 960}, service_workers='block')
        await install(context, 'chief_engineer')
        await context.route_web_socket('**/_next/webpack-hmr*', lambda socket: None)
        await context.route_web_socket('**/realtime/v1/websocket*', lambda socket: socket.close())
        calls = {'reads': 0, 'drive': 0, 'saved': 0, 'other_save': 0}
        mode = 'first'
        started, release = asyncio.Event(), asyncio.Event()

        async def route(request):
            path = urlparse(request.request.url).path
            if path == '/api/room-operations':
                assert request.request.method == 'GET'
                assert 'projection=client' in request.request.url
                calls['reads'] += 1
                return await request.fulfill(json={'date': DAY, 'source_date': DAY, 'source_type': 'file',
                    'guest_projection': True, 'rows': [room('Cached Guest', '10:05:00', DAY)]})
            if path == '/api/room-operations/guest-reports/drive':
                assert request.request.method == 'POST'
                calls['drive'] += 1
                if mode == 'empty':
                    return await request.fulfill(json={'imported': False, 'message': 'No newer reports for today were found in the attachment folder.'})
                if mode == 'error':
                    return await request.fulfill(status=422, json={'error': 'Fixture validation failed.'})
                if mode == 'held':
                    started.set()
                    await release.wait()
                calls['saved'] += 1
                guest = 'Held Refresh Guest' if mode == 'held' else 'New Refresh Guest'
                return await request.fulfill(json={'ok': True, 'date': DAY, 'rows': [room(guest)], 'import_id': str(calls['saved'])})
            if path == '/api/work-orders/' + WID and request.request.method == 'PATCH':
                calls['other_save'] += 1
                return await request.fulfill(json={'ok': True})
            return await request.fallback()

        await context.route('**/api/**', route)
        page = await context.new_page()
        await page.clock.install(time=datetime(2026, 12, 2, 16, tzinfo=timezone.utc))
        await page.goto(BASE + '/engineering', wait_until='domcontentloaded')
        await page.locator('[data-cmpri-menu-title]').wait_for(state='attached', timeout=90000)

        async def open_ops():
            await page.evaluate('''href => window.dispatchEvent(new CustomEvent('cmpri-open-modal', {
                detail: {href, title:'Daily Room Ops'}}))''', ROOM_OPS)
            panel = page.locator(f'[data-cmpri-desktop-window="{ROOM_OPS}"]')
            frame = panel.frame_locator('iframe')
            await expect(frame.get_by_role('button', name='Drive', exact=True)).to_be_visible(timeout=90000)
            return panel, frame

        async def close(panel):
            await panel.locator('[data-cmpri-window-close]').click()
            await expect(panel).to_have_count(0)

        panel, view = await open_ops()
        await expect(view.get_by_text('Cached Guest', exact=True)).to_be_visible()
        assert calls == {'reads': 1, 'drive': 0, 'saved': 0, 'other_save': 0}

        # Open another real desktop modal, send a synthetic work-order save through
        # its own fetch wrapper, then close it to exercise the shared cache events.
        await page.locator('.cmpri-header-create').click()
        other = page.locator('[data-cmpri-desktop-window="/work-orders"]')
        other_frame = await (await other.locator('iframe').element_handle(timeout=90000)).content_frame()
        await other_frame.wait_for_function('Boolean(window.fetch.cmpriCached)', timeout=90000)
        await page.evaluate('''() => {
            window.fixtureRoomOpsOrderInvalidations = 0;
            window.addEventListener('cmpri-data-cache-invalidated', event => {
                if (event.detail?.topics?.includes('orders') && event.detail.topics.includes('rooms')) window.fixtureRoomOpsOrderInvalidations++;
            });
        }''')
        assert await other_frame.evaluate('''url => window.fetch(url, {
            method:'PATCH', headers:{Authorization:'Bearer fixture-token','Content-Type':'application/json'},
            body: JSON.stringify({notes:'Fixture save'})}).then(response => response.ok)''', '/api/work-orders/' + WID)
        await page.wait_for_function('window.fixtureRoomOpsOrderInvalidations > 0')
        await close(other)
        await expect(view.get_by_text('Cached Guest', exact=True)).to_be_visible()
        assert calls == {'reads': 1, 'drive': 0, 'saved': 0, 'other_save': 1}

        await page.clock.fast_forward(6 * 60 * 1000)
        await expect(view.get_by_text('Cached Guest', exact=True)).to_have_count(0)
        await expect(view.get_by_text('Vacant Dirty', exact=True).last).to_be_visible()
        assert calls['reads'] == 1 and calls['drive'] == 0

        await view.get_by_role('button', name='Drive', exact=True).click()
        await expect(view.get_by_text('New Refresh Guest', exact=True)).to_be_visible(timeout=30000)
        await close(panel)
        panel, view = await open_ops()
        await expect(view.get_by_text('New Refresh Guest', exact=True)).to_be_visible(timeout=30000)
        assert calls == {'reads': 1, 'drive': 1, 'saved': 1, 'other_save': 1}

        for mode, message in [('empty', 'No newer reports for today were found in the attachment folder.'),
                              ('error', 'Fixture validation failed.')]:
            await view.get_by_role('button', name='Drive', exact=True).click()
            await expect(view.get_by_text(message, exact=True)).to_be_visible()
            await expect(view.get_by_text('New Refresh Guest', exact=True)).to_be_visible()
        assert calls['drive'] == 3 and calls['saved'] == 1

        mode = 'held'
        await view.get_by_role('button', name='Drive', exact=True).click()
        await asyncio.wait_for(started.wait(), timeout=15)
        await close(panel)
        panel, view = await open_ops()
        await expect(view.get_by_text('New Refresh Guest', exact=True)).to_be_visible()
        assert calls['drive'] == 4 and calls['reads'] == 1
        release.set()
        await expect(view.get_by_text('Held Refresh Guest', exact=True)).to_be_visible()
        assert calls == {'reads': 1, 'drive': 4, 'saved': 2, 'other_save': 1}
        await browser.close()
    print('PASS cached desktop reopen, separate modal open/save/close, local checkout clock, and explicit Drive success/no-op/error/in-flight reopen')


asyncio.run(main())
