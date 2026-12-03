import { roleKey } from "../server/roles";

export const FRONT_DESK_GUIDES_TAB = "Front Desk Troubleshooting Guides";

export const FRONT_DESK_GUIDES = [
  { id: "enseo", label: "Enseo TV Troubleshooting Guide", key: "/guides/enseo.pdf" },
  { id: "dormakaba", label: "Dormakaba LED Visual Guide", key: "/guides/dormakaba.pdf" },
  { id: "guest-room", label: "Guest Room Troubleshooting Guide", key: "/guides/guest-room.pdf" },
] as const;

export type FrontDeskGuide = (typeof FRONT_DESK_GUIDES)[number];

export function frontDeskGuideForPath(path: string): FrontDeskGuide | undefined {
  return FRONT_DESK_GUIDES.find(guide => guide.key === path);
}

export function showsFrontDeskGuidesTab(role: unknown) {
  return ["front_desk", "front_desk_manager", "assistant_manager", "technician"].includes(roleKey(role));
}
