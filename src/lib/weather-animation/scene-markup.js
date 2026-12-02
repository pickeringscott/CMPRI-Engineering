export const HOTEL_PHOTO = '/backgrounds/desktop-weather/hotel.png';
export const WEATHER_SCENE_HTML = `
  <div id="seasonal-scene" class="all-on" aria-hidden="true">
    <div id="seasonal-stage">
      <canvas id="seasonal-sky" width="1920" height="628"></canvas>
      <canvas id="seasonal-rear" width="1920" height="628"></canvas>
      <img id="seasonal-photo" src="${HOTEL_PHOTO}" width="1920" height="1080" fetchpriority="high" alt="">
      <canvas id="seasonal-surfaces" width="1920" height="1080"></canvas>
      <canvas id="seasonal-front" width="1920" height="1080"></canvas>
    </div>
  </div>`;
