"""Verify that either launcher toggles one cached Weather window at its own anchor."""

import asyncio
import os
import re
from contextlib import suppress
from time import perf_counter

from cmpri_fixture import BASE, UID, async_playwright, expect, install
from playwright.async_api import Error
from weather_dashboard_preview import dashboard_weather_launcher

WEATHER_PATH = "/previews/cmpri-weather-preview.html"


async def expect_weather_open(page, opened):
    await page.wait_for_function(
        "opened => document.querySelector('[data-weather-cached-window] iframe')?.contentWindow"
        ".weatherPreview?.getState().opened === opened",
        arg=opened,
    )


async def verify(browser, path, role):
    context = await browser.new_context(
        viewport={"width": 1440, "height": 920}, service_workers="block", reduced_motion="no-preference",
    )
    await install(context, role)
    await context.route_web_socket("wss://**", lambda socket: socket.close())
    await context.add_init_script(f"""
        localStorage.setItem('cmpri:beginners-guide:opened:{UID}', '1');
        sessionStorage.setItem('cmpri:beginners-guide:session:{UID}', '1');
    """)
    await context.add_init_script("""{
        window.weatherEndpoints = [];
        const animate = Element.prototype.animate;
        Element.prototype.animate = function(frames, options) {
            if (this.matches('[data-cmpri-desktop-window$="/cmpri-weather-preview.html"]')
                && options?.id?.startsWith('cmpri-window-telescope-')) {
                const box = this.getBoundingClientRect();
                const opening = options.id.endsWith('-open');
                const endpoint = new DOMMatrix(frames[opening ? 0 : frames.length - 1].transform);
                window.weatherEndpoints.push({
                    direction: opening ? 'open' : 'close',
                    x: box.left + box.width / 2 + endpoint.e,
                    y: box.top + box.height / 2 + endpoint.f,
                    width: box.width * endpoint.a,
                    height: box.height * endpoint.d,
                });
            }
            return animate.call(this, frames, options);
        };
    }""")
    page = await context.new_page()
    await page.goto(BASE + path, wait_until="domcontentloaded")
    tab = page.get_by_role("button", name="Safety & Logs", exact=True)
    await expect(tab).to_be_visible(timeout=25000)
    group = tab.locator("xpath=ancestor::fieldset[1]")
    if await tab.get_attribute("aria-expanded") != "true" or await group.get_attribute("data-active") != "true":
        await tab.click()
    button = group.get_by_role("button", name="Weather", exact=True)
    dial = page.locator("[data-cmpri-weather-dial]")
    modal = page.locator("[data-weather-cached-window]")
    frame = modal.locator("iframe")
    panel = modal.locator(f'[data-cmpri-desktop-window="{WEATHER_PATH}"]')

    async def endpoint(index, direction, target):
        value = await page.wait_for_function("index => window.weatherEndpoints[index]", arg=index)
        observed = await value.json_value()
        assert observed["direction"] == direction, observed
        for axis, dimension in (("x", "width"), ("y", "height")):
            assert abs(observed[axis] - target[axis] - target[dimension] / 2) < 1, (observed, target)
            assert abs(observed[dimension] - target[dimension]) < 1, (observed, target)

    async def cached_view(visible):
        await expect(modal).to_have_attribute("data-weather-visible", str(visible).lower(), timeout=5000)
        await expect_weather_open(page, visible)
        await expect(modal).to_have_count(1)
        assert await frame.evaluate("node => node === window.originalWeatherFrame")

    async def visible_bounds(launcher):
        return await launcher.evaluate("""element => new Promise(resolve => {
            const observer = new IntersectionObserver(([entry]) => {
                observer.disconnect();
                const { x, y, width, height } = entry.intersectionRect;
                resolve({ x, y, width, height });
            });
            observer.observe(element);
        })""")

    dial_bounds = await visible_bounds(dial)
    button_bounds = await visible_bounds(button)
    await dial.click(position={"x": 116, "y": 30})
    await expect(modal).to_have_attribute("data-weather-visible", "true", timeout=10000)
    await expect(frame).to_be_visible()
    await expect_weather_open(page, True)
    await frame.evaluate("node => { window.originalWeatherFrame = node; }")
    await endpoint(0, "open", dial_bounds)

    # The other launcher closes to its own location even outside the ordinary quick-close interval.
    await page.evaluate("() => { const now = Date.now.bind(Date); Date.now = () => now() + 6000; }")
    await button.click()
    await endpoint(1, "close", button_bounds)
    await cached_view(False)

    await button.click()
    await endpoint(2, "open", button_bounds)
    await cached_view(True)

    # While the dial's close is running, a top-button click queues a reopen from the top button.
    buttons = [await dial.element_handle(), await button.element_handle()]
    await page.evaluate("elements => elements.forEach(element => element.click())", buttons)
    await endpoint(3, "close", dial_bounds)
    await endpoint(4, "open", button_bounds)
    await cached_view(True)

    # The third click cancels the queued reopen, leaving the closing telescope intact.
    await page.evaluate("elements => elements.forEach(element => element.click())", [*buttons, buttons[0]])
    await endpoint(5, "close", dial_bounds)
    await cached_view(False)
    assert await page.evaluate("window.weatherEndpoints.length") == 6

    await dial.click(position={"x": 116, "y": 30})
    await endpoint(6, "open", dial_bounds)
    await cached_view(True)
    await panel.get_by_role("button", name="Close Weather", exact=True).click()
    await endpoint(7, "close", dial_bounds)
    await cached_view(False)
    await expect(tab).to_have_attribute("aria-expanded", "true")
    await context.close()
    print(f"{path}: both launchers toggle the cached Weather window from their own anchors, including rapid clicks", flush=True)


