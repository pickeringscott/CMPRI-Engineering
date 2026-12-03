export const HOTEL_PHOTO = '/backgrounds/desktop-weather/hotel.png';
export const WEATHER_SCENE_HTML = `
  <div id="seasonal-scene" class="all-on">
    <div id="seasonal-stage">
      <canvas id="seasonal-sky" width="1920" height="628" aria-hidden="true"></canvas>
      <canvas id="seasonal-rear" width="1920" height="628" aria-hidden="true"></canvas>
      <img id="seasonal-photo" src="${HOTEL_PHOTO}" width="1920" height="1080" fetchpriority="high" alt="">
      <canvas id="seasonal-surfaces" width="1920" height="1080" aria-hidden="true"></canvas>
      <canvas id="seasonal-front" width="1920" height="1080" aria-hidden="true"></canvas>
      <button id="seasonal-santa-window" type="button" aria-label="Santa and the Grinch" aria-controls="seasonal-santa-portrait" aria-expanded="false" hidden></button>
    </div>
  </div>
  <img id="seasonal-santa-portrait" src="/backgrounds/desktop-weather/santa-and-grinch.webp" width="794" height="794"
    alt="Santa raises his drink beside the unimpressed Grinch" draggable="false" decoding="async" fetchpriority="low" popover="manual" hidden>`;
