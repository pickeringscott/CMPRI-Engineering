"use client";

import { useTopLevelDesktop } from "@/lib/ui/use-top-level-desktop";
import { HOTEL_PHOTO } from "@/lib/weather-animation/scene-markup";
import "../../../public/backgrounds/desktop-weather/scene.css";

export default function HotelStill({ desktopOnly = false }: { desktopOnly?: boolean }) {
  const topLevel = useTopLevelDesktop();
  if (desktopOnly && !topLevel) return null;
  return <div className="cmpri-hotel-still" aria-hidden="true">
    {/* This is the exact raster reused by the animation after sign-in. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={HOTEL_PHOTO} width={1920} height={1080} fetchPriority="high" alt="" />
  </div>;
}
