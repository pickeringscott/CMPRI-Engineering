import { HOTEL_PHOTO, WEATHER_SCENE_HTML } from "../../lib/weather-animation/scene-markup.js";
import { employmentHtml } from "./document";

const assets = "/backgrounds/desktop-weather";
const document = employmentHtml
  .replace("</head>", `
    <link rel="preload" href="${HOTEL_PHOTO}" as="image" fetchpriority="high">
    <link rel="stylesheet" href="${assets}/scene.css">
    <style>
      html { background: #080f20; }
      body { position: relative; isolation: isolate; }
      body > header, body > main { position: relative; z-index: 1; }
    </style>
    <script defer src="${assets}/employment-weather.js"></script>
  </head>`)
  .replace("<body>", `<body><div id="employment-weather" data-cmpri-desktop-weather>${WEATHER_SCENE_HTML}</div>`)
  .replace("<main>", '<main><aside id="employment-weather-alert" class="note" role="status" hidden></aside>');

export async function GET() {
  return new Response(document, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'self'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
    },
  });
}
