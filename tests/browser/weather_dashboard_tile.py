import asyncio
import os
from datetime import datetime, timezone
from cmpri_fixture import BASE, OUT, install, async_playwright, expect

async def run(browser, width, height, touch=False):
    context = await browser.new_context(viewport={'width':width,'height':height}, has_touch=touch, is_mobile=width<701, service_workers='block')
    await install(context,'chief_engineer')
    await context.route_web_socket('wss://**',lambda socket:socket.close())
    await context.add_init_script('localStorage.setItem("cmpri:ask-files-consent:v1","1");')
    reads=[]
    observation_read=asyncio.Event()
    async def mock(route):
        reads.append(route.request.url)
        observation_read.set()
        stamp=datetime.now(timezone.utc).isoformat()
        await route.fulfill(json={'checkedAt':stamp,'resources':{'observation':{'status':'live',
            'source':'https://api.weather.gov/stations/KCMI/observations/latest','sourceTimestamp':stamp,
            'data':{'properties':{'timestamp':stamp,'textDescription':'Cloudy'}}}},
            'dashboard':{'current':46,'high':59,'low':38,'precipitation':10,'wind':13,'bearing':300,'condition':'Cloudy',
                         'icon':None,'isDaytime':False,'observationTime':stamp,'forecastTime':stamp,'moonAngle':42}})
    async def alerts(route):
        stamp=datetime.now(timezone.utc).isoformat()
        await route.fulfill(json={'checkedAt':stamp,'resources':{'alerts':{'status':'live',
            'source':'https://api.weather.gov/alerts/active?point=40.138080,-88.251416','data':{'features':[]}}}})
    await context.route('**/api/weather-preview?part=dashboard',mock)
    await context.route('**/api/weather-preview?part=alerts',alerts)
    await context.route('**/api/weather-preview/manual-alert**',lambda route: route.fulfill(status=404))
    page=await context.new_page()
    response=await page.goto(BASE+'/engineering',wait_until='domcontentloaded')
    await page.get_by_role('button',name='Safety & Logs',exact=True).wait_for(timeout=14000)
    dial=page.locator('[data-cmpri-weather-dial]')
    guide=page.get_by_role('button',name='Beginner’s Guide',exact=True)
    dialog=page.locator('dialog[data-cmpri-guide-dialog]')
    await expect(page.locator('#seasonal-weather-playback')).to_have_count(0)
    pencil=page.locator('.cmpri-wx-pencil')
    await expect(pencil).to_be_visible()
    await expect(dialog).to_have_count(0)
    if width < 701:
        await expect(guide).to_be_hidden()
        await asyncio.wait_for(observation_read.wait(),timeout=10)
        assert await dial.count()==0 and len(reads)==1
        print('390px touch: Guide and dial hidden; desktop alone shares one weather read',flush=True)
    else:
        await expect(guide).to_be_visible()
        if width==1440:
            await guide.click()
            await expect(dialog).to_be_visible()
            await expect(dialog.get_by_role('button',name='Start Guide')).to_be_enabled()
            await page.reload(wait_until='domcontentloaded')
            await expect(guide).to_be_visible(timeout=14000)
            await expect(dialog).to_have_count(0)
        await expect(dial).to_have_attribute('aria-label','Open Weather. 46° · Cloudy. Forecast low 38° · Forecast high 59°. Precipitation chance 10% · Wind 13 mph')
        box=await dial.bounding_box()
        assert box=={'x':width-225,'y':height-225-60,'width':225,'height':225},box
        assert await pencil.evaluate('''button=>{
          const box=button.getBoundingClientRect();
          return document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)?.closest('button')===button;
        }'''),'The weather dial must leave the Chief Engineer pencil accessible'
        assert box['x']>=0 and box['y']>=0 and box['x']+box['width']<=width and box['y']+box['height']<=height
        if touch: assert not await page.evaluate("matchMedia('(hover: hover)').matches")
        assert await dial.evaluate('(e)=>getComputedStyle(e).backgroundColor')=='rgba(0, 0, 0, 0)'
        await expect(dial.locator('canvas[data-cmpri-weather-scene]')).to_be_visible()
        layout=await dial.evaluate('''e=>{
          const box=name=>e.querySelector(`[data-cmpri-${name}]`).getBoundingClientRect();
          const ink=name=>{
            const el=e.querySelector(`[data-cmpri-${name}]`),style=getComputedStyle(el);
            const ctx=document.createElement('canvas').getContext('2d');
            ctx.font=`${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
            const glyphs=ctx.measureText(el.textContent),matrix=el.getScreenCTM();
            const baseline=el.y.baseVal.getItem(0).value*matrix.d+matrix.f;
            return {top:baseline-glyphs.actualBoundingBoxAscent*matrix.d,bottom:baseline+glyphs.actualBoundingBoxDescent*matrix.d};
          };
          const icon=box('precipitation-icon'), precip=box('precipitation-value'), wind=box('wind-value');
          const low=box('low-temperature'), high=box('high-temperature'), current=box('current-temperature');
          const midX=rect=>(rect.left+rect.right)/2, midY=rect=>(rect.top+rect.bottom)/2;
          const edge=e.querySelector('feMorphology'), artboard=e.querySelector('svg');
          return {iconGap:precip.left-icon.right, rowSpread:Math.abs(midY(precip)-midY(wind)),
            iconAlignment:Math.abs(midY(icon)-midY(precip)), centerError:Math.abs(midX(current)-(midX(low)+midX(high))/2),
            precipAlignment:Math.abs(precip.right-high.right), windAlignment:Math.abs(wind.left-low.left),
            readingGap:Math.min(ink('precipitation-value').top,ink('wind-value').top)-ink('current-temperature').bottom,
            pillGap:Math.min(low.top,high.top)-Math.max(ink('precipitation-value').bottom,ink('wind-value').bottom),
            outlinePixels:Number(edge.getAttribute('radius'))*artboard.getBoundingClientRect().width/100};
        }''')
        assert 0 < layout['iconGap'] < 6,layout
        assert max(layout['rowSpread'],layout['iconAlignment'],layout['centerError'],layout['precipAlignment'],layout['windAlignment']) < 2,layout
        assert min(layout['readingGap'],layout['pillGap']) > 0,layout
        assert abs(layout['outlinePixels']-96/72)<0.01,layout
        points=[(116,110),(116,30),(75,150),(157,174),(116,9),(213,110),(194,160),(68,191)]
        for x,y in points:
            assert await dial.evaluate('(e,p)=>document.elementFromPoint(e.getBoundingClientRect().x+p[0],e.getBoundingClientRect().y+p[1])===e',[x,y]),(width,height,x,y)
        await dial.screenshot(path=str(OUT/f'weather-widget-{width}.png'))
        tab=page.get_by_role('button',name='Safety & Logs',exact=True)
        if await tab.get_attribute('aria-expanded')!='true': await tab.click()
        launcher=page.get_by_role('button',name='Weather',exact=True)
        await expect(launcher).to_have_css('background-color','rgb(0, 0, 0)')
        # This point is blank space inside the circle, rather than a painted glyph.
        await dial.click(position={'x':116,'y':30})
        await expect(page.locator('iframe[src*="/previews/cmpri-weather-preview.html"]')).to_be_visible(timeout=10000)
        assert await tab.get_attribute('aria-expanded')=='true'
        print(f'{width}x{height} {"touch" if touch else "mouse"} desktop: dial visible and inside viewport, sourced fields, Weather opens and same tab stays selected',flush=True)
    await context.close()

async def main():
    async with async_playwright() as p:
        browser=await p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),args=['--no-sandbox'])
        await run(browser,1440,900)
        await run(browser,1920,950,touch=True)
        await run(browser,1024,600,touch=True)
        await run(browser,701,500)
        await run(browser,390,844,touch=True)
        await browser.close()

asyncio.run(main())
