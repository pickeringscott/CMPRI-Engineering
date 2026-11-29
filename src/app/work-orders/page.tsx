"use client";

import { WorkOrderAiDictation, WorkOrderAiGuide, WorkOrderAiPriority } from "@/components/WorkOrderAi";
import { useUiLanguage } from "@/components/UiLanguageProvider";
import { useTimeFormat } from "@/components/TimeFormatProvider";
import { timeFormatOptions } from "@/lib/ui/time-format";
import WorkOrderMediaControl from "@/components/WorkOrderMediaControl";
import WorkOrderStepMedia from "@/components/WorkOrderStepMedia";
import { subscribeResources } from "@/lib/events/browser";
import PoolStatus from "@/components/desktop/PoolStatus";

import { formatWorkOrder } from "@/lib/work-order-reference.js";

import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { queuedAssetRefresh, isAssetListRefresh } from "@/lib/asset-list-refresh.js";
import { cmpriLocationSection } from "@/lib/cmpri-location-groups";
import { creationAssetsForLocation } from "@/lib/work-orders/assignable-assets";
import ModalNavigationButton from "@/components/ModalNavigationButton";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { getValidSession } from "@/lib/supabase/client";
import { loadCmpriSession, type CmpriClientSession } from "@/lib/auth/client-session";

import AccountSummary from "@/components/AccountSummary";

import SearchableSelect from "@/components/SearchableSelect";
import { classifyAsset } from "@/lib/asset-category";
import { priorityForCategory, inferWorkOrder, separateIssueFromReporterNotes } from "@/lib/work-order-suggestions";
import { equipmentOptionLabel } from "@/lib/equipment-selection";
import { troubleshootingStepAlreadyDone } from "@/lib/troubleshooting-completed-steps";
import { categoryOptions } from "@/lib/work-order-categories";
import { validFirstName } from "@/lib/work-order-attribution";
import { uploadWorkOrderAttachment } from "@/lib/work-order-attachment-upload";
import { likelyDuplicate } from "@/lib/work-order-duplicates";
import {
  cleanIssueLocationPrefix,
  createSuggestionFromIssueClause,
  detectMultipleCreateIssues,
  findLocationFromText,
  type RelatedIssueSuggestion,
  type WorkOrderLocation as Location,
} from "@/lib/work-order-creation";
import { normalizeManualKnowledge, type ManualKnowledge } from "@/lib/manual-knowledge";
import { roomStatusBadge } from "@/lib/room-availability";
import { keepCreateFormOpen } from "@/lib/work-order-create-presentation";
import { isFrontDesk, isSubmitOnlyRole, profileHasRole } from "@/lib/server/roles";
import { draftFieldsKey, guardedDraftRequest, mergeConfirmedOwnDraft, saveDraftWithRecovery, type DraftFields, type PendingDraftSave, type SavedDraft } from "@/lib/work-orders/draft-save";
import { clearAttachmentDraft, readAttachmentDraft, saveAttachmentDraft, type AttachmentDraft } from "@/lib/work-orders/attachment-draft";
import { canRestoreCreationRecovery, clearCreationRecovery, hasCreationRecoveryWork, readCreationRecovery, saveCreationRecovery, type CreationRecovery } from "@/lib/work-orders/creation-recovery";
import { guideRulesForIssue } from "@/lib/work-orders/guide-selection";
import { sourceSemantics } from "@/lib/work-orders/source-semantics";

type WorkOrderDraft = {
  id: string;
  created_by: string;
  creator_name?: string | null;
  creator_role?: string | null;
  creator_display_role?: string | null;
  can_edit?: boolean;
  can_delete?: boolean;
  staff_first_name?: string | null;
  location_id: string;
  room?: string | null;
  issue: string;
  notes?: string | null;
  asset_id?: string | null;
  asset_name?: string | null;
  category?: string | null;
  priority?: string | null;
  revision: number;
  updated_at?: string | null;
};
type Asset = {
  id: string;
  location_id: string | null;
  asset_type: string;
  name: string;
  asset_tag: string | null;
  binder_tag?: string | null;
  quantity?: number | null;
  active: boolean;
  status: string;
  manufacturer: string | null;
  model_family?: string | null;
  model_number: string | null;
  serial_number: string | null;
  generation: string | null;
  install_year: number | null;
  documentation_key: string | null;
  documentation_revision_id?: string | null;
  documentation_verified_at?: string | null;
};

function createGuideAssetKey(asset?: Asset) {
  return asset ? JSON.stringify([asset.id, asset.active, asset.manufacturer || '', asset.model_family || '', asset.model_number || '', asset.serial_number || '', asset.documentation_key || '', asset.documentation_revision_id || '', asset.documentation_verified_at || '']) : '';
}

type WorkOrder = {
  id: string;
  display_id: string;
  room: string;
  location_id: string | null;
  asset_id: string | null;
  asset_name: string;
  category: string;
  issue: string;
  priority: string;
  technician_name: string;
  status: string;
  notes: string;
  logged_on: string;
  due_by: string | null;
  creator_name: string;
};
type CreatedWorkOrder = { id: string; display_id: string; status: string };
type SelectedWorkOrderPhoto = { file: File; previewUrl: string; uploadId: string };
type PendingPhotoUpload = Pick<CreatedWorkOrder, "id" | "display_id"> & { photo: SelectedWorkOrderPhoto };

function WorkOrderPhotoPreview({ photo, onRemove, removeLabel }: { photo: SelectedWorkOrderPhoto; onRemove?: () => void; removeLabel: string }) {
  const { tt } = useUiLanguage();
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md border border-slate-700 bg-slate-950/70 p-1.5">
      <div className="relative shrink-0">
        {photo.file.type.startsWith("video/")?<video src={photo.previewUrl} controls className="size-12 rounded object-cover"/>:<Image unoptimized src={photo.previewUrl} alt="" width={48} height={48} className="size-12 rounded object-cover"/>}
        {onRemove && <button type="button" onClick={onRemove} aria-label={`${removeLabel}: ${photo.file.name}`} title={tt(removeLabel)} className="absolute -left-1 -top-1 grid size-6 place-items-center rounded-full border border-red-500/70 bg-slate-950 text-base font-bold leading-none text-red-500 shadow hover:bg-slate-900 focus-visible:outline-2 focus-visible:outline-white">×</button>}
      </div>
      <span className="min-w-0 max-w-40 truncate text-xs text-slate-300" title={photo.file.name}>{photo.file.name}</span>
    </div>
  );
}

type NotesAnalysis = {
  detectedCode: string | null;
  troubleshootingDocumented: boolean;
  relatedIssues: RelatedIssueSuggestion[];
};

const CMPRI_LOCATION_SECTION_ORDER: Record<string, number> = {
  "Main Guest / Public Areas": 10,
  "Office / Administrative": 20,
  "Food / Service": 30,
  "Recreation / Amenities": 40,
  "Housekeeping / Laundry / BOH": 50,
  "Maintenance / Mechanical": 60,
  "Building Entrances / Exterior": 70,
  "Elevators / Vertical Transport": 80,
  "Other Building Areas": 90,
  "Guest Rooms": 100,
  "Electrical Closets": 110,
};


function cmpriNaturalNumber(value: string | null | undefined) {
  const match = String(value || "").match(/\d+/);
  return match ? Number(match[0]) : Number.MAX_SAFE_INTEGER;
}

function cmpriLocationWithinSectionRank(location: Location) {
  const name = (location.name || "").toLowerCase();
  const area = (location.area || "").toLowerCase();

  // Public/guest-facing areas.
  const preferred = [
    "lobby / general",
    "front desk",
    "main lobby vestibule",
    "breakfast area",
    "study area 1",
    "study area 2",
    "study area 3",
    "guest laundry",
    "conference room",
    "general manager office",
    "assistant manager office",
    "sales office",
    "back office / general",
    "kitchen",
    "pantry",
    "pool area",
    "fitness area",
    "boh laundry",
    "maintenance shop",
    "pool pump room",
    "pbx room",
    "fire pump room",
    "boiler room",
  ];

  const exact = preferred.indexOf(name);
  if (exact >= 0) return exact;

  // Other Building Areas: put floor hallways in floor order near the top.
  if (name.includes("floor hall") || area.includes("floor hall")) {
    return 100 + cmpriNaturalNumber(name);
  }

  // Building Entrances / Exterior: entrances first, then grounds/parking,
  // then ground-floor-labeled items, with roof locations at the bottom.
  if (name.includes("main entry") || name.includes("main entrance")) return 200;
  if (name.includes("north entry") || name.includes("north entrance")) return 210;
  if (name.includes("south entry") || name.includes("south entrance")) return 220;
  if (name.includes("entry") || name.includes("entrance")) return 230;
  if (name.includes("exterior brand signage")) return 240;
  if (name.includes("exterior") || name.includes("property grounds")) return 250;
  if (name.includes("parking")) return 260;
  if (name.includes("ground floor")) return 880;
  if (name.includes("lower roof")) return 920;
  if (name.includes("roof")) return 950;

  return 500;
}
function assetsForLocation(
  location: Location | undefined,
  assets: Asset[]
) {
  if (!location) {
    return [];
  }

  return assets.filter((asset) => asset.location_id === location.id && asset.active !== false);
}

function analyzeTechnicianNotes(
  notes: string
): NotesAnalysis {
  const value = notes.toLowerCase();

  const code =
    extractReportedErrorCode(notes);

  const troubleshootingDocumented =
    /\b(checked|tested|verified|measured|replaced|reset|cleaned|tightened|repaired|adjusted|diagnosed|diagnosed|found|inspected|removed|installed|confirmed|voltage|vac|ohm|continuity|pressure|temperature)\b/i.test(
      notes
    );

  const relatedIssues: RelatedIssueSuggestion[] = [];

  const addSuggestion = (
    suggestion: RelatedIssueSuggestion
  ) => {
    if (
      !relatedIssues.some(
        (item) => item.key === suggestion.key
      )
    ) {
      relatedIssues.push(suggestion);
    }
  };

  /*
   * These rules intentionally look for "extra issue" language
   * before suggesting another ticket. We do not silently create
   * tickets from every noun that appears in a technician note.
   */
  const looksLikeAdditionalObservation =
    /\b(also|additionally|another|noticed|while there|while in room|separately|as well)\b/i.test(
      notes
    );

  if (looksLikeAdditionalObservation) {
    if (
      /\b(refrigerator|fridge)\b/.test(value) &&
      /\b(noise|noisy|grind|grinding|rattle|rattling|buzz|buzzing|hum|humming|knock|knocking|loud)\b/.test(
        value
      )
    ) {
      addSuggestion({
        key: "refrigerator-noise",
        title: "Refrigerator making unusual noise",
        issue: "Refrigerator making unusual noise",
        assetName: "Refrigerator",
        assetTerms: ["refrigerator", "fridge"],
        category: "Appliances",
        priority: "Medium",
      });
    }

    if (
      /\b(light|light bulb|bulb|lamp|vanity light)\b/.test(
        value
      ) &&
      /\b(out|burned out|burnt out|not working|dead|flicker|flickering)\b/.test(
        value
      )
    ) {
      addSuggestion({
        key: "light-out",
        title: "Light / bulb not working",
        issue: "Light / bulb not working",
        assetName: "Light Fixture",
        assetTerms: ["light", "lighting", "fixture"],
        category: "Electrical",
        priority: "Low",
      });
    }

    if (
      /\b(tv|television)\b/.test(value) &&
      /\b(no signal|not working|black screen|no picture|no power)\b/.test(
        value
      )
    ) {
      addSuggestion({
        key: "tv-problem",
        title: "TV problem",
        issue: "TV problem reported during maintenance visit",
        assetName: "TV",
        assetTerms: ["tv", "television", "enseo"],
        category: "TV / AV",
        priority: "Medium",
      });
    }

    if (
      /\b(toilet|sink|faucet|shower|pipe|drain)\b/.test(
        value
      ) &&
      /\b(leak|leaking|drip|dripping|clog|clogged|slow drain)\b/.test(
        value
      )
    ) {
      addSuggestion({
        key: "plumbing-extra",
        title: "Additional plumbing issue",
        issue: "Additional plumbing issue noticed during maintenance visit",
        assetName: "Plumbing Fixture",
        assetTerms: [
          "plumbing",
          "shower",
          "faucet",
          "sink",
          "toilet",
          "drain",
        ],
        category: "Plumbing",
        priority: "Medium",
      });
    }

    if (
      /\b(door lock|lock|keycard|key card|saflok)\b/.test(
        value
      ) &&
      /\b(not working|won't lock|will not lock|won't unlock|will not unlock|dead|failed)\b/.test(
        value
      )
    ) {
      addSuggestion({
        key: "door-lock",
        title: "Door lock / key-card issue",
        issue: "Door lock / key-card issue noticed during maintenance visit",
        assetName: "DormaKaba Saflok RFID Lock",
        assetTerms: ["saflok", "dormakaba", "lock"],
        category: "Doors/Locks",
        priority: "High",
      });
    }
  }

  return {
    detectedCode: code,
    troubleshootingDocumented,
    relatedIssues,
  };
}



function categoryForAsset(asset: Asset) { return classifyAsset(asset); }

