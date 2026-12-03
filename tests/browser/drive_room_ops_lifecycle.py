"""Verify Room Ops reuses the accepted snapshot when its same-origin iframe reopens."""
import asyncio
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from playwright.async_api import async_playwright, expect
from cmpri_fixture import BASE, install

async def main():
    today=datetime.now(ZoneInfo('America/Chicago')).date()
    tomorrow=today+timedelta(days=1)
    def row(name):
        return {'room':'204','room_status':'Occupied','guest_name':name,'guest_arrival_date':str(today),'checkout_date':str(tomorrow),'checkout_time':'11:00:00'}
    async with async_playwright() as play:
        browser=await play.chromium.launch(executable_path='/usr/bin/chromium',args=['--no-sandbox'])
        context=await browser.new_context(service_workers='block')
        await install(context,'chief_engineer')
        await context.route_web_socket('**/_next/webpack-hmr*',lambda s:None)
        await context.route_web_socket('**/realtime/v1/websocket*',lambda s:s.close())
        await context.route('**/__room_test_host',lambda route: route.fulfill(content_type='text/html',body='<!doctype html><html><body></body></html>'))
        calls={'saved_reads':0,'drive':0}
        async def saved(route):
            assert route.request.method=='GET'
            calls['saved_reads']+=1
            await route.fulfill(json={'date':str(today),'source_date':str(today),'source_type':'file','guest_projection':True,'rows':[row('Original Guest')]})
        async def drive(route):
            assert route.request.method=='POST'
            calls['drive']+=1
            await route.fulfill(json={'date':str(today),'rows':[row('Refreshed Guest')],'import_id':'fixture-import'})
        await context.route('**/api/room-operations?*',saved)
        await context.route('**/api/room-operations/guest-reports/drive',drive)
        p=await context.new_page()
        p.on('pageerror',lambda e:print('pageerror', str(e),flush=True))
        await p.goto(BASE+'/__room_test_host')
        async def reopen():
            await p.evaluate('''()=>{document.querySelector('iframe')?.remove();const f=document.createElement('iframe');f.src='/engineering/room-operations';f.style='width:1000px;height:800px';document.body.append(f)}''')
            frame=p.frame_locator('iframe')
            await expect(frame.get_by_role('button',name='Drive',exact=True)).to_be_visible(timeout=90000)
            return frame
        frame=await reopen()
        await expect(frame.get_by_text('Original Guest',exact=True)).to_be_visible(timeout=30000)
        assert calls=={'saved_reads':1,'drive':0},calls
        print('PASS initial saved report with no Drive',flush=True)
        await frame.get_by_role('button',name='Drive',exact=True).click()
        await expect(frame.get_by_text('Refreshed Guest',exact=True)).to_be_visible(timeout=30000)
        frame=await reopen()
        await expect(frame.get_by_text('Refreshed Guest',exact=True)).to_be_visible(timeout=30000)
        assert calls=={'saved_reads':1,'drive':1},calls
        print('PASS reopen after explicit Drive keeps saved result with no extra read',flush=True)
        await browser.close()

asyncio.run(main())
