import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import WorkOrderMentionsInbox from "@/components/WorkOrderMentionsInbox";
import StaffNotesUnread from "@/components/StaffNotesUnread";
import ProfileNotificationInbox from "@/components/ProfileNotificationInbox";
import GlobalModalHost from "@/components/GlobalModalHost";
import AskCmpri from "@/components/ask-cmpri/AskCmpri";
import UserPresence from "@/components/UserPresence";
import ModalTheme from "@/components/ModalTheme";
import UiLanguageProvider from "@/components/UiLanguageProvider";
import WeatherManualAlertProvider from "@/components/WeatherManualAlertProvider";
import WeatherSceneHost from "@/components/desktop/WeatherSceneHost";
import { manualWeatherAlertScope } from "@/lib/weather/manual-alert-environment";
import { sitePalette } from "@/lib/ui/site-palette-defaults";
import "./globals.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "CMPRI Engineering",
  applicationName: "CMPRI Engineering",
  description: "Hotel Engineering & Maintenance",
  openGraph: {
    title: "CMPRI Engineering",
    description: "Hotel Engineering & Maintenance",
  },
  twitter: {
    title: "CMPRI Engineering",
    description: "Hotel Engineering & Maintenance",
  },
};

export const viewport: Viewport = {
  themeColor: sitePalette.desktop["tone-1"],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">
        <UiLanguageProvider>
        <WeatherManualAlertProvider enabled={manualWeatherAlertScope() !== null}>
          <ModalTheme />
          <UserPresence />
          <WeatherSceneHost>{children}</WeatherSceneHost>
        <GlobalModalHost />
        <AskCmpri />
        <StaffNotesUnread />
        <WorkOrderMentionsInbox />
        <ProfileNotificationInbox />
        </WeatherManualAlertProvider>
        </UiLanguageProvider>
      </body>
    </html>
  );
}