function extractReportedErrorCode(
  issue: string
) {
  const text =
    issue.trim().toLowerCase();

  const matches = [
    text.match(
      /\bcode\s*[:#-]?\s*(\d{1,2})\b/i
    ),
    text.match(
      /\berror\s*[:#-]?\s*(\d{1,2})\b/i
    ),
    text.match(
      /\bfault\s*[:#-]?\s*(\d{1,2})\b/i
    ),
  ];

  for (const match of matches) {
    if (match?.[1]) {
      return match[1];
    }
  }

  return null;
}


export default function WorkOrdersPage() {
  const router = useRouter();
  const [
    locations,
    setLocations,
  ] = useState<Location[]>([]);

  const [
    assets,
    setAssets,
  ] = useState<Asset[]>([]);

  const [
    workOrders,
    setWorkOrders,
  ] = useState<WorkOrder[]>([]);

  const [
    locationId,
    setLocationId,
  ] = useState("");

  const [
    assetId,
    setAssetId,
  ] = useState("");

  const [
    category,
    setCategory,
  ] = useState("General");

  const [
    issue,
    setIssue,
  ] = useState("");

  const [
    priority,
    setPriority,
  ] = useState("Medium");

  const [
    notes,
    setNotes,
  ] = useState("");

  const [photos, setPhotos] = useState<SelectedWorkOrderPhoto[]>([]);
  const [photoUploadError, setPhotoUploadError] = useState("");
  const [canReplacePhoto, setCanReplacePhoto] = useState(false);
  const [photoToReplaceUploadId, setPhotoToReplaceUploadId] = useState("");
  const [pendingPhotoUploads, setPendingPhotoUploads] = useState<PendingPhotoUpload[]>([]);
  const [retryingPhotoUpload, setRetryingPhotoUpload] = useState(false);
  const photoFileInputRef = useRef<HTMLInputElement>(null);
  const photoCameraInputRef = useRef<HTMLInputElement>(null);
  const photoPreviewUrlsRef = useRef(new Set<string>());

  useEffect(() => () => {
    photoPreviewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    photoPreviewUrlsRef.current.clear();
  }, []);

  const [
    manualLocation,
    setManualLocation,
  ] = useState(false);

  const [
    manualAsset,
    setManualAsset,
  ] = useState(false);

  const [
    manualCategory,
    setManualCategory,
  ] = useState(false);

  const [
    manualPriority,
    setManualPriority,
  ] = useState(false);



  const [
    message,
    setMessage,
  ] = useState("");

  const [
    loading,
    setLoading,
  ] = useState(false);

  const [
    loadingLocations,
    setLoadingLocations,
  ] = useState(true);

  const [
    loadingAssets,
    setLoadingAssets,
  ] = useState(true);

  const [
    showRelatedWorkOrderDialog,
    setShowRelatedWorkOrderDialog,
  ] = useState(false);

  const [
    creatingRelatedWorkOrders,
    setCreatingRelatedWorkOrders,
  ] = useState(false);

  const [
    mainWorkOrderCreated,
    setMainWorkOrderCreated,
  ] = useState(false);

  const [batchCreateSuggestions, setBatchCreateSuggestions] = useState<RelatedIssueSuggestion[]>([]);
  const [showBatchCreateDialog, setShowBatchCreateDialog] = useState(false);
  const [creatingBatchWorkOrders, setCreatingBatchWorkOrders] = useState(false);

  const [embedded] = useState(() => typeof window !== "undefined"
    && new URLSearchParams(window.location.search).get("embedded") === "1"
    && window.parent !== window);
  const [modalToken] = useState(() => typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("modalToken") || ""
    : "");
  const [createState, setCreateState] = useState<"idle" | "creating" | "created">("idle");
  const [currentRole, setCurrentRole] = useState("");
  const [troubleshootingResult, setTroubleshootingResult] = useState<{
    assetKey: string;
    userId?: string;
    knowledge: ManualKnowledge | null;
    error: string;
    reason?: string;
  } | null>(null);
  const { language: formLanguage, locale, t: tx } = useUiLanguage();
  const timeFormat = useTimeFormat();
  const [staffFirstName, setStaffFirstName] = useState("");
  const [cmpriSession, setCmpriSession] = useState<CmpriClientSession | null>(null);
  const [drafts, setDrafts] = useState<WorkOrderDraft[]>([]);
  const [reviewDraft, setReviewDraft] = useState<WorkOrderDraft | null>(null);
  const [draftsLoaded, setDraftsLoaded] = useState(false);
  const draftRequestRef = useRef(0);
  const [activeDraftId, setActiveDraftId] = useState("");
  const [aiFormVersion, setAiFormVersion] = useState(0);
  const [activeDraftRevision, setActiveDraftRevision] = useState<number | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const draftSaveInFlight = useRef<symbol | null>(null);
  const pendingDraftSave = useRef<PendingDraftSave | null>(null);
  const [lastSavedDraftKey, setLastSavedDraftKey] = useState("");
  const [unconfirmedCreationId, setUnconfirmedCreationId] = useState("");
  const draftIdentityScope = useRef("");
  const draftIdentityGeneration = useRef(0);
  const creationRecoveryScope = useRef("");
  const creationRecoveryStopped = useRef(false);
  const [creationRecoveryReady, setCreationRecoveryReady] = useState("");
  const [creationRecoveryConflict, setCreationRecoveryConflict] = useState<CreationRecovery | null>(null);
  const [creationSubmissionUncertain, setCreationSubmissionUncertain] = useState(false);
  const confirmedCreationKey = useRef("");
  const confirmedDraftRecovery = useRef<Pick<CreationRecovery, "active" | "baseline"> | null>(null);
  const persistCreationRecoveryRef = useRef<() => void>(() => {});
  const [attachmentRecoveryReady, setAttachmentRecoveryReady] = useState("");
  const attachmentDiscarded = useRef(false);
  const [attachmentRecoveryConflict, setAttachmentRecoveryConflict] = useState<AttachmentDraft | null>(null);
  const attachmentPendingUploads = useRef<PendingPhotoUpload[] | null>(null);
  const acknowledgedCreation = useRef<CreationRecovery["created"]>(undefined);
  const [attachmentRecoveryFailed, setAttachmentRecoveryFailed] = useState(false);
  const persistAttachmentsRef = useRef<() => Promise<boolean>>(async () => true);
  const restoringAttachments = useRef(0);
  useEffect(() => {
    const scope = cmpriSession ? `${cmpriSession.hotelId}:${cmpriSession.user.id}` : "";
    if (draftIdentityScope.current !== scope) draftIdentityGeneration.current++;
    if (draftIdentityScope.current && draftIdentityScope.current !== scope) {
      pendingDraftSave.current = null;
      draftSaveInFlight.current = null;
      draftRequestRef.current++;
      setDrafts([]);
      setReviewDraft(null);
      setDraftsLoaded(false);
      setCreationRecoveryConflict(null);
      setCreationSubmissionUncertain(false);
      setDraftBusy(false);
      resetWorkOrderForm(true, true);
      setMessage("The account changed. The previous account's form was closed.");
    }
    draftIdentityScope.current = scope;
    // Restore only the scoped, text-free recovery marker as the account changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    try { setUnconfirmedCreationId(scope ? sessionStorage.getItem(`cmpri:unconfirmed-draft:${scope}`) || "" : ""); }
    catch { setUnconfirmedCreationId(""); }
    // Reset is intentionally tied to the account scope, not each form edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmpriSession]);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const autoOpenedDraftRef = useRef("");



  const apiHeaders = useCallback(async (includeJson = false) => {
    const session = await getValidSession();
    if (!session?.access_token) throw new Error("Sign in again to continue.");
    return {
      ...(includeJson ? { "Content-Type": "application/json" } : {}),
      Authorization: `Bearer ${session.access_token}`,
    };
  }, []);

  const loadDrafts = useCallback(async (reportFailure = true) => {
    const requestId = ++draftRequestRef.current;
    setDrafts([]);
    setReviewDraft(null);
    try {
      const session = await getValidSession();
      if (!session?.access_token) throw new Error("Sign in again to load drafts.");
      const params = new URLSearchParams(window.location.search);
      const reviewId = params.get("reviewDraft") === "1" ? params.get("draftId") : null;
      const response = await fetch(`/api/work-orders/drafts?scope=own${reviewId ? `&review_draft_id=${encodeURIComponent(reviewId)}` : ""}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
        // Recovery compares the current server revision, never an earlier list
        // snapshot from CMPRI's device response cache.
        cache: "reload",
      });
      const payload = await response.json().catch(() => ({}));
      const current = await getValidSession();
      if (requestId !== draftRequestRef.current || current?.user.id !== session.user.id) return false;
      if (!response.ok) throw new Error(payload.error || "Drafts could not be loaded.");
      setDrafts(((payload.drafts || []) as WorkOrderDraft[]).filter(draft => draft.created_by === session.user.id));
      if (reviewId && payload.review_draft?.id === reviewId && payload.review_draft.can_edit) setReviewDraft(payload.review_draft);
      else setReviewDraft(null);
      setDraftsLoaded(true);
      return true;
    } catch (error) {
      if (reportFailure && requestId === draftRequestRef.current) setMessage(error instanceof Error ? error.message : "Drafts could not be loaded.");
      return false;
    }
  }, []);

  useEffect(() => {
    if (!showRelatedWorkOrderDialog && !showBatchCreateDialog) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previousOverflow; };
  }, [showRelatedWorkOrderDialog, showBatchCreateDialog]);

  const referenceLifetime = useRef({ active: true });
  useEffect(() => {
    const lifetime = { active: true };
    referenceLifetime.current = lifetime;
    return () => { lifetime.active = false; };
  }, []);

  const loadLocations = useCallback(async () => {
    const lifetime = referenceLifetime.current;
    try {
      const response = await fetch("/api/rooms?mode=create", {
        headers: await apiHeaders(),
        cache: "no-store",
      });
      const payload = await response.json().catch(() => ({}));
      if (!lifetime.active) return;
      if (!response.ok || !Array.isArray(payload.locations)) {
        throw new Error(payload.error || "Locations could not be loaded.");
      }
      setLocations(payload.locations as Location[]);
    } catch (error) {
      if (!lifetime.active) return;
      setMessage(`Location error: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (lifetime.active) setLoadingLocations(false);
    }
  }, [apiHeaders]);

  const [assetRefreshError, setAssetRefreshError] = useState("");
  const loadAssets = useMemo(() => queuedAssetRefresh(async () => {
    const lifetime = referenceLifetime.current;
    try {
      const response = await fetch("/api/assets?mode=create", {
        headers: await apiHeaders(),
        cache: "no-store",
      });
      const payload = await response.json().catch(() => ({}));
      if (!lifetime.active) return;
      if (!response.ok || !Array.isArray(payload.assets)) {
        throw new Error(payload.error || "Equipment could not be loaded.");
      }
      setAssets((payload.assets as Asset[]).filter((asset) => asset.active !== false));
      setAssetRefreshError("");
    } catch (error) {
      if (!lifetime.active) return;
      setAssetRefreshError(`Equipment list could not be refreshed: ${error instanceof Error ? error.message : String(error)}. Retry the list; do not add the asset again.`);
    } finally {
      if (lifetime.active) setLoadingAssets(false);
    }
  }), [apiHeaders]);

  useEffect(() => {
    const changed = (event: MessageEvent) => {
      if (isAssetListRefresh(event, window.location.origin, window.parent, modalToken)) void loadAssets();
    };
    window.addEventListener("message", changed);
    return () => window.removeEventListener("message", changed);
  }, [loadAssets, modalToken]);

  const loadWorkOrders = useCallback(async (canViewCandidates = false) => {
    const lifetime = referenceLifetime.current;
    if (!canViewCandidates) {
      setWorkOrders([]);
      return;
    }
    try {
      const session = await getValidSession();
      const token = session?.access_token;
      if (!token) throw new Error("Sign in again to check existing work orders.");
      const response = await fetch("/api/work-orders?mode=duplicate-candidates", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const payload = await response.json().catch(() => ({}));
      if (!lifetime.active) return;
      if (!response.ok || !Array.isArray(payload.work_orders)) throw new Error(payload.error || "Existing work orders could not be checked.");
      setWorkOrders(payload.work_orders as WorkOrder[]);
    } catch (error) {
      if (!lifetime.active) return;
      setMessage(error instanceof Error ? error.message : "Existing work orders could not be checked.");
    }
  }, []);

  useEffect(() => {
    let current = true;
    (async () => {
      try {
        const session = await loadCmpriSession();
        if (!current) return;
        if (!session.capabilities.includes("submit")) {
          window.location.replace(session.landing);
          return;
        }
        setCmpriSession(session);
        setCurrentRole(session.user.role || "");
        await Promise.all([
          loadDrafts(),
        ]);
      } catch {
        if (current) window.location.replace("/");
      }
    })().catch(() => {
      if (current) {
        setMessage("Could not load work-order data. Please reload.");
        setLoadingLocations(false);
        setLoadingAssets(false);
      }
    });
    return () => { current = false; };
  }, [loadDrafts]);

  useEffect(() => {
    if (!cmpriSession) return;
    const stopRooms = subscribeResources(["rooms"], loadLocations);
    const stopAssets = subscribeResources(["reference"], async () => { await loadAssets(); });
    const stopOrders = subscribeResources(["orders"], async () => {
      await loadWorkOrders(cmpriSession.capabilities.includes("view_work_orders") || cmpriSession.capabilities.includes("add_work_order_notes"));
    });
    return () => { stopRooms(); stopAssets(); stopOrders(); };
  }, [cmpriSession, loadLocations, loadAssets, loadWorkOrders]);

  const selectedLocation =
    locations.find(
      (location) =>
        location.id === locationId
    );
  const selectedLocationStatus = roomStatusBadge(selectedLocation?.room_status);

  // Front Desk shares the existing common-area groups; guest-room inventory stays excluded.
  const availableAssets = creationAssetsForLocation(assets, selectedLocation?.id, assetId, locations);

  const normalizedCurrentRole = currentRole.toLowerCase().replace(/[_-]+/g, " ").trim();
  const currentRoleKey = normalizedCurrentRole.replace(/\s+/g, "");
  const canViewTroubleshootingGuide = [
    "engineer", "engineers", "engineering", "chiefengineer", "engineeringmanager", "regionalmaintenance", "regionalengineer",
    "technician", "maintenancetechnician",
  ].includes(currentRoleKey);
  const isFrontDeskUser = isFrontDesk(currentRole);
  const isSubmitOnlyUser = isSubmitOnlyRole(currentRole);
  const keepOpenAfterCreate = Boolean(cmpriSession && keepCreateFormOpen(cmpriSession.user, cmpriSession.capabilities.includes("submit")));
  const submittingRef = useRef(false);
  const submittedDisplayIdsRef = useRef<string[]>([]);
  const canSetEngineeringFields = Boolean(cmpriSession?.capabilities.includes("edit_tickets") || cmpriSession?.capabilities.includes("review_tickets"));
  const canChooseFrontDeskPriority = Boolean(cmpriSession && profileHasRole(cmpriSession.user, "front_desk"));
  const canChoosePriority = canSetEngineeringFields || canChooseFrontDeskPriority;
  const frontDeskPriorityOnly = canChooseFrontDeskPriority && !canSetEngineeringFields;
  const frontDeskPriorityOverride = frontDeskPriorityOnly && manualPriority ? priority : undefined;
  const systemAssignedTechnicalFields = isSubmitOnlyUser || !canSetEngineeringFields;
  const selectedCreateAsset = assets.find((item) => item.id === assetId);
  const selectedCreateAssetId = selectedCreateAsset?.id;
  const troubleshootingAssetKey = createGuideAssetKey(selectedCreateAsset);
  const troubleshootingUserId = cmpriSession?.user.id;
  const currentTroubleshootingResult = troubleshootingResult?.assetKey === troubleshootingAssetKey && troubleshootingResult.userId === troubleshootingUserId
    ? troubleshootingResult
    : null;
  const troubleshootingKnowledge = currentTroubleshootingResult?.knowledge || null;
  const troubleshootingLoading = Boolean(canViewTroubleshootingGuide && selectedCreateAsset && !currentTroubleshootingResult);
  const troubleshootingError = currentTroubleshootingResult?.error || "";
  const troubleshootingReason = currentTroubleshootingResult?.reason || "";

  useEffect(() => {
    let current = true;
    let requestNumber = 0;
    if (!canViewTroubleshootingGuide || !selectedCreateAssetId) {
      return () => { current = false; };
    }

    const assetKey = troubleshootingAssetKey;
    const loadGuide = async () => {
      if (!current) return;
      const request = ++requestNumber;
      setTroubleshootingResult(null);
      try {
        const session = await getValidSession();
        if (!session?.access_token || session.user.id !== troubleshootingUserId) throw new Error("Sign in with the same account to load troubleshooting guidance.");
        const response = await fetch(`/api/maintenance-reference?assetId=${encodeURIComponent(selectedCreateAssetId)}&source=asset-upload`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: "no-store",
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "Troubleshooting guidance could not be loaded.");
        const latestSession = await getValidSession();
        if (latestSession?.user.id !== troubleshootingUserId) throw new Error("Your account changed. Reopen the work-order form before reading its guide.");
        const sourceAsset = Array.isArray(payload.assets) ? payload.assets.find((item: Asset) => item?.id === selectedCreateAssetId) : null;
        if (payload.asset_id !== selectedCreateAssetId || !sourceAsset || createGuideAssetKey(sourceAsset) !== assetKey) throw new Error("The equipment or its document review changed. Refresh the equipment list before reading its guide.");
        const candidate = normalizeManualKnowledge(payload.manualKnowledge);
        const source = candidate?.source;
        const uploaded = source?.verified === true && source.source_kind === 'asset-upload' && source.storage_path && source.registered_file_id && /^[a-f0-9]{64}$/i.test(source.sha256 || '');
        if (candidate && !uploaded) throw new Error("Only this equipment's approved uploaded document can provide instructions.");
        if (current && request === requestNumber) setTroubleshootingResult({ assetKey, userId: troubleshootingUserId, knowledge: uploaded ? candidate : null, error: "", reason: payload.documentation_status === 'verified' && !payload.documentation_warnings?.length ? '' : String(payload.documentation_reason || "The approved uploaded document is not ready to provide instructions.") });
      } catch (error) {
        if (current && request === requestNumber) setTroubleshootingResult({ assetKey, userId: troubleshootingUserId, knowledge: null, error: error instanceof Error ? error.message : "Troubleshooting guidance could not be loaded." });
      }
    };
    const stop = subscribeResources(["reference"], loadGuide);
    return () => { current = false; stop(); };
  }, [canViewTroubleshootingGuide, selectedCreateAssetId, troubleshootingAssetKey, troubleshootingUserId]);

  function applySmartSuggestions(
    newIssue: string,
    _newNotes: string,
    locationOverride?: Location
  ) {
    const issueText = separateIssueFromReporterNotes(newIssue).issue.trim();

    if (!issueText) {

      return;
    }

    let workingLocation = locationOverride ||
      locations.find(
        (item) =>
          item.id === locationId
      );

    if (!locationOverride && !manualLocation) {
      const detectedLocation =
        findLocationFromText(
          issueText,
          locations
        );

      if (detectedLocation) {
        workingLocation =
          detectedLocation;

        if (
          detectedLocation.id !==
          locationId
        ) {
          setLocationId(
            detectedLocation.id
          );
        }
      }
    }

    if (!workingLocation) {

      return;
    }

    const workingAssets =
      assetsForLocation(
        workingLocation,
        assets
      );

    const suggestion = inferWorkOrder(
      issueText,
      workingAssets,
    );
    const shouldAutoSelectAsset = !manualAsset || Boolean(locationOverride) || systemAssignedTechnicalFields;
    if (shouldAutoSelectAsset) setAssetId(suggestion.assetId || "");
    const effectiveAssetId = shouldAutoSelectAsset ? suggestion.assetId : assetId;
    const matchedAsset = workingAssets.find(item => item.id === effectiveAssetId);

    const smartCategory =
      matchedAsset
        ? categoryForAsset(
            matchedAsset
          )
        : suggestion.category;

    if (
      smartCategory &&
      (!manualCategory || locationOverride || systemAssignedTechnicalFields)
    ) {
      setCategory(
        smartCategory
      );
    }

    if (
      smartCategory &&
      (!manualPriority || !canChoosePriority || (locationOverride && !frontDeskPriorityOnly))
    ) {
      setPriority(
        priorityForCategory(
          smartCategory
        )
      );
    }

  }


  function handleLocationChange(
    newLocationId: string
  ) {
    setManualLocation(true);

    setLocationId(
      newLocationId
    );

    setAssetId("");
    setManualAsset(false);
    setCategory("General");
    if (!frontDeskPriorityOnly || !manualPriority) {
      setPriority("Medium");
      setManualPriority(false);
    }

    setManualCategory(false);



    const nextLocation = locations.find((item) => item.id === newLocationId);
    if (nextLocation && issue.trim()) applySmartSuggestions(issue, "", nextLocation);
  }



  function handleAssetChange(
    newAssetId: string
  ) {
    setManualAsset(true);
    setAssetId(newAssetId);

    if (!newAssetId) {
      const assetlessIssue = separateIssueFromReporterNotes(issue).issue;
      const assetlessSuggestion = inferWorkOrder(assetlessIssue, assetsForLocation(selectedLocation, assets));
      if (!manualCategory) {
        setCategory(assetlessSuggestion.category || "General");
      }
      if (!manualPriority) {
        setPriority(assetlessSuggestion.priority || "Medium");
      }
      return;
    }

    const asset =
      assets.find(
        (item) =>
          item.id === newAssetId
      );

    if (asset) {
      const newCategory =
        categoryForAsset(asset);

      if (!manualCategory) {
        setCategory(newCategory);
      }

      if (!manualPriority) {
        setPriority(
          priorityForCategory(
            newCategory
          )
        );
      }
    }
  }


  function handleIssueChange(
    newIssue: string
  ) {
    const currentlySelectedLocation =
      locations.find((item) => item.id === locationId) || null;
    const detectedLocation = findLocationFromText(newIssue, locations) || currentlySelectedLocation;

    if (detectedLocation && detectedLocation.id !== locationId) {
      setLocationId(detectedLocation.id);
      setAssetId("");
      setManualLocation(false);
      setManualAsset(false);
      setManualCategory(false);
      setManualPriority(false);
    }

    // Preserve exactly what the user types in the textarea. Room-prefix cleanup
    // happens only when the ticket is submitted, while smart-fill works from a
    // normalized copy in the background.
    setIssue(newIssue);
    const smartIssue = cleanIssueLocationPrefix(newIssue, locations, detectedLocation).issue;
    applySmartSuggestions(smartIssue, "", detectedLocation?.id !== locationId ? detectedLocation || undefined : undefined);
  }

  function handleNotesChange(
    newNotes: string
  ) {
    setNotes(newNotes);
  }



  const notesAnalysis =
    analyzeTechnicianNotes(
      notes
    );

  const relatedIssueSuggestions =
    [
      ...notesAnalysis.relatedIssues,
    ].filter(
      (suggestion, index, all) => {
        const signature =
          `${suggestion.assetName} ${suggestion.issue}`
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, " " )
            .trim();

        return (
          all.findIndex((candidate) => {
            const candidateSignature =
              `${candidate.assetName} ${candidate.issue}`
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, " " )
                .trim();

            const refrigeratorMatch =
              /refrigerator|fridge/.test(signature) &&
              /refrigerator|fridge/.test(candidateSignature);

            const lightMatch =
              /light|bulb|lighting/.test(signature) &&
              /light|bulb|lighting/.test(candidateSignature);

            return (
              candidateSignature === signature ||
              refrigeratorMatch ||
              lightMatch
            );
          }) === index
        );
      }
    );

  const draftFields: DraftFields = {
    staff_first_name: staffFirstName.trim(),
    location_id: locationId,
    issue: cleanIssueLocationPrefix(issue, locations, locations.find(item => item.id === locationId)).issue,
    notes,
    asset_id: systemAssignedTechnicalFields ? null : (assets.find(item => item.id === assetId)?.id || null),
    asset_name: systemAssignedTechnicalFields ? "" : (assets.find(item => item.id === assetId)?.name || ""),
    category: systemAssignedTechnicalFields ? "General" : category,
    priority: frontDeskPriorityOnly ? frontDeskPriorityOverride ?? "" : systemAssignedTechnicalFields ? "Medium" : priority,
  };
  const currentDraftFields = useRef(draftFields);
  currentDraftFields.current = draftFields;
  const currentDraftKey = draftFieldsKey(draftFields);

  const restoreDraft = useCallback((draft: WorkOrderDraft) => {
    if (draft.created_by !== cmpriSession?.user.id && !draft.can_edit) return;
    if (pendingDraftSave.current) {
      setMessage("First retry the unconfirmed draft save. Your text is still here; loading another draft would replace it.");
      return;
    }
    if (photos.length) {
      setMessage("Selected photos are not part of a saved draft. Remove or submit them before loading a different draft.");
      return;
    }
    if ((issue.trim() || notes.trim() || locationId) && !window.confirm(tx("Loading this draft replaces the text currently in the form. Copy any unsaved changes first. Continue?"))) return;
    if (draft.id === unconfirmedCreationId) {
      try { sessionStorage.removeItem(`cmpri:unconfirmed-draft:${draftIdentityScope.current}`); } catch {}
      setUnconfirmedCreationId("");
    }
    setAiFormVersion(version => version + 1);
    setActiveDraftId(draft.id);
    setActiveDraftRevision(draft.revision);
    setLastSavedDraftKey(draftFieldsKey(draft));
    confirmedDraftRecovery.current = { active: { id: draft.id, revision: draft.revision }, baseline: draftFieldsKey(draft) };
    setStaffFirstName(draft.staff_first_name || "");
    setLocationId(draft.location_id || "");
    setAssetId(draft.asset_id || "");
    setManualAsset(Boolean(draft.asset_id));
    setCategory(draft.category || "General");
    setIssue(draft.issue || "");
    setPriority(draft.priority || "Medium");
    setNotes(draft.notes || "");
    setManualLocation(Boolean(draft.location_id));
    setManualCategory(false);
    setManualPriority(canChoosePriority && Boolean(draft.priority));
    setMessage(`Draft loaded${draft.creator_name ? ` — ${draft.creator_name}` : ""}.`);
  }, [cmpriSession?.user.id, photos.length, issue, notes, locationId, unconfirmedCreationId, canChoosePriority, tx]);

  useEffect(() => {
    if (!cmpriSession) return;
    const requestedDraftId = new URLSearchParams(window.location.search).get("draftId") || "";
    if (!requestedDraftId || requestedDraftId === autoOpenedDraftRef.current) return;
    const draft = drafts.find((item) => item.id === requestedDraftId) || (reviewDraft?.id === requestedDraftId ? reviewDraft : null);
    if (!draft) return;
    autoOpenedDraftRef.current = requestedDraftId;
    const timer = window.setTimeout(() => restoreDraft(draft), 0);
    return () => window.clearTimeout(timer);
  }, [activeDraftId, cmpriSession, drafts, reviewDraft, restoreDraft]);

  useEffect(() => {
    if (!embedded || window.parent === window || !modalToken) return;
    window.parent.postMessage({ type: "cmpri-work-order-draft-status", modalToken, isDraft: Boolean(activeDraftId) }, window.location.origin);
  }, [activeDraftId, embedded, modalToken]);

  const draftIdleReceipt = useRef("");
  const draftCreationReceipts = useRef(new Map<string, string>());

  function restoreLocalCreation(snapshot: CreationRecovery) {
    setStaffFirstName(snapshot.fields.staff_first_name);
    setLocationId(snapshot.fields.location_id);
    setIssue(snapshot.fields.issue);
    setNotes(snapshot.fields.notes);
    setAssetId(snapshot.fields.asset_id || "");
    setCategory(snapshot.fields.category);
    setPriority(snapshot.fields.priority);
    setManualLocation(Boolean(snapshot.fields.location_id));
    setManualAsset(Boolean(snapshot.fields.asset_id));
    setManualCategory(true);
    setManualPriority(!frontDeskPriorityOnly || snapshot.frontDeskPriorityManuallySet === true);
    setActiveDraftId(snapshot.active?.id || "");
    setActiveDraftRevision(snapshot.active?.revision ?? null);
    setLastSavedDraftKey(snapshot.baseline);
    confirmedDraftRecovery.current = { active: snapshot.active, baseline: snapshot.baseline };
    pendingDraftSave.current = snapshot.pending;
    if (snapshot.pending?.method === "POST") {
      draftCreationReceipts.current.set(snapshot.pending.id, snapshot.pendingReceipt);
      setUnconfirmedCreationId(snapshot.pending.id);
    }
    autoOpenedDraftRef.current = snapshot.active?.id || "";
    acknowledgedCreation.current = snapshot.created;
    if (snapshot.created) { setMainWorkOrderCreated(true); setCreateState("created"); }
    setCreationSubmissionUncertain(snapshot.submissionUncertain && !snapshot.created);
    setCreationRecoveryConflict(null);
    void restoreCreationAttachments(snapshot);
    setMessage(`Recovered this account's in-progress work from this device.${snapshot.attachmentCount ? " Restoring selected attachments from this device." : ""}${snapshot.submissionUncertain ? " A submission was in progress. Check the work-order list before submitting again." : ""}`);
  }

  function attachmentIdentity(snapshot?: CreationRecovery | null) {
    const active = snapshot ? snapshot.active : confirmedDraftRecovery.current?.active || (activeDraftId && activeDraftRevision !== null ? { id: activeDraftId, revision: activeDraftRevision } : null);
    const pending = snapshot ? snapshot.pending : pendingDraftSave.current;
    if (active) return `draft:${active.id}:${active.revision}`;
    if (pending?.method === "POST" && (snapshot?.pendingReceipt || draftCreationReceipts.current.has(pending.id))) return `pending:${pending.id}`;
    return "";
  }
  function applyCreationAttachments(retained: AttachmentDraft) {
    const restored = retained.files.map(item => ({ ...item, previewUrl: URL.createObjectURL(item.file) }));
    photoPreviewUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
    photoPreviewUrlsRef.current.clear();
    restored.forEach(item => photoPreviewUrlsRef.current.add(item.previewUrl));
    setPhotos(restored);
    attachmentDiscarded.current = false;
    if (retained.uploads?.length) {
      const pending = retained.uploads.map(item => ({ id: item.workOrderId, display_id: item.displayId, photo: restored.find(photo => photo.uploadId === item.uploadId)! }));
      attachmentPendingUploads.current = pending;
      setPendingPhotoUploads(pending); setMainWorkOrderCreated(true); setCreateState("created");
      setCreationSubmissionUncertain(false);
      setPhotoUploadError("Recovered attachments waiting to upload to saved work orders. Retry photo upload to continue.");
    }
    setAttachmentRecoveryConflict(null);
  }
  async function restoreCreationAttachments(snapshot: CreationRecovery | null) {
    if (!cmpriSession) return;
    const scope = `${cmpriSession.hotelId}:${cmpriSession.user.id}`;
    const request = ++restoringAttachments.current;
    try {
      let retained = await readAttachmentDraft({ hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id, editorId: "create" });
      if (request !== restoringAttachments.current || draftIdentityScope.current !== scope || creationRecoveryStopped.current) return;
      setAttachmentRecoveryFailed(false); setPhotoUploadError("");
      if (snapshot?.created) {
        acknowledgedCreation.current = snapshot.created;
        setMainWorkOrderCreated(true); setCreateState("created"); setCreationSubmissionUncertain(false);
        if (retained) {
          const ids = new Set(snapshot.created.uploads.map(item => item.uploadId));
          retained = { ...retained, files: retained.files.filter(item => ids.has(item.uploadId)), uploads: snapshot.created.uploads.filter(item => retained!.files.some(file => file.uploadId === item.uploadId)) };
        }
      }
      if (request !== restoringAttachments.current || draftIdentityScope.current !== scope || creationRecoveryStopped.current) return;
      if (retained?.files.length) {
        if (!retained.uploads?.length && retained.draftIdentity !== attachmentIdentity(snapshot)) {
          setAttachmentRecoveryConflict(retained);
          setPhotoUploadError("The retained attachments belong to a different saved-draft revision. Your file bytes are kept. Restore their matching form before editing attachments.");
          return;
        }
        applyCreationAttachments(retained);
        if (snapshot?.attachmentCount && !retained.uploads?.length) setPhotoUploadError("Recovered selected attachments from this device. They upload when the work order is submitted.");
      } else if (snapshot?.created) {
        attachmentPendingUploads.current = [];
        setPhotoUploadError("The work order is already saved. Its attachment recovery needs review before starting another ticket.");
      } else if (snapshot?.attachmentCount) setPhotoUploadError("This device has the form text but could not restore its selected attachments. Add the files again before submitting.");
    } catch (error) {
      if (request !== restoringAttachments.current || draftIdentityScope.current !== scope || creationRecoveryStopped.current) return;
      setAttachmentRecoveryFailed(true); setPhotoUploadError(error instanceof Error ? error.message : "This device could not restore selected attachments. Keep this window open until they are uploaded.");
    }
    finally { if (request === restoringAttachments.current && draftIdentityScope.current === scope && !creationRecoveryStopped.current) setAttachmentRecoveryReady(scope); }
  }

  const creationScope = cmpriSession ? `${cmpriSession.hotelId}:${cmpriSession.user.id}` : "";
  useEffect(() => {
    if (!cmpriSession || !draftsLoaded || loadingLocations || loadingAssets || creationRecoveryScope.current === creationScope) return;
    let live = true;
    void Promise.resolve().then(() => {
      if (!live) return;
      creationRecoveryScope.current = creationScope;
      creationRecoveryStopped.current = false;
      const identity = { hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id };
      let snapshot: CreationRecovery | null = null;
      try { snapshot = readCreationRecovery(localStorage, identity); }
      catch { setMessage("This device could not read the saved form. Keep this window open until your work is saved."); }
      if (snapshot) {
        const remote = drafts.find(draft => draft.id === snapshot.active?.id) || (reviewDraft?.id === snapshot.active?.id ? reviewDraft : null);
        const requested = new URLSearchParams(window.location.search).get("draftId") || "";
        const formAlreadyEdited = Boolean(issue || notes || locationId || staffFirstName);
        if (formAlreadyEdited || !canRestoreCreationRecovery(snapshot, remote, requested)) setCreationRecoveryConflict(snapshot);
        else restoreLocalCreation(snapshot);
      } else { void restoreCreationAttachments(null); }
      setCreationRecoveryReady(creationScope);
    });
    return () => { live = false; };
    // One device recovery after the freshly authorized session and reference/draft reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creationScope, draftsLoaded, loadingLocations, loadingAssets]);

  useEffect(() => {
    const persist = () => {
      if (!cmpriSession || creationRecoveryReady !== creationScope || creationRecoveryStopped.current || creationRecoveryConflict) return;
      const identity = { hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id };
      const pending = pendingDraftSave.current;
      const pendingReceipt = pending?.method === "POST" ? draftCreationReceipts.current.get(pending.id) || "" : "";
      const snapshot: CreationRecovery = { version: 1, ...identity, fields: { ...draftFields, issue, ...(frontDeskPriorityOnly ? { priority } : {}) },
        ...(frontDeskPriorityOnly && manualPriority ? { frontDeskPriorityManuallySet: true } : {}),
        active: activeDraftId && activeDraftRevision !== null ? { id: activeDraftId, revision: activeDraftRevision } : null,
        // A POST gets its bound receipt synchronously before fetch is called.
        // Before that point it has not been sent and needs only text recovery.
        baseline: lastSavedDraftKey, pending: pending?.method === "POST" && !pendingReceipt ? null : pending, pendingReceipt,
        attachmentCount: photos.length, submissionUncertain: creationSubmissionUncertain || submittingRef.current,
        ...(acknowledgedCreation.current ? { created: acknowledgedCreation.current } : {}),
        ...confirmedDraftRecovery.current };
      try {
        if (!snapshot.created && (!hasCreationRecoveryWork(snapshot) || confirmedCreationKey.current === currentDraftKey || createState === "created" || mainWorkOrderCreated)) clearCreationRecovery(localStorage, identity);
        else if (!saveCreationRecovery(localStorage, identity, snapshot)) setMessage("This device could not preserve the form. Keep this window open until the work is saved.");
      } catch { setMessage("This device could not preserve the form. Keep this window open until the work is saved."); }
    };
    persistCreationRecoveryRef.current = persist;
    persist();
    const hidden = () => { if (document.hidden) persist(); };
    const signOut = () => { persist(); void persistAttachmentsRef.current(); creationRecoveryStopped.current = true; restoringAttachments.current++; resetWorkOrderForm(true, true); };
    window.addEventListener("pagehide", persist);
    window.addEventListener("cmpri-workspace-sign-out", signOut);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", persist);
      window.removeEventListener("cmpri-workspace-sign-out", signOut);
      document.removeEventListener("visibilitychange", hidden);
    };
    // draftFields covers the form's text; the request snapshot is read from its durable ref at flush time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creationScope, creationRecoveryReady, creationRecoveryConflict, currentDraftKey, issue, frontDeskPriorityOnly, manualPriority, priority, activeDraftId, activeDraftRevision, lastSavedDraftKey, photos.length, createState, mainWorkOrderCreated, creationSubmissionUncertain]);

  useEffect(() => {
    const persist = async () => {
      if (!cmpriSession || attachmentRecoveryReady !== creationScope || creationRecoveryStopped.current || creationRecoveryConflict || attachmentRecoveryConflict || attachmentRecoveryFailed || attachmentDiscarded.current) return true;
      const scope = { hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id, editorId: "create" };
      const pending = attachmentPendingUploads.current;
      const selected = pending === null ? photos : Array.from(new Map(pending.map(item => [item.photo.uploadId, item.photo])).values());
      if (!selected.length && pending === null && !acknowledgedCreation.current) return true;
      if (!selected.length && acknowledgedCreation.current?.uploads.length) return false;
      if (acknowledgedCreation.current) persistCreationRecoveryRef.current();
      try {
        if (!selected.length) {
          await clearAttachmentDraft(scope);
          if (acknowledgedCreation.current && !acknowledgedCreation.current.uploads.length) {
            acknowledgedCreation.current = undefined;
            clearCreationRecovery(localStorage, scope);
          }
        }
        else await saveAttachmentDraft(scope, { draftIdentity: attachmentIdentity(), files: selected.map(({ file, uploadId }) => ({ file, uploadId })),
          ...(pending !== null ? { uploads: pending.map(item => ({ workOrderId: item.id, displayId: item.display_id, uploadId: item.photo.uploadId })) } : {}) });
        return true;
      } catch (error) { if (!creationRecoveryStopped.current) setPhotoUploadError(error instanceof Error ? error.message : "Selected attachments could not be retained. Keep this window open until they are uploaded."); return false; }
    };
    persistAttachmentsRef.current = persist;
    void persist();
    const flush = () => { void persist(); };
    const hidden = () => { if (document.hidden) flush(); };
    window.addEventListener("pagehide", flush); document.addEventListener("visibilitychange", hidden);
    return () => { window.removeEventListener("pagehide", flush); document.removeEventListener("visibilitychange", hidden); };
    // Save the selected bytes and upload targets whenever either changes; beforeunload is only an additional flush.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creationScope, attachmentRecoveryReady, creationRecoveryConflict, attachmentRecoveryConflict, attachmentRecoveryFailed, photos, pendingPhotoUploads, activeDraftId, activeDraftRevision]);

  async function saveDraft() {
    if (creationRecoveryConflict || creationSubmissionUncertain || draftSaveInFlight.current || submittingRef.current || loading || createState !== "idle" || mainWorkOrderCreated || pendingPhotoUploads.length) return;
    const inactivityReceipt = draftIdleReceipt.current;
    if (!locationId || !issue.trim()) {
      setMessage("Select a room/location and enter the issue before saving a draft.");
      return;
    }
    if (unconfirmedCreationId && !pendingDraftSave.current && !activeDraftId) {
      setMessage("A previous draft save is unconfirmed. Check Saved Drafts before starting another draft.");
      return;
    }
    const saveToken = Symbol("draft-save");
    draftSaveInFlight.current = saveToken;
    setDraftBusy(true);
    setMessage("");
    const scope = cmpriSession ? `${cmpriSession.hotelId}:${cmpriSession.user.id}` : "";
    const generation = draftIdentityGeneration.current;
    try {
      const checkSession = async () => {
        const current = await getValidSession();
        if (!current?.access_token || current.user.id !== cmpriSession?.user.id || !scope || draftIdentityScope.current !== scope || draftIdentityGeneration.current !== generation) throw new Error("Account changed");
        return current.access_token;
      };
      await checkSession();
      const fields = { ...draftFields };
      if (activeDraftId && !pendingDraftSave.current && draftFieldsKey(fields) === lastSavedDraftKey) {
        setMessage("No local changes to save. Refresh Saved Drafts to check for updates.");
        return;
      }
      const saved = await saveDraftWithRecovery({
        fields,
        isCurrent: () => draftIdentityScope.current === scope && draftIdentityGeneration.current === generation,
        active: activeDraftId && activeDraftRevision !== null ? { id: activeDraftId, revision: activeDraftRevision } : null,
        pending: pendingDraftSave,
        newId: () => crypto.randomUUID(),
        send: async (method, body) => guardedDraftRequest(checkSession, token => {
          if (method === "POST" && typeof body.creation_id === "string") {
            try { sessionStorage.setItem(`cmpri:unconfirmed-draft:${scope}`, body.creation_id); } catch {}
            setUnconfirmedCreationId(body.creation_id);
          }
          if (method === "POST" && typeof body.creation_id === "string" && !draftCreationReceipts.current.has(body.creation_id)) {
            draftCreationReceipts.current.set(body.creation_id, inactivityReceipt);
          }
          const receipt = method === "POST" && typeof body.creation_id === "string"
            ? draftCreationReceipts.current.get(body.creation_id) : inactivityReceipt;
          persistCreationRecoveryRef.current();
          void persistAttachmentsRef.current();
          return fetch("/api/work-orders/drafts", {
            method,
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({ ...body, inactivity_receipt: receipt }),
          });
        }),
        read: async id => {
          const review = reviewDraft?.id === id ? `&review_draft_id=${encodeURIComponent(id)}` : "";
          const response = await guardedDraftRequest(checkSession, token => fetch(`/api/work-orders/drafts?scope=own${review}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }));
          if (!response.ok) throw new Error("Could not check the saved draft.");
          const result = await response.json();
          return (result.drafts as SavedDraft[] | undefined)?.find(draft => draft.id === id) || result.review_draft || null;
        },
        confirmed: saved => {
          if (draftIdentityScope.current !== scope || draftIdentityGeneration.current !== generation) throw new Error("Account changed");
          try { if (sessionStorage.getItem(`cmpri:unconfirmed-draft:${scope}`) === saved.id) sessionStorage.removeItem(`cmpri:unconfirmed-draft:${scope}`); } catch {}
          setUnconfirmedCreationId(current => current === saved.id ? "" : current);
          draftCreationReceipts.current.delete(saved.id);
          // A browser close between the acknowledgement and React's next
          // render must retain the confirmed identity/revision, not create anew.
          confirmedDraftRecovery.current = { active: { id: saved.id, revision: saved.revision }, baseline: draftFieldsKey(saved) };
          persistCreationRecoveryRef.current();
          void persistAttachmentsRef.current();
          setActiveDraftId(saved.id); setActiveDraftRevision(saved.revision);
        },
      });
      await checkSession();
      setLastSavedDraftKey(draftFieldsKey(fields));
      const row = saved as WorkOrderDraft;
      let refreshed = true;
      if (typeof row.created_by === "string" && typeof row.issue === "string" && typeof row.location_id === "string") {
        // A previous list request must not replace the just-confirmed row.
        draftRequestRef.current++;
        setDrafts(current => mergeConfirmedOwnDraft(current, row, cmpriSession!.user.id, cmpriSession!.user.name));
        setReviewDraft(current => current?.id === row.id ? { ...current, ...row } : current);
      } else {
        // Unexpected response shape: keep the existing authenticated refresh fallback.
        refreshed = await loadDrafts(false);
        await checkSession();
      }
      const editedDuringSave = draftFieldsKey(currentDraftFields.current) !== draftFieldsKey(fields);
      setMessage(`Draft saved after 30 minutes of inactivity — awaiting approval.${editedDuringSave ? " Changes made while saving have not yet been saved." : ""}${photos.length ? " Selected attachments are kept on this device until uploaded or discarded." : ""}${refreshed ? "" : " The saved-draft list could not be refreshed."}`);
    } catch (error) {
      if (!activeDraftId && !pendingDraftSave.current && draftIdentityScope.current === scope && draftIdentityGeneration.current === generation) {
        try { sessionStorage.removeItem(`cmpri:unconfirmed-draft:${scope}`); } catch {}
        setUnconfirmedCreationId("");
      }
      if (draftIdentityScope.current === scope && draftIdentityGeneration.current === generation) setMessage(error instanceof Error && error.message !== "Account changed" ? error.message : "Your session changed. Sign in again before saving.");
    } finally {
      if (draftSaveInFlight.current === saveToken) {
        draftSaveInFlight.current = null;
        if (draftIdentityScope.current === scope && draftIdentityGeneration.current === generation) setDraftBusy(false);
      }
      persistCreationRecoveryRef.current();
    }
  }

  async function removeSavedDraft(id: string) {
    const scope = cmpriSession ? `${cmpriSession.hotelId}:${cmpriSession.user.id}` : "";
    const generation = draftIdentityGeneration.current;
    const checkSession = async () => {
      const current = await getValidSession();
      if (!current?.access_token || current.user.id !== cmpriSession?.user.id || !scope || draftIdentityScope.current !== scope || draftIdentityGeneration.current !== generation) throw new Error("Account changed");
      return current.access_token;
    };
    const response = await guardedDraftRequest(checkSession, token => fetch(`/api/work-orders/drafts?id=${encodeURIComponent(id)}`, {
      method: "DELETE", headers: { Authorization: `Bearer ${token}` },
    }));
    const payload = await response.json().catch(() => ({}));
    await checkSession();
    if (!response.ok) throw new Error(payload.error || "Draft could not be deleted.");
    draftRequestRef.current++;
    setDrafts(current => current.filter(draft => draft.id !== id));
    setReviewDraft(current => current?.id === id ? null : current);
  }

  async function deleteDraft(draft: WorkOrderDraft) {
    if (!draft.can_delete) return;
    const generation = draftIdentityGeneration.current;
    setDraftBusy(true);
    try {
      if (activeDraftId === draft.id && !await discardCreationAttachmentStorage()) return;
      await removeSavedDraft(draft.id);
      if (activeDraftId === draft.id) {
        setActiveDraftId("");
        setActiveDraftRevision(null);
        resetWorkOrderForm();
      }
      setMessage("Draft deleted.");
    } catch (error) {
      if (draftIdentityGeneration.current === generation) setMessage(error instanceof Error ? error.message : "Draft could not be deleted.");
    } finally {
      if (draftIdentityGeneration.current === generation) setDraftBusy(false);
    }
  }

  async function clearSubmittedDraft() {
    if (!activeDraftId) return;
    const revision = activeDraftRevision;
    setActiveDraftId("");
    setActiveDraftRevision(null);
    confirmedDraftRecovery.current = null;
    try {
      await fetch(`/api/work-orders/drafts?id=${encodeURIComponent(activeDraftId)}&expected_revision=${revision}`, {
        method: "DELETE",
        headers: await apiHeaders(),
      });
      await loadDrafts();
    } catch {
      // Submission succeeded; a stale draft can still be removed from the Drafts panel later.
    }
  }

  async function discardCreationAttachmentStorage() {
    if (!cmpriSession) return !photos.length && !pendingPhotoUploads.length && !attachmentRecoveryConflict;
    if (!photos.length && !pendingPhotoUploads.length && !attachmentRecoveryConflict && !attachmentRecoveryFailed && !acknowledgedCreation.current) return true;
    const scope = `${cmpriSession.hotelId}:${cmpriSession.user.id}`;
    try {
      await clearAttachmentDraft({ hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id, editorId: "create" });
      if (draftIdentityScope.current !== scope || creationRecoveryStopped.current) return false;
      attachmentDiscarded.current = true;
      acknowledgedCreation.current = undefined;
      return true;
    } catch (error) { setPhotoUploadError(error instanceof Error ? error.message : "Retained attachments could not be discarded. Your files are still here."); return false; }
  }

  function resetWorkOrderForm(force = false, preserveRecovery = false, attachmentsCleared = false) {
    if (pendingPhotoUploads.length > 0 && !force) {
      setMessage("Retry the pending photo upload before discarding this created work order.");
      return;
    }
    if (!preserveRecovery && cmpriSession) {
      attachmentDiscarded.current = true;
      attachmentPendingUploads.current = null;
      if (!attachmentsCleared) void clearAttachmentDraft({ hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id, editorId: "create" }).catch(error => setPhotoUploadError(error instanceof Error ? error.message : "Retained attachments could not be cleared."));
      try { clearCreationRecovery(localStorage, { hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id }); } catch {}
      setCreationRecoveryConflict(null);
      setCreationSubmissionUncertain(false);
    }
    setAiFormVersion(version => version + 1);
    attachmentPendingUploads.current = null;
    acknowledgedCreation.current = undefined;
    setAttachmentRecoveryFailed(false);
    setAttachmentRecoveryConflict(null);
    restoringAttachments.current++;
    confirmedCreationKey.current = "";
    confirmedDraftRecovery.current = null;
    setActiveDraftId("");
    pendingDraftSave.current = null;
    setLastSavedDraftKey("");
    setReviewDraft(null);
    setActiveDraftRevision(null);
    setStaffFirstName("");
    setLocationId("");
    setAssetId("");
    setCategory("General");
    setIssue("");
    setPriority("Medium");
    setNotes("");
    photoPreviewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    photoPreviewUrlsRef.current.clear();
    setPhotos([]);
    setPhotoUploadError("");
    setCanReplacePhoto(false);
    setPhotoToReplaceUploadId("");
    setPendingPhotoUploads([]);
    setRetryingPhotoUpload(false);
    if (photoFileInputRef.current) photoFileInputRef.current.value = "";
    if (photoCameraInputRef.current) photoCameraInputRef.current.value = "";

    setManualLocation(false);
    setManualAsset(false);
    setManualCategory(false);
    setManualPriority(false);


    setMainWorkOrderCreated(false);
  }

  async function removeSelectedPhoto(uploadId: string) {
    if (loading || createState !== "idle" || mainWorkOrderCreated || retryingPhotoUpload || pendingPhotoUploads.length > 0 || !cmpriSession) return;
    const photo = photos.find(selected => selected.uploadId === uploadId);
    if (!photo) return;
    const remaining = photos.filter(selected => selected.uploadId !== uploadId);
    const scope = `${cmpriSession.hotelId}:${cmpriSession.user.id}`;
    try {
      const identity = { hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id, editorId: "create" };
      if (remaining.length) await saveAttachmentDraft(identity, { draftIdentity: attachmentIdentity(), files: remaining.map(({ file, uploadId }) => ({ file, uploadId })) });
      else await clearAttachmentDraft(identity);
      if (draftIdentityScope.current !== scope || creationRecoveryStopped.current) return;
      if (!remaining.length) attachmentDiscarded.current = true;
      URL.revokeObjectURL(photo.previewUrl); photoPreviewUrlsRef.current.delete(photo.previewUrl); setPhotos(remaining);
    } catch (error) { setPhotoUploadError(error instanceof Error ? error.message : "Selected attachment could not be removed from this device. It is still retained."); }
  }

  function acceptSelectedPhotos(files: FileList | File[] | null, fromCamera = false) {
    if (!cmpriSession || creationRecoveryStopped.current || attachmentRecoveryReady !== creationScope || attachmentRecoveryFailed || attachmentRecoveryConflict) return;
    const selected = Array.from(files || []).slice(0, fromCamera ? 1 : undefined);
    if (!selected.length) return;
    attachmentDiscarded.current = false;

    if (photoToReplaceUploadId) {
      const previous = photos.find((photo) => photo.uploadId === photoToReplaceUploadId);
      if (previous) {
        URL.revokeObjectURL(previous.previewUrl);
        photoPreviewUrlsRef.current.delete(previous.previewUrl);
      }
      const replacement = { file: selected[0], previewUrl: URL.createObjectURL(selected[0]), uploadId: crypto.randomUUID() };
      photoPreviewUrlsRef.current.add(replacement.previewUrl);
      setPhotos((current) => current.map((photo) => photo.uploadId === photoToReplaceUploadId ? replacement : photo));
      setPendingPhotoUploads((current) => {
        const updated = current.map(pending => pending.photo.uploadId === photoToReplaceUploadId ? { ...pending, photo: replacement } : pending);
        if (attachmentPendingUploads.current !== null) attachmentPendingUploads.current = updated;
        return updated;
      });
      setPhotoToReplaceUploadId("");
    } else {
      const newPhotos = selected.map((file) => {
        const previewUrl = URL.createObjectURL(file);
        photoPreviewUrlsRef.current.add(previewUrl);
        return { file, previewUrl, uploadId: crypto.randomUUID() };
      });
      setPhotos((current) => [
        ...current,
        ...newPhotos,
      ]);
    }

    setPhotoUploadError("");
    setCanReplacePhoto(false);
    if (photoFileInputRef.current) photoFileInputRef.current.value = "";
    if (photoCameraInputRef.current) photoCameraInputRef.current.value = "";
  }

  function afterSuccessfulCreate(callback: () => void, delay: number) {
    if (keepOpenAfterCreate) callback();
    else window.setTimeout(callback, delay);
  }

  function notifyCreateModal(type: "cmpri-work-order-cancelled" | "cmpri-work-order-created", displayId?: string) {
    if (type === "cmpri-work-order-created" && keepOpenAfterCreate) {
      resetWorkOrderForm(true);
      setCreateState("idle");
      const ids = displayId ? formatWorkOrder(displayId) : submittedDisplayIdsRef.current.join(", ");
      setMessage(ids ? `Submitted successfully: ${ids}. Ready for the next work order.` : "Submitted successfully. Ready for the next work order.");
      return true;
    }
    if (!embedded || window.parent === window || !modalToken) return false;
    window.parent.postMessage(
      { type, modalKind: "create", ...(displayId ? { displayId } : {}), modalToken },
      window.location.origin,
    );
    return true;
  }

  async function finishCancelCreateForm() {
    const leavingCreatedTicket = pendingPhotoUploads.length > 0;
    if (!await discardCreationAttachmentStorage()) { setShowCancelConfirm(true); return; }
    resetWorkOrderForm(leavingCreatedTicket, false, true);
    setBatchCreateSuggestions([]);
    setShowBatchCreateDialog(false);
    setShowRelatedWorkOrderDialog(false);
    setCreateState("idle");
    setMessage(leavingCreatedTicket ? tx("The work order and any saved photos were kept. Remaining photo uploads were cancelled.", "Se conservaron la orden y las fotos guardadas. Se cancelaron las cargas de fotos pendientes.") : "");
    setShowCancelConfirm(false);
    if (notifyCreateModal("cmpri-work-order-cancelled")) return;
    if (!isSubmitOnlyUser && cmpriSession?.landing === "/engineering") {
      router.push("/engineering");
    }
  }

  function requestCancelCreateForm() {
    if (loading || draftBusy || retryingPhotoUpload) return;
    if (createHasUnsavedChanges || activeDraftId || pendingPhotoUploads.length > 0) {
      setShowCancelConfirm(true);
      return;
    }
    finishCancelCreateForm();
  }

  const requestCancelCreateFormRef = useRef(requestCancelCreateForm);
  useEffect(() => {
    requestCancelCreateFormRef.current = requestCancelCreateForm;
  });

  useEffect(() => {
    if (!embedded) return;
    const handleModalCancelRequest = (event: Event) => {
      event.preventDefault();
      requestCancelCreateFormRef.current();
    };
    document.addEventListener("cmpri-modal-cancel-request", handleModalCancelRequest);
    return () => document.removeEventListener("cmpri-modal-cancel-request", handleModalCancelRequest);
  }, [embedded]);

  async function confirmCancelCreateForm() {
    if (loading || draftBusy || retryingPhotoUpload) return;
    if (activeDraftId && pendingPhotoUploads.length === 0) {
      const generation = draftIdentityGeneration.current;
      setDraftBusy(true);
      try {
        await removeSavedDraft(activeDraftId);
      } catch (error) {
        if (draftIdentityGeneration.current === generation) setMessage(error instanceof Error ? error.message : "The draft could not be discarded.");
        return;
      } finally {
        if (draftIdentityGeneration.current === generation) setDraftBusy(false);
      }
    }
    finishCancelCreateForm();
  }

  function resolveRelatedAsset(
    suggestion: RelatedIssueSuggestion,
    location: Location
  ) {
    const possibleAssets =
      assetsForLocation(
        location,
        assets
      );

    const inferred = inferWorkOrder(suggestion.issue, possibleAssets);
    return possibleAssets.find((asset) => asset.id === inferred.assetId);
  }

  function resolveSuggestionLocation(suggestion: RelatedIssueSuggestion): Location | null {
    if (suggestion.locationId) {
      return locations.find((item) => item.id === suggestion.locationId) ?? null;
    }
    return locations.find((item) => item.id === locationId) ?? null;
  }

  function returnSingleBatchSuggestionToForm(suggestion: RelatedIssueSuggestion | null) {
    const location = suggestion && resolveSuggestionLocation(suggestion);
    if (!location) {
      setShowBatchCreateDialog(false);
      setBatchCreateSuggestions([]);
      setMessage("The remaining issue's room is unavailable. Review the location before submitting.");
      return;
    }

    if (!suggestion) {
      setShowBatchCreateDialog(false);
      setBatchCreateSuggestions([]);
      return;
    }

    const relatedAsset = resolveRelatedAsset(suggestion, location);
    setLocationId(location.id);
    setManualLocation(true);
    setIssue(suggestion.issue);
    setCategory(suggestion.category);
    if (!manualPriority || !canChoosePriority) setPriority(suggestion.priority);
    setAssetId(relatedAsset?.id ?? "");
    setManualAsset(Boolean(relatedAsset));
    setShowBatchCreateDialog(false);
    setBatchCreateSuggestions([]);
    setMessage("One proposed work order remains. Review the form and submit it when ready.");
  }

  function handleBatchSuggestionRemoval(index: number) {
    const remaining = batchCreateSuggestions.filter((_, itemIndex) => itemIndex !== index);
    if (remaining.length === 0) {
      setBatchCreateSuggestions([]);
      setShowBatchCreateDialog(false);
      setCreateState("idle");
      return;
    }

    if (remaining.length === 1) {
      returnSingleBatchSuggestionToForm(remaining[0]);
      return;
    }

    setBatchCreateSuggestions(remaining);
  }


  function cancelRelatedWorkOrders() {
    setShowRelatedWorkOrderDialog(false);

    if (mainWorkOrderCreated) {
      if (pendingPhotoUploads.length > 0) {
        setMessage("The work order was created. Retry its pending photo upload before continuing.");
        return;
      }
      resetWorkOrderForm();
      notifyCreateModal("cmpri-work-order-created");
    }
  }

  async function createRelatedWorkOrders() {
    if (pendingPhotoUploads.length > 0) {
      setMessage("Retry the pending photo upload before creating related work orders.");
      return;
    }
    if (isFrontDeskUser && !validFirstName(staffFirstName)) {
      setMessage("Enter your first name before submitting.");
      return;
    }
    const location = locations.find((item) => item.id === locationId);
    if (!location) {
      setMessage("Select the room/location before creating related work orders.");
      return;
    }
    if (!relatedIssueSuggestions.length) {
      setShowRelatedWorkOrderDialog(false);
      return;
    }

    setCreatingRelatedWorkOrders(true);
    setMessage("");
    const rows = relatedIssueSuggestions.map((suggestion) => {
      const relatedAsset = resolveRelatedAsset(suggestion, location);
      return {
        location_id: location.id,
        asset_id: relatedAsset?.id ?? null,
        asset_name: relatedAsset?.name ?? suggestion.assetName,
        category: suggestion.category,
        issue: suggestion.issue,
        priority: suggestion.priority,
        notes: `Created from technician note during maintenance workflow. Original note: ${notes}`,
      };
    });

    const result = await submitWorkOrders(rows);
    if (result.error) {
      setMessage(`Related work order error: ${result.error.message}`);
      setCreatingRelatedWorkOrders(false);
      return;
    }

    const displayIds = result.workOrders.filter((item) => item.display_id).map((item) => formatWorkOrder(item.display_id));
    setShowRelatedWorkOrderDialog(false);
    if (result.photoUploadPending) {
      setMessage("Related work orders were created, but their photo upload is pending. Retry the photo upload to finish.");
      setCreatingRelatedWorkOrders(false);
      setCreateState("created");
      return;
    }
    setMessage(isSubmitOnlyUser
      ? `${rows.length} related request${rows.length === 1 ? "" : "s"} submitted for Engineering verification${displayIds.length ? `: ${displayIds.join(", ")}` : "."}`
      : `${rows.length} related work order${rows.length === 1 ? "" : "s"} created${displayIds.length ? `: ${displayIds.join(", ")}` : "."}`);
    await loadWorkOrders(Boolean(cmpriSession?.capabilities.includes("view_work_orders") || cmpriSession?.capabilities.includes("add_work_order_notes")));
    setCreatingRelatedWorkOrders(false);

    if (mainWorkOrderCreated) {
      resetWorkOrderForm();
      notifyCreateModal("cmpri-work-order-created");
    }
  }


  function possibleDuplicateFor(issueText: string, location: Location, assetIdOverride?: string | null) {
    const candidate = {
      location_id: location.id,
      asset_id: assetIdOverride || undefined,
      issue: issueText,
      status: "Open",
    };

    return workOrders.find((existing) => {
      const existingStatus = String(existing.status || "Open").toLowerCase();
      if (["closed", "duplicate", "will not do", "cancelled", "canceled"].includes(existingStatus)) return false;
      return likelyDuplicate(candidate, {
        location_id: existing.location_id || undefined,
        asset_id: existing.asset_id || undefined,
        issue: existing.issue || "",
        status: existing.status || "Open",
      });
    });
  }

  async function createSingleBatchWorkOrder(suggestion: RelatedIssueSuggestion) {
    if (isFrontDeskUser && !validFirstName(staffFirstName)) {
      setMessage("Enter your first name before submitting.");
      return;
    }
    const location = resolveSuggestionLocation(suggestion);
    if (!location) {
      setMessage("Select a room/location before creating this work order.");
      return;
    }

    const relatedAsset = resolveRelatedAsset(suggestion, location);
    const duplicate = possibleDuplicateFor(suggestion.issue, location, relatedAsset?.id ?? null);
    if (duplicate) {
      setMessage(`Possible duplicate detected: ${formatWorkOrder(duplicate.display_id, "existing work order")} — ${duplicate.issue || "similar active issue"}. Review the existing ticket before creating a new one.`);
      return;
    }

    const rows = [{
      location_id: location.id,
      asset_id: relatedAsset?.id ?? null,
      asset_name: relatedAsset?.name ?? suggestion.assetName,
      category: suggestion.category,
      issue: suggestion.issue,
      priority: suggestion.priority,
      notes: notes ? `Submitted individually from a split report. Original note: ${notes}` : "Submitted individually from a split report.",
    }];

    const activeDraft = drafts.find(draft => draft.id === activeDraftId) || (reviewDraft?.id === activeDraftId ? reviewDraft : null);
    const matchesDraftLocation = !activeDraft || activeDraft.location_id === location.id;
    if (!matchesDraftLocation && activeDraft.created_by !== cmpriSession?.user.id) {
      setMessage("Submit the split together to preserve the original reporter on each work order.");
      return;
    }
    const result = await submitWorkOrders(rows, { useDraft: matchesDraftLocation });
    if (result.error) {
      setMessage(result.error.message);
      return;
    }

    const remaining = batchCreateSuggestions.filter((item) => item.key !== suggestion.key);
    if (matchesDraftLocation || remaining.length === 0) await clearSubmittedDraft();
    if (result.photoUploadPending) {
      setBatchCreateSuggestions(remaining);
      setShowBatchCreateDialog(false);
      setCreateState("created");
      setMessage("The work order was created, but its photo upload is pending. Retry the photo upload to finish.");
      return;
    }
    if (remaining.length === 0) {
      await loadWorkOrders(Boolean(cmpriSession?.capabilities.includes("view_work_orders") || cmpriSession?.capabilities.includes("add_work_order_notes")));
      setShowBatchCreateDialog(false);
      setBatchCreateSuggestions([]);
      setCreateState("created");
      setMessage(isSubmitOnlyUser
        ? "Request submitted for Engineering verification."
        : "Work order created.");
      afterSuccessfulCreate(() => {
        resetWorkOrderForm();
        setBatchCreateSuggestions([]);
        setCreateState("idle");
        notifyCreateModal("cmpri-work-order-created", result.workOrders[0]?.display_id);
      }, 900);
      return;
    }

    if (remaining.length === 1) {
      returnSingleBatchSuggestionToForm(remaining[0]);
      setMessage(isSubmitOnlyUser
        ? "Request submitted for Engineering verification. One remaining issue has been returned to the form for review."
        : "Work order created. One remaining issue has been returned to the form for review.");
      return;
    }

    setBatchCreateSuggestions(remaining);
    setMessage(isSubmitOnlyUser
      ? "Request submitted for Engineering verification."
      : "Work order created.");
  }

  async function createBatchWorkOrders() {
    if (isFrontDeskUser && !validFirstName(staffFirstName)) {
      setMessage("Enter your first name before submitting.");
      return;
    }
    const location = locations.find((item) => item.id === locationId);
    if (!location || batchCreateSuggestions.length < 2) return;

    setCreatingBatchWorkOrders(true);
    setMessage("");
    if (batchCreateSuggestions.some(suggestion => !resolveSuggestionLocation(suggestion))) {
      setMessage("A proposed work order's room is unavailable. Review its location before submitting.");
      setCreatingBatchWorkOrders(false);
      return;
    }
    const rows = batchCreateSuggestions.map((suggestion) => {
      const rowLocation = resolveSuggestionLocation(suggestion)!;
      const relatedAsset = resolveRelatedAsset(suggestion, rowLocation);
      return {
        location_id: rowLocation.id,
        asset_id: relatedAsset?.id ?? null,
        asset_name: relatedAsset?.name ?? suggestion.assetName,
        category: suggestion.category,
        issue: suggestion.issue,
        priority: suggestion.priority,
        notes: notes ? `Submitted together from one report. Original note: ${notes}` : "Submitted together from one report.",
      };
    });

    const firstDuplicate = rows.find((row) => {
      const duplicate = possibleDuplicateFor(String(row.issue || ""), locations.find((item) => item.id === row.location_id) ?? location, typeof row.asset_id === "string" ? row.asset_id : null);
      return Boolean(duplicate);
    });
    if (firstDuplicate) {
      const duplicate = possibleDuplicateFor(String(firstDuplicate.issue || ""), locations.find((item) => item.id === firstDuplicate.location_id) ?? location, typeof firstDuplicate.asset_id === "string" ? firstDuplicate.asset_id : null);
      setMessage(`Possible duplicate detected: ${formatWorkOrder(duplicate?.display_id, "existing work order")} — ${duplicate?.issue || "similar active issue"}. Review the existing ticket before creating a new one.`);
      setCreatingBatchWorkOrders(false);
      return;
    }

    const result = await submitWorkOrders(rows);
    if (result.error) {
      setMessage(result.error.message);
      setCreatingBatchWorkOrders(false);
      return;
    }

    await clearSubmittedDraft();
    await loadWorkOrders(Boolean(cmpriSession?.capabilities.includes("view_work_orders") || cmpriSession?.capabilities.includes("add_work_order_notes")));
    setCreatingBatchWorkOrders(false);
    setShowBatchCreateDialog(false);
    setCreateState("created");
    if (result.photoUploadPending) {
      setBatchCreateSuggestions([]);
      setMessage("Work orders were created, but their photo upload is pending. Retry the photo upload to finish.");
      return;
    }
    setMessage(isSubmitOnlyUser
      ? `${rows.length} requests submitted for Engineering verification.`
      : `${rows.length} work orders created.`);

    afterSuccessfulCreate(() => {
      resetWorkOrderForm();
      setBatchCreateSuggestions([]);
      setCreateState("idle");
      notifyCreateModal("cmpri-work-order-created");
    }, 900);
  }

  async function submitWorkOrders(orders: Record<string, unknown> | Record<string, unknown>[], { useDraft = true } = {}): Promise<{
    error: { message: string } | null;
    workOrders: CreatedWorkOrder[];
    photoUploadPending: boolean;
  }> {
    if (creationRecoveryConflict || attachmentRecoveryConflict || acknowledgedCreation.current || creationSubmissionUncertain) return { error: { message: "Review the recovered work before submitting." }, workOrders: [], photoUploadPending: false };
    if (submittingRef.current) return { error: { message: "Submission is already in progress." }, workOrders: [], photoUploadPending: false };
    if (pendingPhotoUploads.length > 0) {
      return {
        error: { message: "Retry the pending photo upload before creating more work orders." },
        workOrders: [],
        photoUploadPending: true,
      };
    }
    submittingRef.current = true;
    const submissionScope = cmpriSession ? `${cmpriSession.hotelId}:${cmpriSession.user.id}` : "";
    persistCreationRecoveryRef.current();
    await persistAttachmentsRef.current();
    try {
      const session = await getValidSession();
      if (!session || session.user.id !== cmpriSession?.user.id || draftIdentityScope.current !== submissionScope || creationRecoveryStopped.current) {
        return { error: { message: "Sign in again before submitting." }, workOrders: [], photoUploadPending: false };
      }
      const response = await fetch("/api/work-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          orders: (Array.isArray(orders) ? orders : [orders]).map((order) =>
            frontDeskPriorityOnly
              ? { ...order, priority: frontDeskPriorityOverride }
              : order),
          staff_first_name: staffFirstName.trim(),
          ...(activeDraftId && useDraft ? { source_draft_id: activeDraftId, source_draft_revision: activeDraftRevision } : {}),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.ok !== true) {
        return {
          error: { message: result.error || "Unable to confirm work-order submission. Check the list before retrying." },
          workOrders: [],
          photoUploadPending: false,
        };
      }
      const workOrders = Array.isArray(result.work_orders) ? result.work_orders as CreatedWorkOrder[] : [];
      if (!workOrders.length || workOrders.some((order) => !order.id)) {
        return { error: { message: "Unable to confirm the saved ticket. Check the list before retrying." }, workOrders: [], photoUploadPending: false };
      }
      if (draftIdentityScope.current !== submissionScope || creationRecoveryStopped.current) return { error: { message: "The account changed during submission. Reopen this account to check the saved work orders." }, workOrders: [], photoUploadPending: false };
      attachmentPendingUploads.current = photos.flatMap(photo => workOrders.map(order => ({ id: order.id, display_id: order.display_id, photo })));
      acknowledgedCreation.current = { workOrders: workOrders.map(order => ({ id: order.id, displayId: order.display_id })),
        uploads: attachmentPendingUploads.current.map(item => ({ workOrderId: item.id, displayId: item.display_id, uploadId: item.photo.uploadId })) };
      // This text-only acknowledgement is durable even when the Blob transaction
      // cannot update its target metadata. A restart must never create again.
      persistCreationRecoveryRef.current();
      // Retain the acknowledged ticket IDs before the first upload. Restarting
      // can now retry the same attachments without creating another work order.
      await persistAttachmentsRef.current();
      confirmedCreationKey.current = currentDraftKey;
      if (!acknowledgedCreation.current) { try { if (cmpriSession) clearCreationRecovery(localStorage, { hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id }); } catch {} }
      submittedDisplayIdsRef.current = workOrders.map((order) => formatWorkOrder(order.display_id));
      let photoUploadPending = false;
      if (photos.length && workOrders.length) {
        for (let photoIndex = 0; photoIndex < photos.length; photoIndex += 1) {
          const selectedPhoto = photos[photoIndex];
          for (let workOrderIndex = 0; workOrderIndex < workOrders.length; workOrderIndex += 1) {
            const workOrder = workOrders[workOrderIndex];
            if (draftIdentityScope.current !== submissionScope || creationRecoveryStopped.current) return { error: null, workOrders, photoUploadPending: true };
            const upload = await uploadWorkOrderAttachment(workOrder.id, selectedPhoto.file, session.access_token, selectedPhoto.uploadId);
            if (upload.ok) {
              const previous: PendingPhotoUpload[] = attachmentPendingUploads.current!;
              const acknowledgement: CreationRecovery["created"] = acknowledgedCreation.current;
              const previousTargets: NonNullable<CreationRecovery["created"]>["uploads"] | undefined = acknowledgement?.uploads;
              attachmentPendingUploads.current = previous.filter(item => item.id !== workOrder.id || item.photo.uploadId !== selectedPhoto.uploadId);
              if (acknowledgement) acknowledgement.uploads = acknowledgement.uploads.filter(item => item.workOrderId !== workOrder.id || item.uploadId !== selectedPhoto.uploadId);
              if (!await persistAttachmentsRef.current()) {
                // Retrying this same upload ID is safe even after server success.
                // Keep it pending until the local acknowledgement also commits.
                attachmentPendingUploads.current = previous;
                if (acknowledgement && previousTargets) { acknowledgement.uploads = previousTargets; acknowledgedCreation.current = acknowledgement; }
                persistCreationRecoveryRef.current();
                setPendingPhotoUploads(previous);
                setPhotoUploadError("The upload was saved, but its device recovery could not be cleared. Keep this window open and retry to confirm cleanup.");
                photoUploadPending = true;
                break;
              }
            }
            if (!upload.ok) {
              const failedUploads = photos.slice(photoIndex).flatMap((remainingPhoto, remainingPhotoIndex) =>
                workOrders.slice(remainingPhotoIndex === 0 ? workOrderIndex : 0).map(({ id, display_id }) => ({
                  id,
                  display_id,
                  photo: remainingPhoto,
                })),
              );
              setPendingPhotoUploads(failedUploads);
              setPhotoUploadError(`Photo upload failed for ${formatWorkOrder(workOrder.display_id)}: ${upload.message}`);
              setCanReplacePhoto(upload.canReplace);
              setPhotoToReplaceUploadId(upload.canReplace ? selectedPhoto.uploadId : "");
              photoUploadPending = true;
              break;
            }
          }
          if (photoUploadPending) break;
        }
      }
      return {
        error: null,
        workOrders,
        photoUploadPending,
      };
    } catch {
      return {
        error: { message: "Submission could not be confirmed. Check the work-order list before retrying." },
        workOrders: [],
        photoUploadPending: false,
      };
    } finally {
      submittingRef.current = false;
    }
  }

  async function retryPendingPhotoUploads() {
    if (retryingPhotoUpload || pendingPhotoUploads.length === 0) return;
    let session;
    try {
      session = await getValidSession();
    } catch {
      setPhotoUploadError("Your sign-in could not be verified. Retry after reconnecting.");
      return;
    }
    if (!session) {
      setPhotoUploadError("Sign in again before retrying the photo upload.");
      return;
    }

    setRetryingPhotoUpload(true);
    try {
      const verified = await loadCmpriSession();
      if (verified.user.id !== cmpriSession?.user.id || verified.hotelId !== cmpriSession.hotelId || creationRecoveryStopped.current) throw new Error("The account changed. Your attachments are kept for their owner.");
      const pending = pendingPhotoUploads;
      const retryScope = draftIdentityScope.current;
      let failedUploads: typeof pending = [];
      for (let index = 0; index < pending.length; index += 1) {
        const workOrder = pending[index];
        if (creationRecoveryStopped.current || draftIdentityScope.current !== retryScope) return;
        const upload = await uploadWorkOrderAttachment(workOrder.id, workOrder.photo.file, session.access_token, workOrder.photo.uploadId);
        if (upload.ok) {
          const previous: PendingPhotoUpload[] = attachmentPendingUploads.current || pending;
          const acknowledgement: CreationRecovery["created"] = acknowledgedCreation.current;
          const previousTargets: NonNullable<CreationRecovery["created"]>["uploads"] | undefined = acknowledgement?.uploads;
          attachmentPendingUploads.current = previous.filter(item => item.id !== workOrder.id || item.photo.uploadId !== workOrder.photo.uploadId);
          if (acknowledgement) acknowledgement.uploads = acknowledgement.uploads.filter(item => item.workOrderId !== workOrder.id || item.uploadId !== workOrder.photo.uploadId);
          if (!await persistAttachmentsRef.current()) {
            attachmentPendingUploads.current = previous;
            if (acknowledgement && previousTargets) { acknowledgement.uploads = previousTargets; acknowledgedCreation.current = acknowledgement; }
            persistCreationRecoveryRef.current();
            failedUploads = pending.slice(index);
            setPhotoUploadError("The upload was saved, but its device recovery could not be cleared. Keep this window open and retry to confirm cleanup.");
            break;
          }
        }
        if (!upload.ok) {
          failedUploads = pending.slice(index);
          setPhotoUploadError(`Photo upload failed for ${formatWorkOrder(workOrder.display_id)}: ${upload.message}`);
          setCanReplacePhoto(upload.canReplace);
          setPhotoToReplaceUploadId(upload.canReplace ? workOrder.photo.uploadId : "");
          break;
        }
      }
      setPendingPhotoUploads(failedUploads);
      if (failedUploads.length === 0) {
        setPhotoUploadError("");
        setCanReplacePhoto(false);
        setMessage("Photo upload completed successfully.");
        setBatchCreateSuggestions([]);
        afterSuccessfulCreate(() => {
          if (notifyCreateModal("cmpri-work-order-created", pending[0]?.display_id)) return;
          resetWorkOrderForm(true);
          setCreateState("idle");
        }, 900);
      }
    } catch (error) { setPhotoUploadError(error instanceof Error ? error.message : "Photo uploads could not be retried. Your files are kept.");
    } finally {
      setRetryingPhotoUpload(false);
    }
  }

  function chooseReplacementPhoto() {
    if (!canReplacePhoto || !photoToReplaceUploadId) return;
    photoFileInputRef.current?.click();
  }

  async function continueWithoutPhoto() {
    if (!canReplacePhoto || retryingPhotoUpload || pendingPhotoUploads.length === 0) return;
    const skippedUploads = pendingPhotoUploads;
    if (!await discardCreationAttachmentStorage()) return;
    attachmentPendingUploads.current = [];
    void persistAttachmentsRef.current();
    setPendingPhotoUploads([]);
    photoPreviewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    photoPreviewUrlsRef.current.clear();
    setPhotos([]);
    setPhotoUploadError("");
    setCanReplacePhoto(false);
    setPhotoToReplaceUploadId("");
    setBatchCreateSuggestions([]);
    if (photoFileInputRef.current) photoFileInputRef.current.value = "";
    if (photoCameraInputRef.current) photoCameraInputRef.current.value = "";
    setMessage(skippedUploads.length === 1
      ? "Photo upload was skipped. The created work order remains saved."
      : `Photo upload was skipped. The ${skippedUploads.length} created work orders remain saved.`);
    afterSuccessfulCreate(() => {
      if (notifyCreateModal("cmpri-work-order-created", skippedUploads[0]?.display_id)) return;
      resetWorkOrderForm(true);
      setCreateState("idle");
    }, 900);
  }

  async function createWorkOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || loading || createState !== "idle") return;
    if (draftSaveInFlight.current) { setMessage("Wait for the draft save to finish before submitting."); return; }
    if (pendingDraftSave.current || (unconfirmedCreationId && !activeDraftId)) {
      setMessage("First retry the unconfirmed draft save. Your text is still here, and the earlier save may have succeeded.");
      return;
    }
    if (isFrontDeskUser && !validFirstName(staffFirstName)) {
      setMessage("Enter your first name before submitting.");
      return;
    }

    setLoading(true);
    setCreateState("creating");
    setMessage("");

    const location = locations.find((item) => item.id === locationId);
    if (!location) {
      setMessage("Please select a room or location.");
      setLoading(false);
      setCreateState("idle");
      return;
    }

    const issueWithLocationRemoved = cleanIssueLocationPrefix(issue, locations, location).issue;
    const separated = separateIssueFromReporterNotes(issueWithLocationRemoved);
    const normalizedIssue = cleanIssueLocationPrefix(separated.issue, locations, location).issue;
    const submittedNotes = [notes.trim(), separated.reporterNotes].filter(Boolean).join("\n");
    if (!normalizedIssue.trim()) {
      setMessage("Reported Issue is required.");
      setLoading(false);
      setCreateState("idle");
      return;
    }
    if (normalizedIssue !== issue) setIssue(normalizedIssue);
    if (submittedNotes !== notes) setNotes(submittedNotes);

    const duplicate = possibleDuplicateFor(normalizedIssue, location, assetId || null);
    if (duplicate) {
      setMessage(`Possible duplicate detected: ${formatWorkOrder(duplicate.display_id, "existing work order")} — ${duplicate.issue || "similar active issue"}. Review the existing ticket before creating a new one.`);
      setLoading(false);
      setCreateState("idle");
      return;
    }

    const multipleCreateIssues = detectMultipleCreateIssues(normalizedIssue, locations, location);
    if (multipleCreateIssues.length >= 2) {
      setBatchCreateSuggestions(multipleCreateIssues);
      setShowBatchCreateDialog(true);
      setLoading(false);
      setCreateState("idle");
      return;
    }

    const asset = assets.find((item) => item.id === assetId);
    const result = await submitWorkOrders({
      location_id: location.id,
      asset_id: asset?.id ?? null,
      asset_name: asset?.name ?? "",
      category,
      issue: normalizedIssue,
      priority,
      notes: submittedNotes,
    });

    if (result.error) {
      setMessage(result.error.message);
      setLoading(false);
      setCreateState("idle");
      return;
    }

    const displayId = formatWorkOrder(result.workOrders[0]?.display_id);
    await clearSubmittedDraft();
    await loadWorkOrders(Boolean(cmpriSession?.capabilities.includes("view_work_orders") || cmpriSession?.capabilities.includes("add_work_order_notes")));

    if (result.photoUploadPending) {
      setMessage(`Work order ${displayId} created. Its photo upload failed; retry the photo upload to finish.`);
      setLoading(false);
      setCreateState("created");
      return;
    }

    if (relatedIssueSuggestions.length > 0) {
      setMainWorkOrderCreated(true);
      setMessage(isSubmitOnlyUser
        ? `Request ${displayId} submitted for Engineering verification. Review the additional issues detected in the notes.`
        : `Work order ${displayId} created. Review the additional issues detected in the technician notes.`);
      setShowRelatedWorkOrderDialog(true);
      setLoading(false);
      return;
    }

    setMessage(isSubmitOnlyUser
      ? `Request ${displayId} submitted for Engineering verification.`
      : `Work order ${displayId} created.`);
    setLoading(false);
    setCreateState("created");

    afterSuccessfulCreate(() => {
      if (notifyCreateModal("cmpri-work-order-created", displayId)) return;
      resetWorkOrderForm();
      setCreateState("idle");
    }, 1000);
  }




  const locationOptions = useMemo(() => {
    return [...locations]
      .sort((a, b) => {
        const sectionA = cmpriLocationSection(a);
        const sectionB = cmpriLocationSection(b);
        const sectionDiff =
          (CMPRI_LOCATION_SECTION_ORDER[sectionA] ?? 999) -
          (CMPRI_LOCATION_SECTION_ORDER[sectionB] ?? 999);
        if (sectionDiff !== 0) return sectionDiff;

        if (sectionA === "Guest Rooms") {
          return cmpriNaturalNumber(a.room_number || a.name) - cmpriNaturalNumber(b.room_number || b.name);
        }

        if (sectionA === "Electrical Closets") {
          const floorDiff = cmpriNaturalNumber(a.name) - cmpriNaturalNumber(b.name);
          if (floorDiff !== 0) return floorDiff;
          return a.name.localeCompare(b.name, undefined, { numeric: true });
        }

        const preferredDiff = cmpriLocationWithinSectionRank(a) - cmpriLocationWithinSectionRank(b);
        if (preferredDiff !== 0) return preferredDiff;
        return a.name.localeCompare(b.name, undefined, { numeric: true });
      })
      .map((location) => {
        const badge = roomStatusBadge(location.room_status);
        return {
        value: location.id,
        label: location.name,
        group: tx(cmpriLocationSection(location)),
        badge: badge ? { ...badge, label: tx(badge.label) } : undefined,
        keywords: [
          location.room_number ?? "",
          location.area ?? "",
          location.location_type ?? "",
          location.room_status ?? "",
        ],
        };
      });
  }, [locations, tx]);
  const createHasUnsavedChanges = Boolean(
    issue.trim() || locationId || notes.trim() || assetId || staffFirstName.trim() || photos.length > 0
  );
  useEffect(() => {
    if (!createHasUnsavedChanges || !locationId || !issue.trim() || loading || draftBusy || createState !== "idle" || mainWorkOrderCreated || pendingPhotoUploads.length) return;
    if (activeDraftId && !pendingDraftSave.current && currentDraftKey === lastSavedDraftKey) return;
    let cancelled = false;
    let timeout: number | undefined;
    draftIdleReceipt.current = "";
    // Obtain a server timestamp bound to these exact fields. No draft is made here.
    void (async () => {
      try {
        const session = await getValidSession();
        if (cancelled || !session?.access_token) return;
        const response = await fetch("/api/work-orders/drafts", {
          method: "PUT",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify(draftFields),
        });
        const result = await response.json();
        if (cancelled) return;
        if (!response.ok || typeof result.inactivity_receipt !== "string") {
          setMessage("The draft inactivity timer could not start. Your text is still here; edit the form to retry or submit the work order.");
          return;
        }
        draftIdleReceipt.current = result.inactivity_receipt;
        timeout = window.setTimeout(() => { if (!cancelled) void saveDraft(); }, 30 * 60 * 1000);
      } catch {
        if (!cancelled) setMessage("The draft inactivity timer could not start. Your text is still here; reconnect and edit the form to retry.");
      }
    })();
    return () => { cancelled = true; draftIdleReceipt.current = ""; window.clearTimeout(timeout); };
    // saveDraft is intentionally omitted: the form values above reset this timer on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createHasUnsavedChanges, locationId, issue, notes, assetId, category, priority, staffFirstName, photos, loading, draftBusy, activeDraftId, currentDraftKey, lastSavedDraftKey, cmpriSession?.user.id, createState, mainWorkOrderCreated, pendingPhotoUploads.length]);
  const isSpanish = formLanguage === "es";
  const categoryLabelEs: Record<string, string> = Object.fromEntries([
    "General", "HVAC", "Plumbing", "Electrical", "Appliances", "Doors/Locks", "Pool/Spa",
    "Laundry", "Public Area", "Safety", "TV / AV", "Furniture",
  ].map(value => [value, tx(value)]));

  const createAssetOptions = [
    ...availableAssets.map((asset) => ({
      value: asset.id,
      label: `${equipmentOptionLabel(asset)}${asset.location_id === null ? tx(" (Template - no room assignment)") : asset.location_id !== locationId ? ` — ${locations.find(location => location.id === asset.location_id)?.name || tx("Common area")}` : ""}`,
      group: asset.location_id !== locationId ? cmpriLocationSection(locations.find(location => location.id === asset.location_id) || selectedLocation!) : undefined,
      keywords: [
        asset.asset_type,
        asset.manufacturer ?? "",
        asset.model_number ?? "",
        asset.asset_tag ?? "",
        asset.binder_tag ?? "",
      ],
    })),
    { value: "", label: tx("No specific asset / equipment", "Sin equipo específico") },
  ];

  const detectedCreateIssues = issue.trim() ? detectMultipleCreateIssues(issue, locations, selectedLocation) : [];
  const activeDraft = drafts.find((draft) => draft.id === activeDraftId) || (reviewDraft?.id === activeDraftId ? reviewDraft : null);
  const approvingDraft = Boolean(activeDraft && activeDraft.created_by !== cmpriSession?.user.id);

  const trustedTroubleshootingKnowledge = troubleshootingKnowledge?.source?.verified === true && troubleshootingKnowledge.source.source_kind === 'asset-upload'
    && troubleshootingKnowledge.source.storage_path && troubleshootingKnowledge.source.registered_file_id && /^[a-f0-9]{64}$/i.test(troubleshootingKnowledge.source.sha256 || '')
    && selectedCreateAsset ? troubleshootingKnowledge : null;
  const trustedSources = trustedTroubleshootingKnowledge?.sources?.length ? trustedTroubleshootingKnowledge.sources : trustedTroubleshootingKnowledge?.source ? [trustedTroubleshootingKnowledge.source] : [];
  const troubleshootingEvidence = `${issue} ${notes}`;
  const matchingTroubleshootingRules = guideRulesForIssue(trustedTroubleshootingKnowledge, troubleshootingEvidence);
  const matchingTroubleshootingSteps = matchingTroubleshootingRules.flatMap((rule) => rule.steps);
  const troubleshootingSteps = Array.from(new Set(matchingTroubleshootingSteps))
    .filter((step) => !troubleshootingStepAlreadyDone(step, notes));
  const troubleshootingMediaContext = JSON.stringify([troubleshootingUserId, troubleshootingAssetKey, issue, notes,
    trustedTroubleshootingKnowledge?.source?.storage_path, trustedTroubleshootingKnowledge?.source?.sha256,
    trustedTroubleshootingKnowledge?.source?.registered_file_id, trustedTroubleshootingKnowledge?.source?.registered_updated_at,
    trustedTroubleshootingKnowledge?.step_media]);


  return (
    <main className="min-h-[100svh] bg-slate-950 p-1 text-white">
      {activeDraftId && <p role="status" className="mb-2 font-semibold text-amber-200">{tx("Draft — awaiting approval")}</p>}
      <div data-work-order-form-layout className="mx-auto w-full max-w-none lg:w-[66vw]">
        {creationRecoveryConflict && <section role="status" className="mb-2 rounded-lg border border-amber-600 p-3 text-sm text-amber-100">
          <p className="font-semibold">{tx("Recovered Work Needs Review")}</p>
          <p className="mt-1 text-xs">{tx("A saved draft changed, another draft was requested, or this form already has edits. Your recovered text has been kept separately.")}</p>
          <details className="mt-2 text-xs"><summary className="cursor-pointer">{tx("Recovered Text")}</summary><p className="mt-2 whitespace-pre-wrap break-words">{creationRecoveryConflict.fields.issue}</p><p className="mt-1 whitespace-pre-wrap break-words">{creationRecoveryConflict.fields.notes}</p></details>
          <div className="mt-2 flex flex-wrap gap-3 text-xs">
            <button type="button" className="underline" onClick={() => {
              if (!window.confirm(tx("Replace this form with the recovered text? A changed saved draft still requires comparison before its next save."))) return;
              restoreLocalCreation(creationRecoveryConflict);
            }}>{tx("Restore Recovered Form")}</button>
            <button type="button" className="underline" onClick={async () => {
              if (!cmpriSession || !window.confirm(tx("Discard the recovered text and attachments from this device and keep the form shown here?"))) return;
              try {
                await clearAttachmentDraft({ hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id, editorId: "create" });
                if (draftIdentityScope.current !== creationScope || creationRecoveryStopped.current) return;
                if (!clearCreationRecovery(localStorage, { hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id })) throw new Error("The recovered text could not be discarded. Keep this window open.");
                attachmentDiscarded.current = true;
                setAttachmentRecoveryReady(creationScope); setCreationRecoveryConflict(null);
              } catch (error) { setPhotoUploadError(error instanceof Error ? error.message : "Recovered attachments could not be discarded. Your work is still here."); }
            }}>{tx("Discard Recovered Copy")}</button>
          </div>
        </section>}
        {attachmentRecoveryFailed && <section role="alert" className="mb-2 rounded-lg border border-amber-600 p-3 text-xs text-amber-100">
          <p>{tx("Saved attachment recovery could not be read. Your previous files have been kept separately.")}</p>
          <button type="button" className="mt-2 underline" onClick={() => { if (cmpriSession) void restoreCreationAttachments(readCreationRecovery(localStorage, { hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id })); }}>{tx("Retry Attachment Recovery")}</button>
        </section>}
        {attachmentRecoveryConflict && <section role="alert" className="mb-2 rounded-lg border border-amber-600 p-3 text-xs text-amber-100">
          <p>{tx("Recovered attachments belong to an earlier draft revision. Compare their names before attaching them to this form.")}</p>
          <p className="mt-1">{attachmentRecoveryConflict.files.map(item => item.file.name).join(", ")}</p>
          <button type="button" className="mt-2 underline" onClick={() => applyCreationAttachments(attachmentRecoveryConflict)}>{tx("Use Recovered Attachments")}</button>
          <button type="button" className="ml-3 underline" onClick={() => {
            if (!cmpriSession || !window.confirm(tx("Discard the recovered attachments from this device?"))) return;
            void clearAttachmentDraft({ hotelId: cmpriSession.hotelId, userId: cmpriSession.user.id, editorId: "create" }).then(() => { if (draftIdentityScope.current === creationScope && !creationRecoveryStopped.current) setAttachmentRecoveryConflict(null); }, error => setPhotoUploadError(error instanceof Error ? error.message : "Attachments could not be discarded."));
          }}>{tx("Discard Recovered Attachments")}</button>
        </section>}
        {creationSubmissionUncertain && <section role="alert" className="mb-2 rounded-lg border border-amber-600 p-3 text-xs text-amber-100">
          <p>{tx("A submission was in progress when this form closed. Check the work-order list before submitting again.")}</p>
          <button type="button" className="mt-2 underline" onClick={() => { if (window.confirm(tx("Have you checked the work-order list and confirmed this work was not submitted?"))) setCreationSubmissionUncertain(false); }}>{tx("I Checked The List; Keep Editing")}</button>
        </section>}
        {drafts.length > 0 && (
          <section className="mb-2 rounded-xl border border-slate-800 bg-slate-900 p-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-white">{tx("Saved Drafts")}</h2>
                <p className="text-xs text-slate-400">{tx("Your saved drafts. Authorized draft review is available from the Engineering dashboard.")}</p>
              </div>
              <span className="rounded-full border border-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-300">{drafts.length}</span>
            </div>
            <div className="mt-3 max-h-56 space-y-2 overflow-y-auto pr-1">
              {drafts.map((draft) => {
                const ownDraft = draft.created_by === cmpriSession?.user.id;
                const canEditDraft = ownDraft || Boolean(draft.can_edit);
                const active = activeDraftId === draft.id;
                return (
                  <div key={draft.id} className={`rounded-xl border p-3 ${active ? "border-sky-500 bg-sky-950/25" : "border-slate-800 bg-slate-950/55"}`}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-slate-100">{draft.room || tx("Room / Location")} · {draft.issue}</p>
                        <p className="mt-1 text-xs text-slate-500">{ownDraft ? tx("Your draft") : tx("Created by {value1}{value2}", { value1: draft.creator_name || tx("another employee"), value2: draft.creator_display_role ? ` · ${tx(draft.creator_display_role)}` : "" })}{draft.updated_at ? tx(" · Updated {value1}", { value1: new Date(draft.updated_at).toLocaleString(locale, timeFormatOptions(timeFormat)) }) : ""}</p>
                      </div>
                      <div className="flex shrink-0 gap-2">
                        {canEditDraft
                          ? <button type="button" disabled={draftBusy} onClick={() => restoreDraft(draft)} className="rounded-lg border border-sky-600/60 px-3 py-1.5 text-xs font-bold text-sky-200 hover:bg-sky-950/60 disabled:opacity-50">{ownDraft ? tx("Load") : tx("Review / Edit")}</button>
                          : <span className="px-3 py-1.5 text-xs font-semibold text-slate-500">{tx("Read-only")}</span>}
                        {draft.can_delete && <button type="button" disabled={draftBusy} onClick={() => void deleteDraft(draft)} className="rounded-lg border border-slate-600 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-800 disabled:opacity-50">{tx("Discard")}</button>}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <div>
          <form
            onSubmit={createWorkOrder}
            className="mx-auto w-full space-y-1 rounded-xl border border-slate-800 bg-slate-900 p-2"
          >
            <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-gradient-to-r from-slate-900 to-slate-950 px-3 py-2 md:static">
              {cmpriSession && !embedded && (
                <div className="mr-auto flex min-w-0 flex-col items-start leading-tight">
                  <p className="text-[14pt] font-bold leading-none tracking-tight"><span className="text-amber-300">{tx("CMPRI")}</span>{" "}<span className="text-amber-300">{tx("Engineering")}</span></p>
                  <AccountSummary user={cmpriSession.user} />
                  {isSubmitOnlyUser && !isFrontDeskUser && <ModalNavigationButton href="/profile" className="mt-1 rounded-lg border border-slate-700 px-2 py-1 text-xs font-semibold text-slate-200 hover:bg-slate-800">{tx("Manage Profile", "Administrar perfil")}</ModalNavigationButton>}
                </div>
              )}
              {cmpriSession && embedded && isSubmitOnlyUser && !isFrontDeskUser && <ModalNavigationButton href="/profile" className="mr-auto rounded-lg border border-slate-700 px-2 py-1 text-xs font-semibold text-slate-200 hover:bg-slate-800">{tx("Manage Profile", "Administrar perfil")}</ModalNavigationButton>}


              {cmpriSession && !embedded && <><PoolStatus controlOnly/></>}
              <div data-preview-create-actions className="flex flex-wrap items-center justify-end gap-1">
                <WorkOrderMediaControl uploadInputRef={photoFileInputRef} disabled={(pendingPhotoUploads.length > 0 && !canReplacePhoto) || retryingPhotoUpload || loading || Boolean(attachmentRecoveryConflict) || attachmentRecoveryFailed || attachmentRecoveryReady !== creationScope} onSelect={files=>acceptSelectedPhotos(files)} />
                <button type="button" onClick={requestCancelCreateForm} disabled={loading || draftBusy || retryingPhotoUpload} className="min-h-10 rounded-lg border border-slate-600 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-60">{tx("Cancel", "Cancelar")}</button>
                <button type="submit" disabled={loading || draftBusy || loadingLocations || loadingAssets || creationRecoveryReady !== creationScope || attachmentRecoveryReady !== creationScope || Boolean(creationRecoveryConflict) || Boolean(attachmentRecoveryConflict) || attachmentRecoveryFailed || creationSubmissionUncertain || createState === "created"} className={`min-h-10 rounded-full border px-3 py-2 text-xs font-bold transition-colors disabled:opacity-80 ${createState === "created" ? "border-emerald-500 bg-emerald-600 text-white" : createState === "creating" ? "border-sky-900 bg-sky-950/70 text-sky-200" : "border-sky-500 bg-sky-700 text-white hover:bg-sky-600"}`}>
                  {createState === "creating" ? tx("Submitting...", "Enviando...") : createState === "created" ? tx("Submitted", "Enviado") : approvingDraft ? tx("Approve & Submit Draft", "Aprobar y enviar borrador") : isSubmitOnlyUser ? tx("Submit Request", "Enviar solicitud") : tx("Create Work Order", "Crear orden")}
                </button>
              </div>
            </div>

            {!isSubmitOnlyUser && <p className="text-xs text-slate-400">{tx("Saved drafts keep text on the server. Selected attachments stay on this device until uploaded or discarded. Autosave runs after 30 minutes of inactivity once a location and issue are entered.", "Los borradores guardan texto en el servidor. Los archivos seleccionados se conservan en este dispositivo hasta cargarlos o descartarlos. El guardado automático ocurre tras 30 minutos de inactividad cuando hay ubicación y problema.")}</p>}
            {pendingDraftSave.current && <button type="button" disabled={draftBusy} className="text-xs text-amber-300 underline" onClick={() => {
              if (!window.confirm(tx("Stop retrying this save? It may have succeeded. Your current text will stay here. Check Saved Drafts before creating another to avoid a duplicate."))) return;
              pendingDraftSave.current = null;
              setMessage("Retry stopped. Your text is still here. Check Saved Drafts and compare before continuing.");
            }}>{tx("Stop retrying and check saved drafts", "Detener reintentos y revisar borradores")}</button>}
            {unconfirmedCreationId && !pendingDraftSave.current && <div role="status" className="rounded-lg border border-amber-600 p-2 text-xs text-amber-200">
              <p>{tx("A previous draft save was not confirmed. Check Saved Drafts and load the matching draft before starting another one.", "No se confirmó un guardado anterior. Revisa los borradores y carga el correspondiente antes de crear otro.")}</p>
              <button type="button" className="mr-3 mt-2 underline" onClick={() => void loadDrafts()}>{tx("Refresh saved drafts", "Actualizar borradores")}</button>
              <button type="button" className="mt-2 underline" onClick={() => {
                if (!window.confirm(tx("Clear this reminder? If the previous save succeeded, creating another draft can make a duplicate."))) return;
                try { sessionStorage.removeItem(`cmpri:unconfirmed-draft:${draftIdentityScope.current}`); } catch {}
                setUnconfirmedCreationId("");
              }}>{tx("Clear reminder and start another draft", "Borrar aviso y crear otro borrador")}</button>
            </div>}
            {(photos.length > 0 || photoUploadError) && <div className="space-y-2">
              {photos.length > 0 && <div className="flex flex-wrap gap-2" aria-label={tx("Selected photo previews")}>{photos.map((photo) => <WorkOrderPhotoPreview key={photo.uploadId} photo={photo} removeLabel={tx("Remove selected photo", "Quitar foto seleccionada")} onRemove={!loading && createState === "idle" && !mainWorkOrderCreated && !retryingPhotoUpload && pendingPhotoUploads.length === 0 ? () => removeSelectedPhoto(photo.uploadId) : undefined} />)}</div>}
              {photoUploadError && <div className="flex min-w-0 flex-wrap items-center gap-2 text-[11px]"><span role="alert" className="text-amber-300">{tx(photoUploadError)}</span>{canReplacePhoto && pendingPhotoUploads.length > 0 && <><button type="button" onClick={chooseReplacementPhoto} className="rounded border border-amber-500/70 px-2 py-1 font-semibold text-amber-200 hover:bg-amber-950/40">{tx("Choose a different photo")}</button><button type="button" onClick={continueWithoutPhoto} disabled={retryingPhotoUpload} className="rounded border border-slate-500/70 px-2 py-1 font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-60">{tx("Continue without photo")}</button></>}{pendingPhotoUploads.length > 0 && !canReplacePhoto && <button type="button" onClick={() => void retryPendingPhotoUploads()} disabled={retryingPhotoUpload} className="rounded border border-amber-500/70 px-2 py-1 font-semibold text-amber-200 hover:bg-amber-950/40 disabled:opacity-60">{retryingPhotoUpload ? tx("Retrying photo upload...") : tx("Retry photo upload")}</button>}</div>}
            </div>}

            {isFrontDeskUser && <label className="block">
              <span className="mb-1 block text-sm font-medium"> {tx("Your first name", "Tu nombre")} <span className="text-red-300">*</span></span>
              <input required maxLength={80} type="text" inputMode="text" name="staff-first-name" autoComplete="off" autoCorrect="off" autoCapitalize="words" spellCheck={false} data-lpignore="true" data-1p-ignore="true" data-form-type="other" value={staffFirstName} onChange={event => setStaffFirstName(event.target.value)} placeholder={tx("First name", "Nombre")} disabled={loading || creatingBatchWorkOrders || creatingRelatedWorkOrders} className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-white outline-none focus:border-amber-400" />
              <span className="mt-1 block text-xs text-slate-400"> {tx("Required for each report submitted through the shared front-desk account.", "Obligatorio para cada reporte enviado desde la cuenta compartida de recepción")} </span>
            </label>}

            <label className="block">
              <span className="mb-1 block text-sm font-medium"> {tx("Room / Location", "Habitación / Ubicación")} </span>
              <SearchableSelect
                required
                value={locationId}
                onChange={(value) => handleLocationChange(value)}
                disabled={loadingLocations}
                placeholder={loadingLocations ? tx("Loading locations...", "Cargando ubicaciones...") : tx("Room / Location", "Habitación / Ubicación")}
                options={locationOptions}
                topSuggestions={2}
              />
              {selectedLocation && (selectedLocationStatus ? (
                <span className={`mt-1 inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${selectedLocationStatus.className}`}>
                  {tx("Room condition:")}{" "}{tx(selectedLocationStatus.label)}
                </span>
              ) : <span className="mt-1 block text-xs text-slate-500">{tx("Room status not reported today.")}</span>)}
            </label>

            <label className="block">
              <span className="mb-1 block text-sm font-medium"> {tx("Issue", "Problema")} </span>
              <textarea
                required
                value={issue}
                disabled={loading}
                onChange={(event) => handleIssueChange(event.target.value)}
                rows={2}
                placeholder={tx("Example: 316 not cooling", "Ejemplo: 316 no enfría")}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm outline-none focus:border-amber-400"
              />
              {detectedCreateIssues.length >= 2 && (
                <div className="mt-2 rounded-lg border border-amber-500/40 bg-amber-950/25 px-3 py-2">
                  <p className="text-sm font-bold text-amber-200">{tx("This report will create")}{" "}{detectedCreateIssues.length} {tx("work orders.")}</p>
                  <p className="mt-1 text-xs text-amber-100/70">{detectedCreateIssues.map((item) => item.category).join(" · ")}</p>
                </div>
              )}
            </label>

            <WorkOrderAiDictation key={`dictation:${cmpriSession?.user.id}:${aiFormVersion}`} t={tx} userId={cmpriSession?.user.id} disabled={loading}
              onTranscript={text => handleIssueChange([issue.trim(), text].filter(Boolean).join(" "))} />

            <div className="grid gap-2 md:grid-cols-3">
              <label className="block md:col-span-1">
                <span className="mb-1 block text-sm font-medium"> {tx("Asset / Equipment", "Equipo / Activo")} </span>
                {assetRefreshError && <p role="alert" className="mb-2 text-xs text-amber-200">{assetRefreshError} <button type="button" onClick={() => void loadAssets()} className="underline">{tx("Retry equipment list")}</button></p>}
                {locationId && issue.trim() && !assetId && <p role="status" className="mb-2 text-xs text-amber-200">{tx("No confirmed equipment match for this location. You can submit; Engineering will verify the equipment.", "No hay equipo confirmado para esta ubicación. Puedes enviar; Ingeniería verificará el equipo.")}</p>}
                {!canSetEngineeringFields ? (
                  <output className="block w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200">
                    {!locationId
                      ? tx("Select location first", "Selecciona la ubicación primero")
                      : createAssetOptions.find((option) => option.value === assetId)?.label
                        ?? tx("No specific asset / equipment", "Sin equipo específico")}
                  </output>
                ) : (
                  <SearchableSelect
                    value={assetId}
                    onChange={handleAssetChange}
                    disabled={!locationId || loadingAssets}
                    placeholder={!locationId ? tx("Select location first", "Selecciona la ubicación primero") : tx("Asset / Equipment", "Equipo / Activo")}
                    options={createAssetOptions}
                    topSuggestions={3}
                    showSuggestionsOnOpen={false}
                    expandOnOpen
                  />
                )}
              </label>

              <label className="block">
                <span className="mb-1 block text-sm font-medium"> {tx("Category", "Categoría")} </span>
                {!canSetEngineeringFields ? (
                  <output className="block w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200">
                    {isSpanish ? (categoryLabelEs[category] || category) : category}
                  </output>
                ) : (
                  <SearchableSelect
                    value={category}
                    onChange={(value) => { setManualCategory(true); setCategory(value); }}
                    placeholder={tx("Category", "Categoría")}
                    topSuggestions={2}
                    options={categoryOptions(category).map((option) => ({ ...option, label: isSpanish ? (categoryLabelEs[option.value] || option.label) : option.label }))}
                  />
                )}
                {!canSetEngineeringFields && <p className="mt-2 text-xs font-semibold text-emerald-400"> {tx("System best guess · Engineering verifies after submission", "Mejor estimación del sistema · Ingeniería verifica después del envío")} </p>}
              </label>

              <label className="block">
                <span className="mb-1 block text-sm font-medium"> {tx("Priority", "Prioridad")} </span>
                {!canChoosePriority ? (
                  <output className="block w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200">
                    {isSpanish ? ({ Urgent: "Urgente", High: "Alta", Medium: "Media", Low: "Baja" } as Record<string, string>)[priority] : priority}
                  </output>
                ) : (
                  <SearchableSelect
                    value={priority}
                    onChange={(value) => { setManualPriority(true); setPriority(value); }}
                    placeholder={tx("Priority", "Prioridad")}
                    topSuggestions={2}
                    options={['Urgent','High','Medium','Low'].map((value) => ({ value, label: isSpanish ? ({ Urgent: 'Urgente', High: 'Alta', Medium: 'Media', Low: 'Baja' } as Record<string,string>)[value] : value }))}
                  />
                )}
                {!canChoosePriority && <p className="mt-2 text-xs font-semibold text-emerald-400"> {tx("System best guess · locked for submit-only roles", "Mejor estimación del sistema · bloqueado para funciones de solo envío")} </p>}
              </label>
            </div>

            <label className="block">
              <span className="mb-1 block text-sm font-medium"> {tx("Notes / Actions Taken", "Notas / Acciones realizadas")} </span>
              <textarea
                value={notes}
                disabled={loading}
                onChange={(event) => handleNotesChange(event.target.value)}
                rows={3}
                placeholder={tx("Optional: findings, diagnostic codes, readings, tests, or work already performed", "Opcional: hallazgos, códigos de diagnóstico, lecturas, pruebas o trabajo ya realizado")}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm outline-none focus:border-amber-400"
              />
            </label>

            {canChoosePriority && <WorkOrderAiPriority key={`priority:${cmpriSession?.user.id}:${aiFormVersion}`} t={tx} language={isSpanish ? "es" : "en"} userId={cmpriSession?.user.id}
              issue={issue} priority={priority} disabled={loading} onApply={value => { setManualPriority(true); setPriority(value); }} />}
            {canViewTroubleshootingGuide && <WorkOrderAiGuide key={`guide:${cmpriSession?.user.id}:${aiFormVersion}:${assetId}`} t={tx} language={isSpanish ? "es" : "en"}
              userId={cmpriSession?.user.id} issue={issue} equipment={selectedCreateAsset?.name} stem="work-order" disabled={loading} />}

            {canViewTroubleshootingGuide && (
              <section aria-label={tx("Troubleshooting Guide")} className="rounded-xl border border-amber-500/30 bg-slate-950/70 p-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-bold text-amber-300">{tx("Suggested Troubleshooting")}</h2>
                    <p className="mt-1 text-xs text-slate-400">{tx("Only instructions from this equipment's approved uploaded document are shown. No AI-generated instructions.")}</p>
                  </div>
                  {troubleshootingLoading && <span className="text-xs text-slate-400">{tx("Loading equipment guidance...")}</span>}
                </div>
                {selectedCreateAsset && trustedTroubleshootingKnowledge?.source?.title && (
                  <ul className="mt-2 text-xs text-slate-300">{trustedSources.map(source => <li key={source.registered_file_id}>{tx("Source:")}{" "}<a href={source.file_url || source.pdf_url} target="_blank" rel="noreferrer" className="font-semibold text-sky-300 underline">{source.source_file_name || source.title}</a></li>)}</ul>
                )}
                {selectedCreateAsset && troubleshootingKnowledge?.source?.title && !trustedTroubleshootingKnowledge && (
                  <p className="mt-3 rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-400">{tx("Equipment reference available; its extracted guidance is hidden until Engineering verifies the documentation.")}</p>
                )}
                {!selectedCreateAsset && <p className="mt-3 text-xs text-slate-400">{tx("Select equipment to check for an exact verified manual match.")}</p>}
                {troubleshootingError && <p role="status" className="mt-3 text-xs text-amber-200">{troubleshootingError}</p>}
                {trustedTroubleshootingKnowledge && troubleshootingReason && <p role="status" className="mt-2 text-xs text-amber-200">{troubleshootingReason}</p>}
                {troubleshootingSteps.length > 0
                  ? <ol className="mt-2 space-y-1 text-sm text-slate-300">
                    {troubleshootingSteps.map((step, index) => {
                      const semantics = sourceSemantics(step);
                      return (
                      <li key={`${step}-${index}`} className="flex gap-2">
                        <span className="font-semibold text-amber-400">{index + 1}.</span>
                        <div className="min-w-0">
                          <span>{step}</span>{semantics && <span data-source-semantics={semantics.kind} aria-label={tx("Source label: {value1}", { value1: semantics.label })} className="ml-1 inline-block rounded-sm border px-1 align-middle text-[10px] leading-3" style={{ color: semantics.color, borderColor: semantics.color }}>{semantics.label}</span>}
                          {selectedCreateAsset && troubleshootingUserId && trustedTroubleshootingKnowledge?.source?.sha256 && (
                            <WorkOrderStepMedia media={(trustedTroubleshootingKnowledge.step_media || []).filter(item => item.stepLabel === step && matchingTroubleshootingRules.some(rule => rule.steps.includes(step) && rule.source_pages?.includes(item.sourcePage) && rule.source_document_id === item.source_document_id && rule.source_sha256 === item.source_sha256))} assetId={selectedCreateAsset.id}
                              sourceSha256={trustedTroubleshootingKnowledge.source.sha256} userId={troubleshootingUserId} contextIdentity={troubleshootingMediaContext} />
                          )}
                        </div>
                      </li>
                      );
                    })}
                  </ol>
                  : selectedCreateAsset && !troubleshootingLoading && !troubleshootingError && (
                    <p className="mt-3 text-xs text-slate-400">{matchingTroubleshootingSteps.length
                      ? tx("The matched checks are already recorded as completed or ruled out in Notes / Actions Taken.")
                      : troubleshootingReason || tx("No matching instructions in the attached document.")}</p>
                  )}
              </section>
            )}

          </form>

        </div>

        {message && (
          <p className="mt-5 rounded-lg bg-slate-900 p-4 text-sm">
            {tx(message)}
          </p>
        )}

        {showCancelConfirm && (
          <div className="cmpri-modal-backdrop fixed inset-0 z-[70] flex items-center justify-center bg-black/80" onKeyDown={(event) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            event.preventDefault();
            event.stopPropagation();
            setShowCancelConfirm(false);
          }}>
            <div role="dialog" aria-modal="true" aria-labelledby="create-cancel-title" className="cmpri-modal-shell border border-slate-700 bg-slate-900 shadow-2xl">
              <h2 id="create-cancel-title" className="text-xl font-bold">{pendingPhotoUploads.length > 0 ? tx("Cancel remaining photo uploads?", "¿Cancelar las cargas de fotos pendientes?") : tx("Cancel work-order creation?", "¿Cancelar la creación de la orden?")}</h2>
              <p className="mt-2 text-sm text-slate-400">{pendingPhotoUploads.length > 0 ? tx("The work order already exists. It and any saved photos will be kept. Photos still waiting to upload will not be saved.", "La orden ya existe. Se conservarán la orden y las fotos guardadas. No se guardarán las fotos pendientes de cargar.") : tx("Selected photos and changes since the last save will be lost if you close. Discard also deletes the saved draft.", "Al cerrar se perderán las fotos seleccionadas y los cambios posteriores al último guardado. Descartar también elimina el borrador guardado.")}</p>
              {pendingDraftSave.current && <p className="mt-2 text-sm text-amber-300">{tx("A previous draft save was not confirmed and may have succeeded. Retry it before leaving, or check Saved Drafts when you return.", "No se confirmó un guardado anterior y puede haberse completado. Reinténtalo antes de salir o revisa los borradores al volver.")}</p>}
              <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <button type="button" autoFocus disabled={draftBusy} onClick={() => setShowCancelConfirm(false)} className="rounded-lg border border-slate-600 px-5 py-3 text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-60">{tx("Keep Editing", "Seguir editando")}</button>
                {activeDraftId && !pendingPhotoUploads.length && !pendingDraftSave.current && <button type="button" disabled={draftBusy} onClick={finishCancelCreateForm} className="rounded-lg border border-sky-600 px-5 py-3 text-sm font-semibold text-sky-200 hover:bg-sky-950 disabled:opacity-60">{tx("Keep saved draft and close", "Conservar borrador guardado y cerrar")}</button>}
                <button type="button" disabled={draftBusy} onClick={() => void confirmCancelCreateForm()} className="rounded-lg bg-red-600 px-5 py-3 text-sm font-bold text-white hover:bg-red-500 disabled:opacity-60">{draftBusy ? tx("Discarding...", "Descartando...") : tx("Confirm Cancel", "Confirmar cancelación")}</button>
              </div>
            </div>
          </div>
        )}

        {showBatchCreateDialog && selectedLocation && (
          <div className="cmpri-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/70" onKeyDown={(event) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            event.preventDefault();
            event.stopPropagation();
            setShowBatchCreateDialog(false);
            setBatchCreateSuggestions([]);
          }}>
            <div role="dialog" aria-modal="true" aria-labelledby="batch-work-orders-title" className="cmpri-modal-shell border border-slate-700 bg-slate-900 shadow-2xl">
              <h2 id="batch-work-orders-title" className="text-xl font-bold">{batchCreateSuggestions.length} {tx("work orders detected")}</h2>
              <p className="mt-1 text-sm text-slate-400">{tx("CMPRI found multiple maintenance issues in one report. Review them before anything is submitted. You can edit an issue or remove one that should not become a separate work order.")}</p>

              <div className="mt-2 max-h-[58vh] space-y-1.5 overflow-y-auto pr-1">
                {batchCreateSuggestions.map((suggestion, index) => {
                  const rowLocation = resolveSuggestionLocation(suggestion) ?? selectedLocation;
                  const relatedAsset = resolveRelatedAsset(suggestion, rowLocation);
                  const duplicate = possibleDuplicateFor(suggestion.issue, rowLocation);
                  return (
                    <div key={suggestion.key} className="rounded-xl border border-slate-700 bg-slate-950 p-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{tx("Work Order")}{" "}{index + 1}</p>
                          <div className="mt-1">
                            <SearchableSelect
                              value={rowLocation.id}
                              onChange={(value) => {
                                const nextLocation = locations.find((item) => item.id === value) || null;
                                setBatchCreateSuggestions((current) => current.map((item, itemIndex) =>
                                  itemIndex === index ? { ...item, locationId: nextLocation?.id ?? null, locationName: nextLocation?.name ?? "" } : item
                                ));
                              }}
                              options={locationOptions}
                              placeholder={tx("Room / Location", "Habitación / Ubicación")}
                            />
                          </div>
                          <input
                            value={suggestion.issue}
                            onChange={(event) => {
                              const nextIssue = event.target.value;
                              setBatchCreateSuggestions((current) => current.map((item, itemIndex) =>
                                itemIndex === index ? createSuggestionFromIssueClause(nextIssue, itemIndex, locations, resolveSuggestionLocation(item)) : item
                              ));
                            }}
                            className="mt-1 min-h-11 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 text-sm outline-none focus:border-amber-400"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => handleBatchSuggestionRemoval(index)}
                          className="rounded-lg border border-red-500/50 px-3 py-1 text-xs font-semibold text-red-300 hover:bg-red-950/40"
                        >
                          {tx("Remove")}</button>
                      </div>
                      <div className="mt-1.5 grid gap-1.5 text-xs text-slate-300 sm:grid-cols-3">
                        <span><span className="text-slate-500">{tx("Asset:")}</span> {relatedAsset?.name ?? suggestion.assetName}</span>
                        <span><span className="text-slate-500">{tx("Category:")}</span> {tx(suggestion.category)}</span>
                        <span><span className="text-slate-500">{tx("Priority:")}</span> {tx(frontDeskPriorityOverride ?? suggestion.priority)}</span>
                      </div>
                      {duplicate && (
                        <p className="mt-1.5 rounded-lg border border-orange-500/40 bg-orange-950/30 px-2 py-1 text-xs font-semibold text-orange-200">{tx("Possible duplicate:")}{" "}{formatWorkOrder(duplicate.display_id, "existing work order")} — {duplicate.issue || tx("similar active issue")}</p>
                      )}
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        <button type="button" onClick={() => void createSingleBatchWorkOrder(suggestion)} className="rounded-lg border border-amber-500/50 bg-amber-950/30 px-3 py-1 text-xs font-bold text-amber-100 hover:bg-amber-900/40">{tx("Submit This")}</button>
                        <button type="button" onClick={() => handleBatchSuggestionRemoval(index)} className="rounded-lg border border-red-500/50 px-3 py-1 text-xs font-bold text-red-200 hover:bg-red-950/40">{tx("Remove")}</button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button type="button" autoFocus disabled={creatingBatchWorkOrders} onClick={() => { setShowBatchCreateDialog(false); setBatchCreateSuggestions([]); }} className="rounded-lg border border-slate-600 px-4 py-1.5 text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50">{tx("Back to Form")}</button>
                <button type="button" disabled={creatingBatchWorkOrders || batchCreateSuggestions.length < 2} onClick={() => void createBatchWorkOrders()} className="rounded-lg bg-amber-400 px-4 py-1.5 text-sm font-bold text-slate-950 disabled:opacity-60">
                  {creatingBatchWorkOrders ? tx("Submitting...") : tx("Submit All ({value1})", { value1: batchCreateSuggestions.length })}
                </button>
              </div>
            </div>
          </div>
        )}

        {showRelatedWorkOrderDialog &&
          selectedLocation && (
            <div className="cmpri-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/70" onKeyDown={(event) => {
              if (event.key !== "Escape" || event.defaultPrevented) return;
              event.preventDefault();
              event.stopPropagation();
              cancelRelatedWorkOrders();
            }}>
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="related-work-orders-title"
                className="cmpri-modal-shell border border-slate-700 bg-slate-900 shadow-2xl"
              >
                <h2
                  id="related-work-orders-title"
                  className="text-xl font-bold"
                >
                  {tx("Are you sure you want to create these work orders?")}</h2>

                <p className="mt-1 text-sm text-slate-400">
                  {tx("Review the separate issues found in the technician notes. Category, priority, and troubleshooting will still be saved, but they are intentionally hidden from this confirmation.")}</p>

                <div className="mt-2 max-h-[55vh] space-y-1.5 overflow-y-auto pr-1">
                  {relatedIssueSuggestions.map(
                    (suggestion) => {
                      const relatedAsset =
                        resolveRelatedAsset(
                          suggestion,
                          selectedLocation
                        );

                      return (
                        <div
                          key={
                            suggestion.key
                          }
                          className="rounded-xl border border-slate-700 bg-slate-950 p-2"
                        >
                          <div className="grid gap-1.5 sm:grid-cols-[110px_1fr]">
                            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                              {tx("Room")}</p>

                            <p className="text-sm font-semibold">
                              {
                                selectedLocation.name
                              }
                            </p>

                            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                              {tx("Asset")}</p>

                            <p className="text-sm">
                              {relatedAsset?.name ??
                                suggestion.assetName}
                            </p>

                            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                              {tx("Issue")}</p>

                            <p className="text-sm">
                              {
                                suggestion.issue
                              }
                            </p>
                          </div>
                        </div>
                      );
                    }
                  )}
                </div>

                <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <button
                    type="button"
                    onClick={
                      cancelRelatedWorkOrders
                    }
                    disabled={
                      creatingRelatedWorkOrders
                    }
                    className="rounded-lg border border-slate-600 px-4 py-1.5 text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                  >
                    {tx("Cancel")}</button>

                  <button
                    type="button"
                    onClick={
                      createRelatedWorkOrders
                    }
                    disabled={
                      creatingRelatedWorkOrders
                    }
                    className="rounded-lg bg-amber-400 px-4 py-1.5 text-sm font-bold text-slate-950 disabled:opacity-60"
                  >
                    {creatingRelatedWorkOrders
                      ? tx("Creating...")
                      : tx(relatedIssueSuggestions.length === 1 ? "Yes, Create 1 Work Order" : "Yes, Create {count} Work Orders", { count: relatedIssueSuggestions.length })}
                  </button>
                </div>
              </div>
            </div>
          )}
      </div>
    </main>
  );
}