async def verify_close_with_pending_loads(browser, path, role):
    context = await browser.new_context(viewport={"width": 1440, "height": 920}, service_workers="block")
    await install(context, role)
    await context.route_web_socket("wss://**", lambda socket: socket.close())
    await context.add_init_script(f"""
        localStorage.setItem('cmpri:beginners-guide:opened:{UID}', '1');
        sessionStorage.setItem('cmpri:beginners-guide:session:{UID}', '1');
    """)
    script_pending, release_script, release_feeds = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def hold_bootstrap(route):
        script_pending.set()
        await release_script.wait()
        await route.continue_()

    async def hold_feed(route):
        with suppress(TimeoutError):
            await asyncio.wait_for(release_feeds.wait(), timeout=10)
        with suppress(Error):
            await route.abort()

    await context.route("**/previews/weather/weather-preview.js", hold_bootstrap)
    await context.route(re.compile(r"/api/weather-preview(?:\?part=(?!dashboard)|/(?:map|basemap|wms|astronomy)\b)"), hold_feed)

    try:
        page = await context.new_page()
        await page.goto(BASE + path, wait_until="domcontentloaded")
        button = await dashboard_weather_launcher(page)
        await button.click()
        await asyncio.wait_for(script_pending.wait(), timeout=10)
        modal = page.locator("[data-weather-cached-window]")
        close = modal.get_by_role("button", name="Close Weather", exact=True)
        iframe = modal.locator("iframe")
        frame = await (await iframe.element_handle()).content_frame()
        # The standalone promo never appears in an embedded Weather window,
        # even when the application script is still downloading.
        await expect(frame.locator("#dashboard")).to_have_css("display", "none")
        await expect(frame.locator("body")).to_have_css("background-color", "rgb(0, 0, 0)")
        start = perf_counter()
        await close.click()
        await expect(modal).to_be_hidden(timeout=2500)
        cold_close = perf_counter() - start
        release_script.set()
        await expect_weather_open(page, False)
        await iframe.evaluate("node => { window.pendingCloseWeatherFrame = node; }")
        hidden_reads = await frame.evaluate("""nwsLiveView.getState().requests + cmpriWeatherMap.getState().networkRequests
            + (weatherPreview.getState().astronomy?.requests || 0)""")

        dial = page.locator("[data-cmpri-weather-dial]")
        start = perf_counter()
        await dial.click(position={"x": 116, "y": 30})
        await expect_weather_open(page, True)
        first_reopen = perf_counter() - start
        await frame.wait_for_function("cmpriWeatherMap.getState().pendingRequests > 0 && nwsLiveView.getState().pendingRequests > 0")

        start = perf_counter()
        await close.click()
        await expect(modal).to_be_hidden(timeout=2500)
        await frame.wait_for_function("""!weatherPreview.getState().opened && !cmpriWeatherMap.getState().active
            && !cmpriWeatherMap.getState().refresh.scheduled && cmpriWeatherMap.getState().pendingRequests === 0
            && nwsLiveView.getState().pendingRequests === 0""", timeout=2000)
        slow_close = perf_counter() - start

        start = perf_counter()
        daily = page.get_by_role("button", name="Daily Work", exact=True)
        await daily.click()
        await daily.locator("xpath=ancestor::fieldset[1]").get_by_role("button", name="Work Order List", exact=True).click()
        await expect(page.locator('[data-cmpri-desktop-window="work-order-list"]')).to_be_visible(timeout=2000)
        next_window = perf_counter() - start

        start = perf_counter()
        await dial.click(position={"x": 116, "y": 30})
        await expect_weather_open(page, True)
        second_reopen = perf_counter() - start
        print(f"{path}: cold close {cold_close:.2f}s, {hidden_reads} reads started after closing, "
              f"reopen {first_reopen:.2f}s, close with slow reads {slow_close:.2f}s, "
              f"Work Order List {next_window:.2f}s, cached reopen {second_reopen:.2f}s", flush=True)
        assert await iframe.evaluate("node => node === window.pendingCloseWeatherFrame")
        assert max(cold_close, first_reopen, slow_close, next_window, second_reopen) < 3
        return hidden_reads
    finally:
        release_script.set()
        release_feeds.set()
        await context.close()


async def main():
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_PATH", "/usr/bin/chromium"), args=["--no-sandbox"],
        )
        await verify(browser, "/engineering", "chief_engineer")
        await verify(browser, "/technician", "technician")
        eager_reads = [await verify_close_with_pending_loads(browser, path, role) for path, role in (
            ("/engineering", "chief_engineer"), ("/technician", "technician"),
        )]
        await browser.close()
        assert eager_reads == [0, 0], f"Closed Weather started feed requests after the iframe loaded: {eager_reads}"


if __name__ == "__main__":
    asyncio.run(main())
