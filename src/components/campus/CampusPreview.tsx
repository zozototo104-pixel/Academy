"use client";
import "./campus-windows.css";
import { CampusSchedule } from "./CampusSchedule";
import { studentSchedule } from "../../lib/campus-schedule";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  CAMPUS_ROOMS, floorOf, halls, stops, liftLandings, directorDoorArrival, type Stop,
  directory,
  faculty,
  roomLabel,
  type CampusRoomId,
  type CampusStaff,
} from "./campus-data";
import { CampusMap, Navigator } from "./CampusMap";
import { nearbyCampusHall } from "./campus-hall-navigation";
import {Review,track,useHub} from "./CampusHub";
import {readLectureSeat,forgetLectureSeat,returningLecture} from "./lecture-return";
import { retryReadOnReconnect } from "./lecture-return-retry";
import {LectureDoor} from "./CampusBoard";
import Office from './Office'
import {modes,type Snapshot} from '../../lib/campus-office'
import {useCampusVisit} from "./CampusPresence";
import {StudyRoom} from "./CampusStudyHall";
import { Hall, Reception } from "./CampusHall";
import CampusAcademic from "./CampusAcademic";
import { hasNativeKeyChord, isCampusTalkKey } from "./campus-controls";
import { CampusAmbience } from "./CampusAmbience";
import { CampusLibrary, type Shelf } from "./CampusLibrary";
import { InRoomAction, CampusService, ServiceFallback, type Service } from "./CampusService";
import { alternateHall, campusDoor, campusProgramLabel, guidedHallProgram, paymentReview } from '../../lib/campus-door';
import { campusReplyActionScopeUnchanged } from "./campus-reply-action-scope";
import { CampusDesk, useVisitData } from "./CampusDesk";
import { deskFor, visits } from "./campus-services";
import { CAMPUS_VISITOR_MODEL } from "./campus-avatars";
import { campusDeskFromHash, campusDeskLink } from "./campus-desk-links";
import type { CampusSceneApi } from "./campus-scene";
import { HallTodayTasks, TodayTasksBadge } from "./TodayTasksBadge";
import { useCampusToday } from "./use-campus-today";
import { fetchTodaySnapshot, recheckTodayArrival } from "./campus-today-response";
import { taskKey, type CampusTodayTask } from "./campus-today-tasks";
import { walkCampusTask } from "./campus-guided-walk";
import { createContextRecovery } from "./campus-context-recovery";

type Status = "loading" | "ready" | "simple" | "error";

type VisitProps = { directorEnabled?:boolean; exitHref?: "/" | "/admin" | "/dashboard" };

export default function CampusPreview(props: VisitProps = {}) {
  const surface = useRef<HTMLDivElement>(null);
  const resetDeskLink = useCallback(() => {
    if (campusDeskFromHash(window.location.hash)) {
      window.history.replaceState(window.history.state, "", "#directory");
    }
  }, []);
  const visit = useVisitData(surface, resetDeskLink);
  const { checkingService, dialogueGeneration, data } = visit;
  useLayoutEffect(() => {
    if (!checkingService && !document.hidden && surface.current) {
      surface.current.inert = false;
      surface.current.style.display = "";
    }
  }, [surface, checkingService, dialogueGeneration, data]);
  // The entire scene, frames, queued actions and child-local drafts share one owner.
  return <>
    {checkingService && <p role="status" dir="rtl">جارٍ التحقق من الحساب…</p>}
    <div ref={surface} inert={checkingService} style={{ display: checkingService ? "none" : undefined }}>
      <CampusVisit key={dialogueGeneration} {...props} visit={visit} />
    </div>
  </>;
}

// A door can itself open a service. Keep the browser's modal stack and
// Escape handling intact when either level unmounts.
function mountDoor(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  dialog.showModal();
  return () => dialog.close();
}

function CampusVisit({ exitHref = "/", directorEnabled=false, visit: account }: VisitProps & {visit: ReturnType<typeof useVisitData>}) {
  const [library, setLibrary] = useState<Shelf | null>(null);
  const studyStop = halls.find(h=>h.id==="study-hall")!;
  const directorStop = stops.find(s=>s.id==="director-office")!;
  const [inLibrary, setInLibrary] = useState(false);
  const [directorZone, setDirectorZone] = useState<"outside" | "door" | "inside">("outside");
  const [directorPanelOpen, setDirectorPanelOpen] = useState(false);
  const [directorWalkBusy, setDirectorWalkBusy] = useState(false);
  const [directorWalkNotice, setDirectorWalkNotice] = useState("");
  const directorWalkControl = useRef<AbortController | null>(null);
  const [directorCheck, setDirectorCheck] = useState<{
    status: "idle" | "loading" | "ready" | "error";
    eligible?: boolean;
    hasBooking?: boolean;
    bookingStage?: string;
  }>({ status: "idle" });
  const [service, showService] = useState<Service | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const apiRef = useRef<CampusSceneApi | null>(null);
  const liftDialog = useRef<HTMLDialogElement>(null);
  const [wing,setWing] = useState(false);
  const [hall,setHall] = useState<string|null>(null);
  const [initialSession,enterSession]=useState("");
  const [activity,setActivity] = useState<string|null>(null);
  const [interest,chooseInterest] = useState("");
  const [prior,remember] = useState("");
  const [mapFromDesk,fromDesk] = useState(false);
  const mapButtonRef = useRef<HTMLButtonElement>(null);

  const dialogueRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const fallbackTitleRef = useRef<HTMLHeadingElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const restoreFocusRef = useRef(false);
  const [status, setStatus] = useState<Status>("loading");
  const simpleView = status === "simple" || status === "error";
  const [progress, setProgress] = useState(0);
  const [sceneAttempt, setSceneAttempt] = useState(0);
  const [chooseDirectory, setChooseDirectory] = useState(false);
  const releaseForDirectory = useRef<(() => void) | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [shareLink, setShareLink] = useState("");
  const lastDeskHash = useRef<string | null>(null);
  const [degraded, setDegraded] = useState<string[]>([]);
  const [contextRecovering, setContextRecovering] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const missingVisitor = degraded.includes(`${CAMPUS_VISITOR_MODEL}.glb`);
  const missingReception = degraded.includes("campus-receptionist.glb");
  const missingStaff = degraded.includes("woman-suit.glb");
  const missingCharacters = missingVisitor || missingReception || missingStaff;
  const missingLabels = [
    missingVisitor ? "شخصية الزائر" : "",
    missingReception ? "موظفة الاستقبال" : "",
    missingStaff ? "شخصيات المكاتب" : "",
  ].filter(Boolean).join("، ");
  const [nearId, setNearId] = useState<string | null>(null);
  const [room, setRoom] = useState<CampusRoomId | "corridor">("lobby");
  const [talkingTo, setTalkingTo] = useState<CampusStaff | null>(null);
  const transfer = useRef<{ desk: string; question: string } | null>(null);
  const [forwarded, setForwarded] = useState("");
  const [topicId, setTopicId] = useState<string | null>(null);
  const [shortcutQuestion, setShortcutQuestion] = useState<string | null>(null);
  const consumeShortcut = useCallback(() => setShortcutQuestion(null), []);
  const [up, setUp] = useState(false);
  const [stairs, setStairs] = useState(false);
  const [destination, setDestination] = useState<(Stop & { guidedProgram?: string }) | null>(null);
  const [programId, selectProgram] = useState("");
  const [todayNotice, setTodayNotice] = useState("");
  const [todayManual, setTodayManual] = useState<{accountId:string; task:CampusTodayTask; destination:string} | null>(null);
  const [todayBusy, setTodayBusy] = useState(false);
  const todayControl = useRef<AbortController | null>(null);
  const cancelTodayWalk = useCallback(() => {
    todayControl.current?.abort();
    todayControl.current = null;
    setTodayManual(null);
    setTodayBusy(false);
    setTodayNotice("");
  }, []);
  const openLift = useCallback(()=>{
    const panel=liftDialog.current;
    if (!panel || panel.open) return;
    // A manual lift request supersedes an automatic ride, not a walking guide.
    if(todayControl.current){
      cancelTodayWalk();
      setDestination(null);
      apiRef.current?.guide(null);
    }
    apiRef.current?.setPaused(true);
    panel.showModal();
  },[cancelTodayWalk]);
  const { data, retry, retryAfterService, checkingService, dialogueGeneration } = account;
  const directorEntry = directorEnabled && data?.role==="SUPERVISOR" && data.supervisorDirectorAccess
    ? ["administration","reception"].includes(talkingTo?.id??"") && "مراجعة رفض مقترح أكاديمي أو متابعة قرار"
    : directorEnabled && data?.role==="STUDENT" && ["administration","reception","exams-appeals","finance-scholarships"].includes(talkingTo?.id??"") && "مراجعة رفض موثّق أو متابعة قرار";
  const todayViewer = data?.role==="STUDENT" ? "student" :
    data?.role==="ADMIN" ? "admin" : data?.role==="SUPERVISOR" ? "supervisor" : "guest";
  const {read:todayRead,refresh:refreshToday} = useCampusToday(todayViewer!=="guest" && status!=="loading",data);
  useEffect(() => () => todayControl.current?.abort(), []);
  useCampusVisit(status==="ready"||status==="simple"?
    (library||inLibrary?"library":activity||hall||(status==="simple"?"directory":wing?"second":up?"first":"ground")):"",data===null);
  const hub=useHub(data);
  const profile=talkingTo?hub?.profiles?.[talkingTo.id]:undefined;
  const setService=(s:Service|null)=>{
    if(s)track(talkingTo?.id||"reception",s.href.startsWith("/apply?program=")?"apply":s.href.includes("tab=payments")?"payment":"service");
    showService(s);
  };
  useEffect(()=>{track("reception","visit");},[]);
  useEffect(()=>{
    if(status==="ready" && hub?.profiles) apiRef.current?.uniforms(Object.fromEntries(Object.entries(hub.profiles).map(([id,p])=>[id,p.tint])));
  },[hub,status]);
  const program = data?.programs.length === 1 && !["reception", "admissions-officer", "finance-scholarships"].includes(talkingTo?.id ?? "") ? data.programs[0] : data?.programs.find(p => p.id === programId);
  useEffect(() => {
    if (status !== "ready") return;
    apiRef.current?.setAdvisor(program?.supervisor ?? null);
    const markers = data?.cards.filter(c => (!program || !c.programId || c.programId === program.id)
      && ["مراجعة الفاتورة", "فتح المحاضرات", "فتح التقييمات", "تتبّع الطلب"].includes(c.label))
      .map(c => c.desk === "exams-appeals" ? "faculty-exams" : c.desk) ?? [];
    apiRef.current?.setTasks(markers);
  }, [data, program, status]);
  const [live,updateLive]=useState<Snapshot>()
  const staffAt=useCallback((scope:string)=>{
    const available=live?.cards.filter(c=>!c.incoming&&(!program||!c.program||program.id===c.program))||[]
    return available.find(c=>c.scope===scope&&c.mode==='available')||available.find(c=>c.scope===scope&&c.mode!=='offline')||available.find(c=>c.scope===scope)
  },[live,program])
  const scope=talkingTo?.id==='administration'?'admin':talkingTo?.id==='lecturer'?'lecturer':'advisor'
  const humanDesk=['advisor','academic-supervisor','administration','lecturer'].includes(talkingTo?.id||'')
  const staffMember=staffAt(scope)
  useEffect(()=>{
    const labels:Record<string,string>={}
    for(const role of ['advisor','lecturer','admin']){
      const member=staffAt(role)
      if(member&&member.mode!=='offline'){
        labels[role==='admin'?'administration':role]=member.name+' · '+modes[member.mode]
        if(role==='advisor')labels['academic-supervisor']=labels.advisor
      }
    }
    apiRef.current?.setOfficeLabels?.(labels)
  },[staffAt,status])
  const greetingProgram = program ?? (data?.programs.length===1 ? data.programs[0] : undefined);
  const greeting = data?.staffSummary ?? (data?.role==="UNVERIFIED" ? "أكّد بريد الحساب لعرض معلوماتك الشخصية." :
    greetingProgram ? "«"+greetingProgram.title+"» · "+(
      greetingProgram.state==="GRADUATED" ? "تخرّجت من هذا البرنامج. يمكنك متابعة الشهادة والحفل." :
      greetingProgram.state==="EXPIRED" ? "انتهت مدة الدراسة. يمكنك الاستفسار عن التجديد." :
      greetingProgram.state==="waiting" ? "بانتظار إطلاق دفعتك." :
      greetingProgram.state==="unpaid" ? paymentReview(data?.cards??[],greetingProgram.id) ?? "بانتظار استكمال السداد." :
      greetingProgram.applicantOnly ? "يمكنك متابعة حالة الطلب هنا." :
      greetingProgram.supervisor && talkingTo?.id==="advisor" ? "مشرفك "+greetingProgram.supervisor :
      talkingTo?.specialty ?? "") :
    data && data.programs.length>1 ? "اختر برنامجًا لعرض سجله في هذا المكتب." : talkingTo?.greeting);
  const applicant = !!program && "applicantOnly" in program && !!program.applicantOnly;
  const [night, setNight] = useState(false);
  const [overview, setOverview] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const mapOpenerRef = useRef<HTMLElement | null>(null);
  const openMap = (event?: { currentTarget: HTMLElement }) => {
    if (todayControl.current || todayManual) {
      cancelTodayWalk();
      apiRef.current?.guide(null);
      setDestination(null);
    }
    const active = event?.currentTarget ?? document.activeElement;
    mapOpenerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    fromDesk(!!talkingTo);
    if (!talkingTo) apiRef.current?.setPaused(true);
    setShowMap(true);
  };
  useEffect(() => {
    if (!(showMap || talkingTo || service || library || activity) || (!todayControl.current && !todayManual)) return;
    cancelTodayWalk();
    setDestination(null);
    apiRef.current?.guide(null);
  },[showMap,talkingTo,service,library,activity,todayManual,cancelTodayWalk]);
  const closeMap = () => {
    const opener = mapOpenerRef.current;
    mapOpenerRef.current = null;
    setShowMap(false);
    if (!talkingTo) apiRef.current?.setPaused(false);
    // Wait for the modal to unmount before focusing an element it made inert.
    requestAnimationFrame(() => {
      if (opener?.isConnected && opener.getClientRects().length) {
        opener.focus({ preventScroll: true });
      } else if (!mapFromDesk) {
        (simpleView ? fallbackTitleRef.current : mapButtonRef.current)?.focus({ preventScroll: true });
      }
    });
  };
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const joystickId = useRef<number | null>(null);

  useEffect(() => {
    if (chooseDirectory) return;
    let cancelled = false;
    let api: CampusSceneApi | null = null;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const releaseScene = (forceContextLoss = true) => {
      const previous = api;
      api = null;
      apiRef.current = null;
      previous?.dispose(forceContextLoss);
    };
    const useFallback = () => {
      if (cancelled) return;
      cancelled = true;
      recovery.dispose();
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      setContextRecovering(false);
      setShowMap(false);
      setStatus("error");
      releaseScene();
    };
    // A transient context loss (phone GPU pressure, e.g. opening the map
    // over the still-rendering scene) restores itself; the scene already
    // handles restore. Only fall back to light mode if it never returns.
    const recovery = createContextRecovery({
      onRecovered: () => { if (!cancelled) setContextRecovering(false); },
      onExpired: useFallback,
    });
    const onContextLost = (event: Event) => {
      event.preventDefault();
      if (cancelled) return;
      setContextRecovering(true);
      recovery.lost();
    };
    const onContextRestored = () => { recovery.restored(); };
    const stopForDirectory = () => {
      cancelled = true;
      recovery.dispose();
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      setContextRecovering(false);
      releaseScene(false);
    };
    releaseForDirectory.current = stopForDirectory;
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);
    // three.js is fetched here and nowhere else, so /campus is the only
    // route that ever pays for the 3D bundle.
    (async () => {
      // Shared desk links open the lightweight directory; the visitor can
      // explicitly start the 3D scene afterwards.
      if (sceneAttempt === 0 && (window.location.hash === "#directory" || campusDeskFromHash(window.location.hash))) {
        await Promise.resolve();
        if (!cancelled) { setChooseDirectory(true); setStatus("simple"); }
        return;
      }
      // Signage is drawn on canvas, so Cairo must be in before the scene
      // is built or every plaque falls back to a system font.
      await Promise.race([
        Promise.all([
          document.fonts.load("800 92px Cairo"),
          document.fonts.load("700 52px Cairo"),
        ]).catch(() => []),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
      const { createCampusScene } = await import("./campus-scene");
      if (cancelled) return;
      api = createCampusScene(canvas, {
        onLift:openLift, onFloor: setUp, onHall:setHall, onWing:setWing,
        onLibrary: setInLibrary,
        onDirectorZone: setDirectorZone,
        onStairs: setStairs,
        onNear: setNearId,
        onRoom: setRoom,
        onProgress: (fraction) => { if (!cancelled) setProgress(fraction); },
        onDegraded: (files) => { if (!cancelled) setDegraded(files); },
      });
      apiRef.current = api;
      // The loading screen is real: it stays until every texture, person
      // and piece of furniture is in and the first frame has rendered.
      await api.whenReady;
      if (!cancelled) setStatus("ready");
    })().catch(useFallback);
    return () => {
      cancelled = true;
      recovery.dispose();
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      if (releaseForDirectory.current === stopForDirectory) releaseForDirectory.current = null;
      releaseScene();
    };
  }, [chooseDirectory, sceneAttempt, openLift]);

  useEffect(() => {
    if (simpleView && !talkingTo) fallbackTitleRef.current?.focus({ preventScroll: true });
  }, [simpleView, talkingTo]);

  function enterDirectory() {
    // Stop pending scene work in the click handler, not the later effect cleanup.
    releaseForDirectory.current?.();
    window.history.replaceState(window.history.state, "", "#directory");
    lastDeskHash.current = "#directory";
    joystickId.current = null;
    setKnob({ x: 0, y: 0 });
    setShowMap(false);setDestination(null);
    setChooseDirectory(true);
    setStatus("simple");
  }

  function retryScene() {
    if (window.location.hash === "#directory") {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      lastDeskHash.current = null;
    }
    setChooseDirectory(false);
    joystickId.current = null;
    setKnob({ x: 0, y: 0 });
    setNearId(null);
    setDestination(null);
    setStairs(false);
    setWing(false);setHall(null);setInLibrary(false);
    setUp(false);
    setRoom("lobby");
    setNight(false);
    setOverview(false);
    setDegraded([]);
    setProgress(0);
    setStatus("loading");
    setSceneAttempt(attempt => attempt + 1);
  }

  // Keep reloads in the lightweight directory, even after changing desks.
  const syncDirectory = useCallback((person?: CampusStaff) => {
    const current = window.location.hash;
    if (current !== "#directory" && !campusDeskFromHash(current)) return;
    const hash = person ? `#desk=${person.id}` : "#directory";
    if (current !== hash) window.history.replaceState(window.history.state, "", hash);
    lastDeskHash.current = hash;
  }, []);

  const openDialogue = useCallback((person: CampusStaff) => {
    const current = document.activeElement;
    if (current instanceof HTMLElement && !dialogueRef.current?.contains(current)) {
      returnFocusRef.current = current.closest("#campus-map") ? mapButtonRef.current : current;
    }
    setDestination(null);
    apiRef.current?.guide(null);
    setOverview(false);
    apiRef.current?.setOverview(false);
    syncDirectory(person);
    setForwarded(transfer.current?.desk === person.id ? transfer.current.question : "");
    transfer.current = null;
    setTalkingTo(person);
    setCollapsed(false);
    setShareLink("");
    setTopicId(null);
    setShortcutQuestion(null);
    setShowMap(false);
    apiRef.current?.setPaused(true, person.id);
  }, [syncDirectory]);

  const closeDialogue = useCallback((focusScene = false) => {
    if (focusScene) returnFocusRef.current = canvasRef.current;
    syncDirectory();
    restoreFocusRef.current = true;
    setTalkingTo(null);
    setTopicId(null);
    setShortcutQuestion(null);
    apiRef.current?.setPaused(false);
  }, [syncDirectory]);

  useEffect(() => {
    if (status === "loading") return;
    const applyDeskLink = () => {
      const hash = window.location.hash;
      if (lastDeskHash.current === hash) return;
      lastDeskHash.current = hash;
      if (hash === "#directory" && status === "simple" && dialogueRef.current) {
        closeDialogue();
        return;
      }
      const person = campusDeskFromHash(hash);
      if (!person) return;
      apiRef.current?.visit(person.id);
      openDialogue(person);
    };
    applyDeskLink();
    window.addEventListener("hashchange", applyDeskLink);
    return () => window.removeEventListener("hashchange", applyDeskLink);
  }, [closeDialogue, openDialogue, status]);

  useEffect(() => {
    if (talkingTo) {
      closeButtonRef.current?.focus({ preventScroll: true });
    } else if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      const previous = returnFocusRef.current;
      returnFocusRef.current = null;
      const fallback = status === "ready" ? canvasRef.current : fallbackTitleRef.current;
      if (previous?.isConnected && previous !== document.body && previous.getClientRects().length) {
        previous.focus({ preventScroll: true });
      } else {
        fallback?.focus({ preventScroll: true });
      }
    }
  }, [talkingTo, status]);

  const near = directory.find((p) => p.id === nearId) ?? null;
  const topic = talkingTo?.topics.find((t) => t.id === topicId) ?? null;

  const moveJoystick = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    let x = (e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
    let y = (e.clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
    const length = Math.hypot(x, y);
    if (length > 1) { x /= length; y /= length; }
    setKnob({ x, y });
    apiRef.current?.setJoystick(x, y);
  };
  const endJoystick = () => {
    joystickId.current = null;
    setKnob({ x: 0, y: 0 });
    apiRef.current?.setJoystick(0, 0);
  };

  const visit = (id: string, askShortcut = false) => {
    const person = id === "reception" ? directory[0] : id === "appeal" ? directory.find(p => p.id === "faculty-exams") : deskFor(id);
    if (!person) return;
    if (status === "ready") apiRef.current?.visit(person.id);
    openDialogue(person);
    setTopicId(id === "reception" ? null : id);
    if (askShortcut) {
      const question = person.topics.find(item => item.id === id)?.question ?? visits.find(item => item.id === id)?.label;
      if (question) setShortcutQuestion(question);
    }
  };

  const move = (id: string, walk: boolean, question?: string, exact=false) => {
    const person = directory.find(p => p.id === (!exact && id === "exams-appeals" ? "faculty-exams" : id));
    if (!person) return;
    setShowMap(false);
    setOverview(false);
    transfer.current = question ? { desk: person.id, question } : null;
    if (walk && status === "ready") {
      closeDialogue(true);
      setDestination(person);
      apiRef.current?.setOverview(false);
      apiRef.current?.guide(person.id);
      canvasRef.current?.focus({preventScroll:true});
    } else {
      if (status === "ready") apiRef.current?.visit(person.id);
      openDialogue(person);
    }
  };

  const openLibrary = (shelf: Shelf) => {
    setShowMap(false);
    if (!talkingTo && status === "ready") {
      setOverview(false);
      setDestination(null);
      apiRef.current?.guide(null);
      if (!inLibrary) apiRef.current?.library();
      apiRef.current?.setPaused(true);
    }
    setLibrary(shelf);
  };
  const [doorProgram, pickDoorProgram] = useState("");
  const hidden = halls.filter(h=>!data || (data.programs.length ? data.programs : [undefined])
    .every(p=>campusDoor(h.id,data,p).access==="hidden")).map(h=>h.id);
  const chosen = doorProgram ? data?.programs.find(p=>p.id===doorProgram)
    : data?.programs.length===1 ? data.programs[0] : undefined;
  const door = activity && data && (chosen || !data.programs.length) ? campusDoor(activity,data,chosen) : null;
  const alternate = activity && data && chosen && door?.access==="door" ? alternateHall(activity,data,chosen) : undefined;
  const receptionData = data && program ? {...data, programs:[program], cards:data.cards.filter(c=>!c.programId||c.programId===program.id||c.label==="فتح طلب الالتحاق")} : data;
  const hallData = data && chosen ? {...data, programs:[chosen], cards:data.cards.filter(c=>!c.programId||c.programId===chosen.id)} : data;
  const cancelDirectorWalk = useCallback(() => {
    directorWalkControl.current?.abort();
    directorWalkControl.current = null;
    setDirectorWalkBusy(false);
    setDirectorWalkNotice("");
    apiRef.current?.guide(null);
  }, []);
  useEffect(() => () => directorWalkControl.current?.abort(), []);
  // Read-only server status probe when inspecting Dr. Mohammad's office.
  // Never mutates bookings, never records attendance, never exposes case details in the 3D HUD.
  const directorVisible = directorPanelOpen || directorZone !== "outside";
  useEffect(() => {
    if (!directorVisible || !directorEnabled || !data || (data.role !== "STUDENT" && data.role !== "SUPERVISOR")) {
      return;
    }
    const controller = new AbortController();
    void (async () => {
      await Promise.resolve();
      if (controller.signal.aborted) return;
      setDirectorCheck({ status: "loading" });
      try {
        const res = await fetch("/api/campus/director/bookings", {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setDirectorCheck({ status: "ready", eligible: false, hasBooking: false });
          return;
        }
        const payload = await res.json() as { cases?: unknown[]; booking?: { stage?: string } | null };
        if (controller.signal.aborted) return;
        const eligible = Array.isArray(payload.cases) && payload.cases.length > 0;
        const hasBooking = Boolean(payload.booking);
        setDirectorCheck({ status: "ready", eligible, hasBooking, bookingStage: payload.booking?.stage });
      } catch {
        if (!controller.signal.aborted) setDirectorCheck({ status: "error" });
      }
    })();
    return () => controller.abort();
  }, [directorVisible, directorEnabled, data]);
  const walkToDirectorOffice = useCallback((stop: Stop = directorStop) => {
    cancelTodayWalk();
    cancelDirectorWalk();
    if (talkingTo) closeDialogue();
    setShowMap(false);
    setOverview(false);
    setDirectorPanelOpen(false);
    const api = apiRef.current;
    if (!api || status !== "ready") {
      setDirectorPanelOpen(true);
      return;
    }
    api.setOverview(false);
    api.setPaused(false);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setDirectorWalkNotice("تقليل الحركة مفعّل. اتبع دليل الطريق أو اضغط «الانتقال إلى باب المكتب».");
      setDestination(stop);
      api.guide("director-office");
      canvasRef.current?.focus({ preventScroll: true });
      return;
    }
    setDestination(null);
    setDirectorWalkBusy(true);
    setDirectorWalkNotice("جارٍ المشي نحو مكتب الدكتور محمد…");
    const controller = new AbortController();
    directorWalkControl.current = controller;
    void walkCampusTask({
      location: () => api.location(),
      guide: (id) => api.guide(id),
      followGuidePoint: (point, heading) => api.followGuidePoint(point, heading),
      rideLift: async (floor, signal) => {
        const from = api.location().floor;
        if (!(await api.guideMeetingLift(signal, from, floor)) || signal.aborted || apiRef.current !== api) return false;
        if (floor === 2) api.wing();
        else api.lift(floor === 1);
        return api.location().floor === floor;
      },
    }, "director-office", {
      signal: controller.signal,
      onStage: (stage) => {
        if (stage === "lift") setDirectorWalkNotice("في المصعد إلى الطابق الأول…");
        else if (stage === "arrival") setDirectorWalkNotice("وصلت إلى مكتب الدكتور محمد.");
        else setDirectorWalkNotice("جارٍ المشي نحو باب مكتب الدكتور محمد…");
      },
    }).then((result) => {
      if (directorWalkControl.current !== controller) return;
      directorWalkControl.current = null;
      setDirectorWalkBusy(false);
      if (result === "cancelled") {
        setDirectorWalkNotice("أُلغي الوصول التلقائي وبقيت في مكانك.");
      } else if (result === "arrived") {
        setDirectorWalkNotice("");
        setDirectorPanelOpen(true);
        // Face the interior desk plaque and representative figure.
        api.followGuidePoint(api.location(), Math.PI);
      } else {
        setDirectorWalkNotice("تعذّر إكمال المشي التلقائي. اتبع دليل الطريق أو افتح لوحة المكتب.");
        setDestination(stop);
        api.guide("director-office");
      }
    });
  }, [cancelTodayWalk, cancelDirectorWalk, closeDialogue, directorStop, status, talkingTo]);
  const exitDirectorToDoor = useCallback(() => {
    cancelTodayWalk();
    cancelDirectorWalk();
    const api = apiRef.current;
    if (!api || status !== "ready") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      api.directorOffice("door");
      setDirectorPanelOpen(true);
      return;
    }
    const start = api.location();
    const points = [
      { x: start.x, z: start.z },
      { x: directorDoorArrival.x, z: 6.0 },
      { x: directorDoorArrival.x, z: directorDoorArrival.z },
    ];
    const controller = new AbortController();
    directorWalkControl.current = controller;
    setDirectorWalkBusy(true);
    setDirectorWalkNotice("جارٍ الخروج إلى الممر…");
    let frame = 0;
    let last: number | undefined;
    let at = 0;
    let distance = 0;
    const finish = (cancelled: boolean) => {
      cancelAnimationFrame(frame);
      controller.signal.removeEventListener("abort", onAbort);
      if (directorWalkControl.current !== controller) return;
      directorWalkControl.current = null;
      setDirectorWalkBusy(false);
      if (cancelled) {
        setDirectorWalkNotice("أُلغي الخروج وبقيت في مكانك.");
      } else {
        setDirectorWalkNotice("");
        api.followGuidePoint(directorDoorArrival, Math.PI);
        setDirectorPanelOpen(true);
      }
    };
    const onAbort = () => finish(true);
    controller.signal.addEventListener("abort", onAbort, { once: true });
    const step = (now: number) => {
      if (controller.signal.aborted) return;
      const dt = last === undefined ? 0 : Math.min(80, Math.max(0, now - last));
      last = now;
      distance += dt * 3.9 / 1000;
      while (at < points.length - 1) {
        const a = points[at]!, b = points[at + 1]!;
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        const heading = Math.atan2(b.x - a.x, a.z - b.z);
        if (distance < len) {
          const r = distance / len;
          api.followGuidePoint({ x: a.x + (b.x - a.x) * r, z: a.z + (b.z - a.z) * r }, heading);
          frame = requestAnimationFrame(step);
          return;
        }
        api.followGuidePoint(b, heading);
        distance -= len;
        at++;
      }
      finish(false);
    };
    frame = requestAnimationFrame(step);
  }, [cancelTodayWalk, cancelDirectorWalk, status]);
  const openStop = (stop:Stop,walk=false,explore=false,selectedId?:string) => {
    if(hidden.includes(stop.id)) return;
    pickDoorProgram("");
    if ("room" in stop) return move(stop.id,walk,undefined,true);
    if (talkingTo) closeDialogue();
    setShowMap(false);setOverview(false);apiRef.current?.setOverview(false);
    if (walk && status==="ready") {
      apiRef.current?.setPaused(false);
      apiRef.current?.guide(stop.id);
      setDestination({...stop, guidedProgram:selectedId});
      canvasRef.current?.focus({preventScroll:true});
      return;
    }
    setDestination(null);
    apiRef.current?.guide(null);
    apiRef.current?.setPaused(true);
    if (!selectedId && destination?.id===stop.id && destination.guidedProgram) {
      account.verifyArrival(fresh => {
        const target = guidedHallProgram(fresh, destination, stop.id);
        if (!target) {
          setTodayNotice("تغيّرت إتاحة القاعة لهذا البرنامج. اختر وجهتك من جديد.");
          apiRef.current?.setPaused(false);
          return;
        }
        pickDoorProgram(target.id);
        selectProgram(target.id);
        apiRef.current?.wing(stop.id);
        setActivity(stop.id);
      });
      return;
    }
    if (stop.id === "director-office") {
      if (status === "ready") {
        walkToDirectorOffice(stop);
      } else {
        setDirectorPanelOpen(true);
      }
      return;
    }
    if(stop.id==="library") {
      if(!inLibrary) apiRef.current?.library();
      setLibrary("research");
    } else {
      if(!data || data.programs.length>1 || campusDoor(stop.id,data,data.programs[0]).access!=="enter"){
        setActivity(stop.id);
        return;
      }
      if(hall!==stop.id) apiRef.current?.wing(stop.id);
      if(explore && status==="ready" && stop.id!=="study-hall"){
        apiRef.current?.setPaused(false);
        canvasRef.current?.focus({preventScroll:true});
      }else setActivity(stop.id);
    }
  };
  const [returnNotice,reportReturn]=useState("");
  useEffect(()=>{
    if(!data||status==="loading"||service||library||showMap||talkingTo||destination||
       (activity&&activity!=="lecture-hall")||initialSession||campusDeskFromHash(location.hash))return;
    const marker=readLectureSeat();
    if(!marker)return;
    if(data.role!=="STUDENT"){forgetLectureSeat(marker.key);return;}
    const controller=new AbortController();
    const stopRetry=retryReadOnReconnect(async()=>{
      if(controller.signal.aborted||readLectureSeat()?.key!==marker.key)return true;
      try{
        const response=await fetch("/api/campus/board",{cache:"no-store",signal:controller.signal});
        if(!response.ok && ![401,403].includes(response.status))throw Error();
        const sessions=response.ok?(await response.json()).sessions:[];
        if(controller.signal.aborted||readLectureSeat()?.key!==marker.key)return true;
        const session=returningLecture(marker.key,sessions,data);
        if(!session){forgetLectureSeat(marker.key);reportReturn("لم يعد اللقاء السابق مفتوحًا لهذا الحساب. راجع جدول المحاضرات.");return true;}
        reportReturn("");
        pickDoorProgram(session.programId);
        enterSession(session.id);
        setActivity("lecture-hall");
        apiRef.current?.wing("lecture-hall");
        apiRef.current?.setPaused(true);
        return true;
      }catch{
        if(controller.signal.aborted||readLectureSeat()?.key!==marker.key)return true;
        reportReturn("تعذّر استرجاع اللقاء. إذا عاد الاتصال بنحاول مرة ثانية، أو افتح قاعة المحاضرات.");
        return false;
      }
    },controller.signal);
    return ()=>{controller.abort();stopRetry();};
  },[data,status,service,library,showMap,talkingTo,destination,activity,initialSession]);
  // A refresh can hide the visit for longer than one animation frame.
  // Remember only a DOM target owned by this keyed visit, never an action.
  const directoryLibrary = useRef<HTMLButtonElement>(null);
  const doorAction = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<HTMLElement | null>(null);
  const restoreVisitFocus = (target?: HTMLElement | null) => {
    pendingFocus.current = target ?? (simpleView ? fallbackTitleRef.current : canvasRef.current);
  };
  useEffect(() => {
    const rememberRoom = () => {
      const target = document.activeElement;
      if (document.hidden && target instanceof HTMLElement && target.closest('dialog[data-campus-window="room"][open]')) {
        pendingFocus.current = target;
      }
    };
    document.addEventListener("visibilitychange", rememberRoom, true);
    return () => document.removeEventListener("visibilitychange", rememberRoom, true);
  }, []);
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target || checkingService || document.hidden) return;
    pendingFocus.current = null;
    if (!target.isConnected || (document.querySelector("dialog[open]") && !target.closest("dialog[open]"))) return;
    target.focus({preventScroll:true});
  }, [checkingService, activity, library, service, destination, talkingTo, todayBusy, todayManual, todayNotice]);
  const stopTodayGuide = () => {
    cancelTodayWalk();
    apiRef.current?.guide(null);
    setDestination(null);
    restoreVisitFocus();
  };
  const leaveHall = () => {restoreVisitFocus();if(activity==="lecture-hall")forgetLectureSeat();enterSession("");setActivity(null);apiRef.current?.setPaused(false);};
  const goFloor = (floor:number) => {
    setOverview(false);
    if(floor===2) apiRef.current?.wing();
    else apiRef.current?.lift(floor===1);
    canvasRef.current?.focus({preventScroll:true});
  };
  const floorIndex=wing?2:up?1:0;
  const finishTodayArrival = async (
    selected: NonNullable<typeof todayManual>, controller: AbortController,
  ) => {
    const next = await fetchTodaySnapshot(controller.signal);
    if (controller.signal.aborted || todayControl.current!==controller) return;
    const task = recheckTodayArrival(selected,next);
    todayControl.current=null;
    setTodayBusy(false);
    setTodayManual(null);
    setDestination(null);
    apiRef.current?.guide(null);
    if (!task) {
      setTodayNotice(next ? "تغيّرت المهمة أو انتهى موعدها. اختَرها مجددًا من «عليك اليوم»." : "تعذّر التحقق من المهمة عند الوصول.");
      refreshToday();
      return;
    }
    if (todayViewer==="admin" || todayViewer==="supervisor") {
      // Staff navigation stays within its existing dashboard role, never a student action.
      setTodayNotice("");
      if (task.kind==="appeal" && selected.destination==="exams-appeals") {
        const desk=directory.find(item=>item.id===selected.destination);
        if (desk) openDialogue(desk);
      } else if (task.kind==="lecture" && selected.destination==="lecture-hall") {
        showService(todayViewer==="admin" ? {href:"/admin?tab=lectures",label:"إدارة المحاضرات"} :
          {href:"/supervisor?section=lectures",label:"محاضراتك"});
        apiRef.current?.setPaused(true);
      } else if (todayViewer==="supervisor" && task.kind==="meeting" && task.scope==="program" &&
                 selected.destination==="meetings" && /^[a-f0-9]{64}$/.test(task.resourceId)) {
        // The existing staff office re-authorizes this exact line on its next poll.
        // Opening its details does not approve, join or start a call.
        window.dispatchEvent(new CustomEvent("campus-office",{detail:{line:task.resourceId}}));
      }
      return;
    }
    if(task.kind==="meeting" && task.scope==="general" && selected.destination==="lecturer" && /^[a-zA-Z0-9_-]+$/.test(task.resourceId)){
      setTodayNotice("");
      showService({href:"/campus/meeting/claimed/"+task.resourceId,label:"مراجعة دعوة اللقاء"});
      return;
    }
    const exactProgram = data?.programs.find(item=>item.id===task.programId);
    if (!exactProgram || !data) {
      setTodayNotice("تعذّر تحديد برنامج المهمة. حدّث حسابك وحاول مجددًا.");
      return;
    }
    const person = directory.find(item=>item.id===selected.destination);
    const room = halls.find(item=>item.id===selected.destination);
    if (room && campusDoor(room.id,data,exactProgram).access==="hidden") {
      setTodayNotice("تغيّرت صلاحية المهمة. راجع الاستقبال لتحديث بيانات حسابك.");
      refreshToday();
      return;
    }
    setTodayNotice("");
    selectProgram(exactProgram.id);
    pickDoorProgram(exactProgram.id);
    enterSession(""); // A visit never joins a lecture or starts an exam, even after the allowed time.
    if (person) openDialogue(person);
    else if (room) {
      setActivity(room.id);
      apiRef.current?.setPaused(true);
      if(campusDoor(room.id,data,exactProgram).access!=="enter") return;
    }
    if (task.kind==="assignment" && selected.destination==="study-hall" && /^[a-zA-Z0-9_-]+$/.test(task.resourceId))
      showService({href:"/campus/work/"+encodeURIComponent(exactProgram.id)+"/assignments?item="+encodeURIComponent(task.resourceId),label:task.title});
    if (task.kind==="reading" && selected.destination==="study-hall" && /^[a-zA-Z0-9_-]+$/.test(task.resourceId))
      showService({href:"/unit/"+encodeURIComponent(task.resourceId),label:"قراءة الوحدة"});
    if (task.kind==="payment" && selected.destination==="finance-scholarships")
      showService({href:"/dashboard?tab=payments&invoice="+encodeURIComponent(task.resourceId),label:"مراجعة الفاتورة"});
    if (task.kind==="exam" && selected.destination==="faculty-exams")
      showService({href:"/dashboard/program/"+encodeURIComponent(exactProgram.id)+"?section=exams",label:"امتحانات البرنامج"});
  };
  const chooseTodayWalk = (task:CampusTodayTask, target:string, automatic:boolean) => {
    if (todayRead.status!=="ready" || todayControl.current || !todayRead.snapshot.tasks.some(item=>taskKey(item)===taskKey(task))) return;
    const stop = stops.find(item=>item.id===target);
    if (!stop || hidden.includes(target)) {setTodayNotice("وجهة المهمة غير متاحة الآن.");return;}
    const selected={accountId:todayRead.snapshot.accountId,task,destination:target};
    const api=apiRef.current;
    if (simpleView) {
      const controller = new AbortController();
      todayControl.current=controller;
      setTodayBusy(true);
      setTodayNotice("جارٍ التحقّق من المهمة…");
      void finishTodayArrival(selected,controller);
      return;
    }
    if (!api || status!=="ready") {
      // Directory mode is an explicit non-3D alternative; never pretend the visitor walked.
      setTodayNotice("المشي غير متاح في وضع الدليل. استخدم «افتح من الدليل».");
      setTodayManual(selected);
      return;
    }
    const guide=()=>{
      setTodayManual(selected);
      setDestination(stop);
      api.guide(target);
      canvasRef.current?.focus({preventScroll:true});
    };
    api.setOverview(false);
    setOverview(false);
    api.setPaused(false);
    if (!automatic) { setTodayNotice(""); guide(); return; }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setTodayNotice("تقليل الحركة مفعّل. اتبع دليل الطريق بنفسك.");guide();return;
    }
    setTodayManual(null);
    setDestination(null);
    setTodayNotice("الشخصية تمشي إلى وجهتك…");
    setTodayBusy(true);
    const controller=new AbortController();
    todayControl.current=controller;
    void walkCampusTask({
      location:()=>api.location(),
      guide:id=>api.guide(id),
      followGuidePoint:(point,heading)=>api.followGuidePoint(point,heading),
      rideLift:async (floor,signal)=>{
        const from=api.location().floor;
        if (!(await api.guideMeetingLift(signal,from,floor)) || signal.aborted || apiRef.current!==api) return false;
        if (floor===2) api.wing();
        else api.lift(floor===1);
        return api.location().floor===floor;
      },
    },target,{signal:controller.signal,onStage:stage=>{
      if (stage==="lift") setTodayNotice("الشخصية تركب المصعد…");
      else if (stage==="arrival") setTodayNotice("وصلت. جارٍ التحقق من المهمة…");
      else setTodayNotice("الشخصية تمشي إلى وجهتك…");
    }}).then(result=>{
      if (controller.signal.aborted || todayControl.current!==controller) return;
      if (result==="arrived" && apiRef.current===api) void finishTodayArrival(selected,controller);
      else {
        todayControl.current=null;
        setTodayBusy(false);
        setTodayNotice("تعذّر المشي التلقائي. اتبع دليل الطريق بنفسك.");
        if (apiRef.current===api) guide();
      }
    });
  };
  const verifyManualToday = () => {
    if (!todayManual || todayControl.current) return;
    if (status==="ready") {
      const here=apiRef.current?.location();
      if (!here || here.floor!==floorOf(todayManual.destination) ||
          (nearId!==todayManual.destination && hall!==todayManual.destination)) return;
    }
    const controller=new AbortController();
    todayControl.current=controller;
    setTodayBusy(true);
    void finishTodayArrival(todayManual,controller);
  };
  const officeLinkTools = talkingTo && (
    <div className="mb-2">
      <button type="button" className="rounded-full bg-white/10 px-3 py-1.5 text-xs" onClick={() => {
        const link = campusDeskLink(talkingTo.id);
        if (link) setShareLink(new URL(link, window.location.origin).href);
      }}>رابط المكتب</button>
    {shareLink && <input aria-label="رابط المكتب للمشاركة" dir="ltr" readOnly value={shareLink}
      onFocus={event => event.currentTarget.select()}
      className="mb-2 w-full min-w-0 rounded-xl bg-white/10 p-2 text-sm" />}
    </div>
  );
  const dialogueShortcuts = talkingTo && <>
  {talkingTo.id === "reception" && !data?.staffSummary && (
    <div className="mb-3">
      <div className="grid gap-2">
        {visits.map(v => (
          <div className="flex gap-1.5" key={v.id}>
            <button type="button" onClick={() => visit(v.id, true)} className="flex-1 rounded-xl border border-teal-300/25 bg-teal-900 px-2 py-2 text-sm font-bold hover:bg-teal-700">{v.label}</button>
            {status === "ready" && <button type="button" onClick={() => move(deskFor(v.id)?.id ?? "reception",true)} className="rounded-xl bg-white/10 px-3 text-xs text-amber-100">دلّني مشيًا</button>}
          </div>
        ))}
      </div>
    </div>
  )}
  <div className="flex flex-wrap gap-2">
    {talkingTo.id !== "reception" && (
      <button type="button" onClick={() => visit("reception")} className="rounded-full px-3 py-2 text-sm text-amber-200">خدمة أخرى من الاستقبال</button>
    )}
    {talkingTo.id === "admissions-officer" && <button type="button" onClick={() => visit("pay")} className="rounded-full bg-teal-800 px-3 py-2 text-sm">انتقل إلى مسؤولة الدفع</button>}
    {talkingTo.id === "academic-supervisor" && <button type="button" onClick={() => visit("contact")} className="rounded-full bg-teal-800 px-3 py-2 text-sm">اصعد إلى مكتب المشرف</button>}
  </div>
  </>;
  const showVisitNav = status === "ready" && !talkingTo && !showMap;
  const interestCard=data?.cards.find(c=>c.label==="فتح طلب الالتحاق" && c.programId===interest);
  const arrived=!!destination && (nearId===destination.id || hall===destination.id || (inLibrary && destination.id==="library") || (directorZone!=="outside" && destination.id==="director-office"));
  const nearbyHall = nearbyCampusHall(hall, halls, hidden);
  const hallLabel = nearbyHall?.role;

  const localTasks = (destination:string,selectedId?:string) => todayRead.status==="ready" &&
    <HallTodayTasks tasks={todayRead.snapshot.tasks} destination={destination} programId={selectedId}
      staff={todayViewer==="admin" || todayViewer==="supervisor"}/>;
  const todayBadge = !activity && !service && !library && !talkingTo && !showMap && !todayBusy && !todayManual &&
    <TodayTasksBadge viewer={todayViewer} directoryMode={simpleView}
          state={todayRead.status==="ready" ? {status:"ready",tasks:todayRead.snapshot.tasks} : {status:todayRead.status}}
          onRetry={refreshToday} onWalkSelf={(task,target)=>chooseTodayWalk(task,target,false)}
          onWalkAuto={(task,target)=>chooseTodayWalk(task,target,true)}/>;

  return (
    <main dir="rtl" data-campus-live={status==="ready" ? "" : undefined} className="fixed inset-0 overflow-hidden bg-[#0c1424] font-cairo text-white">
      {!activity && !service && !talkingTo && !showMap && (todayNotice || todayManual || todayBusy) &&
        <aside className="absolute bottom-28 left-3 z-[65] max-w-[min(85vw,22rem)] space-y-2 rounded-xl bg-slate-950 p-3 text-sm">
          {!!todayNotice && <p role="status">{todayNotice}</p>}
          {!todayBusy && todayManual && (simpleView || arrived) &&
            <button type="button" className="mx-1 min-h-11 rounded bg-teal-800 px-3" onClick={verifyManualToday}>
              {simpleView?"افتح من الدليل":"تحقّق وافتح المهمة"}
            </button>}
          <button type="button" className="min-h-11 px-3 underline" onClick={stopTodayGuide}>{todayManual||todayBusy?"إلغاء دليل المهمة":"إغلاق"}</button>
        </aside>}
      {returnNotice&&!activity&&!service&&!talkingTo&&<div role="status" className="absolute inset-x-3 top-3 z-[95] rounded-xl bg-slate-950 p-3 text-white">
        {returnNotice}
        <button className="mx-2 min-h-11 rounded-lg bg-teal-700 px-3" onClick={()=>{reportReturn("");retry();openStop(halls.find(h=>h.id==="lecture-hall")!);}}>قاعة المحاضرات</button>
        <button className="min-h-11 px-3" onClick={()=>{forgetLectureSeat();reportReturn("");}}>إغلاق</button>
      </div>}
      <div className={talkingTo || showMap || status === "loading" ? "hidden" : "absolute bottom-16 right-3 z-50 flex flex-col items-end gap-2"}>
        <CampusAmbience quiet={!!talkingTo || !!service || !!library || !!activity || status === "loading"} />
        {status === "ready" && <button type="button" className="rounded-full bg-[#e7ce9d] px-3 py-2 text-xs font-black text-[#132443]" onClick={() => openLibrary("research")}>{inLibrary ? "تصفّح الرفوف" : "المكتبة العامة"}</button>}
        {!hidden.includes("study-hall") && status === "ready" && <button type="button" className="rounded-full bg-teal-800 px-3 py-2 text-xs font-black text-white" onClick={() => openStop(studyStop)}>قاعة المذاكرة</button>}
      </div>
       {activity && door?.access!=="enter" ?
        <dialog ref={mountDoor} aria-label="دخول القاعة" dir="rtl" onCancel={event => { event.preventDefault(); leaveHall(); }}
          className="m-auto w-[min(calc(100vw-2.5rem),28rem)] max-h-[85dvh] rounded-2xl bg-transparent backdrop:bg-black/70">
          <div className="space-y-4 rounded-2xl bg-white p-6 text-slate-900">
            <button className="p-3" onClick={leaveHall}>عودة للمقر ×</button>
            {door?.access==="door" ? <><p>{door.message}</p>
              {(activity==="lecture-hall" || activity==="meetings") && data &&
                <CampusSchedule rows={studentSchedule(data,chosen)} office={activity==="lecture-hall" && chosen?.humanSupervisor ? ()=>{
                  pickDoorProgram(chosen.id);selectProgram(chosen.id);enterSession("");apiRef.current?.wing("meetings");setActivity("meetings");
                }:undefined}/>}
              {alternate && chosen ? <button type="button" className="min-h-11 w-full rounded-xl bg-teal-800 p-3 text-white" onClick={()=>{
                pickDoorProgram(chosen.id);
                selectProgram(chosen.id);
                enterSession("");
                apiRef.current?.wing(alternate.id);
                setActivity(alternate.id);
              }}>{alternate.label}</button> : activity==="research-centre" ? <button className="p-3" onClick={()=>{leaveHall();openLibrary("research")}}>تصفّح الأبحاث المنشورة</button> :
              <div ref={doorAction}>
                <InRoomAction className="block rounded-xl bg-teal-800 p-3 text-center text-white" href={door.href} label={door.label}
                  onReturn={() => {
                    const link = doorAction.current?.querySelector("a");
                    requestAnimationFrame(() => link?.focus({preventScroll:true}));
                  }}/>
              </div>}</> :
              !data ? <button onClick={retry}>تحديث بيانات الحساب</button> :
              <><p>اختر البرنامج لدخول القاعة</p>{data.programs.filter(p=>campusDoor(activity,data,p).access!=="hidden").map(p=>
                <button key={p.id} className="block w-full rounded-xl bg-teal-800 p-3 text-white" onClick={()=>{pickDoorProgram(p.id);selectProgram(p.id)}}>{campusProgramLabel(p)}</button>)}</>}
          </div>
        </dialog> : activity==="study-hall" ? <StudyRoom today={localTasks(activity,chosen?.id)} close={()=>{leaveHall();retry()}} programId={chosen?.study ? chosen.id : undefined} onActivitySaved={()=>{refreshToday();retryAfterService();}}/> : activity && <Hall today={localTasks(activity,chosen?.id)} office={live} initialSession={initialSession} tickets={hub?.tickets} news={hub?.news?.[activity]} id={activity} close={leaveHall} data={hallData} openService={setService} library={shelf=>{leaveHall();openLibrary(shelf);}} choose={(id,selected)=>{leaveHall();if(selected)selectProgram(selected);move(id,false);}} interest={chooseInterest} onActivitySaved={()=>{refreshToday();retryAfterService();}} />}
      {library && <CampusLibrary start={library} close={() => {
        setLibrary(null);
        if (!talkingTo) {
          apiRef.current?.setPaused(false);
          restoreVisitFocus(directoryLibrary.current);
        }
      }} />}
      {service && <CampusService service={service} close={() => { setService(null); if(talkingTo) retryAfterService(); else retry(); if(!talkingTo && !activity && !library){apiRef.current?.setPaused(false);restoreVisitFocus();} }} />}
      {/* Site announcements belong to the platform shell, not to a
          full-screen 3D room: hidden here, in campus code only. The root
          layout itself is untouched — see docs/campus-preview.md. */}
      <style>{`.site-announcements-shell { display: none !important; }`}</style>
      {!chooseDirectory && <canvas
        key={sceneAttempt}
        ref={canvasRef}
        className="absolute inset-0 h-full w-full touch-none focus-visible:outline focus-visible:-outline-offset-4 focus-visible:outline-sky-200"
        aria-label="مقر الأكاديمية ثلاثي الأبعاد القابل للتجول"
        tabIndex={status === "ready" && !talkingTo && !showMap ? 0 : -1}
        aria-keyshortcuts="W A S D Q E ArrowUp ArrowDown ArrowLeft ArrowRight F Enter"
        onKeyDown={event => {
          if (status !== "ready" || talkingTo || showMap || !near || event.repeat || !isCampusTalkKey(event.nativeEvent)) return;
          event.preventDefault();
          openDialogue(near);
        }}
      />}

      {status==="ready" && <dialog ref={liftDialog} dir="rtl" aria-labelledby="lift-title"
        className="m-auto w-[min(92vw,360px)] max-h-[90dvh] overflow-y-auto rounded-3xl border border-amber-200/40 bg-[#10233a] p-4 text-white shadow-2xl backdrop:bg-slate-950/70"
        onClose={()=>{
          if (!showMap && !talkingTo && !activity && !library && !service) {
            apiRef.current?.setPaused(false);
            canvasRef.current?.focus({preventScroll:true});
          }
        }}>
        <div className="mb-3 flex items-center justify-between">
          <h2 id="lift-title" className="font-black text-amber-200">المصعد · اختر الطابق</h2>
          <button type="button" className="rounded-xl bg-white/10 px-3 py-2 text-sm" onClick={()=>liftDialog.current?.close()}>إغلاق ×</button>
        </div>
        {[2,1,0].map(i=>{
          const here=floorIndex===i;
          return <button type="button" key={i} disabled={here} aria-current={here?"location":undefined}
            aria-label={liftLandings[i].label} className={"mb-2 flex w-full items-center gap-3 rounded-xl border p-3 text-right text-sm font-bold "+(here?"border-amber-200 bg-amber-100/10 text-amber-100":"border-white/20 bg-teal-800 hover:bg-teal-700")}
            onClick={()=>{liftDialog.current?.close();goFloor(i);}}>
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-slate-950/50 text-lg">{["٠","١","٢"][i]}</span>
            <span className="flex-1">{liftLandings[i].label}
              {destination && floorOf(destination.id)===i && <small className="block">وجهتك · {destination.role}</small>}</span>
            <span>{here?"أنت هنا":i>floorIndex?"صعود ↑":"نزول ↓"}</span>
          </button>;
        })}
      </dialog>}

      {/* Header */}
      <header hidden={!!talkingTo || status !== "ready"} className="pointer-events-none absolute inset-x-0 top-0 z-20 flex [&[hidden]]:hidden items-start justify-between gap-2 p-2 sm:p-4">
        <div className="pointer-events-auto rounded-2xl border border-white/15 bg-[#0d1628]/90 px-2.5 py-1.5 sm:px-4 sm:py-2.5 shadow-xl">
          <h1 className="whitespace-nowrap text-[12px] font-black leading-tight sm:text-xl">مقر الأكاديمية الافتراضي</h1>
          <p className="text-[10px] leading-4 text-sky-200/90 sm:text-xs">
            {wing ? hallLabel || "الثاني · الأنشطة" : up ? directorZone !== "outside" ? "الأول · مكتب الدكتور محمد" : inLibrary ? "الأول · المكتبة العامة" : "الأول · الشؤون الأكاديمية" : roomLabel(room)} · معاينة تجريبية
          </p>
          <details className="mt-1 max-w-[11rem] text-[11px] leading-5 text-sky-100">
            <summary className="cursor-pointer">كيف أتجوّل؟</summary>
            <p>اضغط باب المصعد أو زر «المصعد» لاختيار الطابق. الخريطة تنقلك للمكاتب. على الجوال استخدم عصا المشي؛ وعلى الكمبيوتر ركّز على المشهد واستعمل الأسهم، ثم Enter للحديث.</p>
          </details>
        </div>
        <div className="pointer-events-auto flex flex-wrap justify-end gap-1.5">
          <button ref={mapButtonRef} type="button" aria-expanded={showMap} aria-controls={showMap ? "campus-map" : undefined} onClick={() => showMap ? closeMap() : openMap()} className="rounded-full bg-[#f5cf83] px-3 py-2 text-xs font-black text-slate-950 shadow-lg">
            الخريطة
          </button>
          <button type="button" onClick={enterDirectory} className="rounded-full border border-white/15 bg-[#0d1628]/90 px-2 py-1 text-[10px] font-bold sm:px-3.5 sm:py-2 sm:text-xs shadow-lg hover:bg-[#16233d]">
            العرض الخفيف
          </button>
          <button
            type="button"
            onClick={() => { const next = !overview; setOverview(next); apiRef.current?.setOverview(next); }}
            className="rounded-full border border-white/15 bg-[#0d1628]/90 px-2 py-1 text-[10px] font-bold sm:px-3.5 sm:py-2 sm:text-xs shadow-lg hover:bg-[#16233d]"
          >
            {overview ? "خلف الشخصية" : "علوي"}
          </button>
          <button
            type="button"
            onClick={() => { const next = !night; setNight(next); apiRef.current?.setNight(next); }}
            className="rounded-full border border-white/15 bg-[#0d1628]/90 px-2 py-1 text-[10px] font-bold sm:px-3.5 sm:py-2 sm:text-xs shadow-lg hover:bg-[#16233d]"
          >
            {night ? "نهاري" : "ليلي"}
          </button>
          <a href={exitHref} className="rounded-full border border-[#c9a45c]/50 bg-[#0d1628]/90 px-2 py-1 text-[10px] font-bold sm:px-3.5 sm:py-2 sm:text-xs text-[#e8cd96] shadow-lg hover:bg-[#16233d]">
            خروج
          </a>
        </div>
      </header>

      {contextRecovering && status === "ready" && (
        <div role="status" className="absolute inset-x-2 top-20 z-40 mx-auto w-fit max-w-[95%] rounded-xl bg-[#0d1628]/95 px-3 py-2 text-xs font-bold text-sky-100 sm:top-24">
          توقّف العرض ثلاثي الأبعاد لحظيًا، جارٍ استرداده…
        </div>
      )}
      {degraded.length > 0 && status === "ready" && !showMap && !talkingTo && (
        <div role="alert" className="absolute inset-x-2 top-20 z-30 mx-auto flex w-fit max-w-[95%] items-center gap-2 rounded-xl bg-[#2a1f08]/95 px-2 py-1 text-xs text-amber-100 sm:top-24">
          <span>
            {missingVisitor && !missingStaff && !missingReception && degraded.length === 1
              ? "تعذّر عرض شخصيتك" : `عناصر ناقصة (${degraded.length})`}
            {missingLabels && (missingStaff || missingReception) && <span className="block">{missingLabels}</span>}
          </span>
          {missingCharacters && <button type="button" disabled={retrying} onClick={async () => {
            setRetrying(true);
            try { await apiRef.current?.retryCharacters(); }
            finally { setRetrying(false); }
          }} className="rounded-full bg-amber-300 px-3 py-2 font-black text-[#241a05]">
            {retrying ? "جارٍ التحميل…" : "إعادة المحاولة"}
          </button>}
          {!missingCharacters || !missingVisitor ? <button type="button" disabled={retrying} onClick={retryScene}
            className={missingCharacters ? "rounded-lg px-2 py-1 text-amber-100 underline" : "rounded-full bg-amber-300 px-3 py-2 font-black text-[#241a05]"}>
            إعادة تشغيل المشهد
          </button> : null}
        </div>
      )}

      <div className={`pointer-events-none absolute inset-x-0 z-20 flex flex-col items-center gap-2 px-2 ${degraded.length ? "top-36" : "top-[104px] sm:top-24"}`}>
      <nav aria-label={showVisitNav ? "دليل الزيارة" : undefined}
        className="flex w-full flex-wrap items-center justify-center gap-1.5 text-xs font-bold [&_button]:pointer-events-auto sm:gap-2">
        {showVisitNav && <>
          {stairs && <div className="order-last flex w-full justify-center gap-2">
            {stairs && <button type="button" onClick={() => {setOverview(false); apiRef.current?.stairs(!up);}} className="rounded-xl bg-teal-800 p-3">{up ? "انزل الدرج" : "اصعد الدرج"}</button>}
          </div>}
          {!stairs && !destination && up && !wing && room === "lobby" && (
            <div className="order-last flex w-full justify-center gap-2">
              <button type="button" onClick={() => visit("contact")} className="rounded-xl bg-teal-900 px-4 py-2">المشرف</button>
              <button type="button" onClick={() => visit("lecture")} className="rounded-xl bg-teal-900 px-4 py-2">المحاضِرة</button>
            </div>
          )}
          <button type="button" className="rounded-full bg-[#eed29a] px-2.5 py-2.5 sm:px-4 text-[#132443] shadow-lg" onClick={() => visit("reception")}>ماذا تحتاج اليوم؟</button>
          <button type="button" aria-haspopup="dialog" className="rounded-full border border-amber-200/50 bg-[#102442] px-2.5 py-2.5 sm:px-4 shadow-lg" onClick={openLift}>المصعد ↕</button>
        </>}
        {data?.name && data.role !== "UNVERIFIED" && <div className="pointer-events-auto text-xs">
          <Office key={data.name} view="campus" campus program={program?.id} desk={talkingTo?.id} map={showMap} onSnapshot={updateLive}
            hide={!showVisitNav || !!activity || !!library || !!service}/>
        </div>}
      </nav>
        {showVisitNav && todayBadge}
      </div>
      {showMap && <CampusMap hidden={hidden} counts={live?.counts} api={apiRef} close={closeMap} choose={openStop} onAutoWalk={walkToDirectorOffice} current={destination} canWalk={status==="ready"}/>}
      {(directorWalkBusy || directorWalkNotice) && !showMap && !talkingTo && (
        <aside aria-label="حالة الوصول إلى مكتب الدكتور محمد" role="status"
          className="absolute bottom-28 left-3 z-[68] max-w-[min(88vw,24rem)] space-y-2 rounded-xl border border-amber-200/40 bg-[#0d1628]/95 p-3 text-sm shadow-2xl">
          <p className="font-bold text-amber-100">{directorWalkNotice || "جارٍ الوصول…"}</p>
          <div className="flex flex-wrap gap-2">
            {directorWalkBusy && (
              <button type="button" onClick={cancelDirectorWalk}
                className="min-h-10 rounded-lg bg-red-900/80 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-800">
                إلغاء الوصول
              </button>
            )}
            {!directorWalkBusy && status === "ready" && (
              <button type="button" onClick={() => { apiRef.current?.directorOffice("door"); setDirectorWalkNotice(""); setDirectorPanelOpen(true); }}
                className="min-h-10 rounded-lg bg-teal-800 px-3 py-1.5 text-xs font-bold text-white">
                عرض مدخل المكتب
              </button>
            )}
            <button type="button" onClick={cancelDirectorWalk}
              className="min-h-10 rounded-lg bg-white/10 px-3 py-1.5 text-xs text-white/90">
              إغلاق
            </button>
          </div>
        </aside>
      )}
      {directorVisible && !showMap && !talkingTo && !activity && !library && !service && (
        <aside aria-label="مكتب الدكتور محمد — مدير الأكاديمية"
          className="absolute inset-x-3 bottom-4 z-[66] mx-auto max-h-[68dvh] max-w-md overflow-y-auto rounded-2xl border border-[#c9a45c]/70 bg-[#0d1628] p-4 text-sm text-white shadow-2xl sm:inset-x-auto sm:right-4">
          <div className="mb-2 flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-bold text-amber-200">
                {simpleView
                  ? "الدليل الخفيف (بلا عرض ثلاثي الأبعاد)"
                  : directorZone === "inside"
                    ? "داخل مكتب الدكتور محمد"
                    : "عند باب مكتب الدكتور محمد — الطابق الأول"}
              </p>
              <h2 className="text-base font-black">مكتب الدكتور محمد — مدير الأكاديمية</h2>
            </div>
            <button type="button" onClick={() => setDirectorPanelOpen(false)}
              className="min-h-9 rounded-full bg-white/10 px-3 text-xs font-bold">
              إخفاء
            </button>
          </div>
          <p className="mb-3 rounded-xl bg-white/5 p-2.5 text-xs leading-5 text-sky-100">
            إظهار اللافتة أو دخول الغرفة المرئية لا يمنح صلاحية مقابلة ولا يسجّل حضورًا.
            {!simpleView && " الشخصية التمثيلية داخل المكتب ليست صورة حقيقية للدكتور محمد."}
          </p>
          {!directorEnabled ? (
            <p className="mb-3 rounded-xl bg-amber-950/70 p-2.5 text-xs text-amber-100">
              بوابة المقابلات الرسمية لمكتب الدكتور محمد مغلقة في هذه البيئة حاليًا. يمكنك العودة إلى الاستقبال أو مراجعة المكتب المختص.
            </p>
          ) : !data?.name || data.role === "UNVERIFIED" ? (
            <div className="mb-3 space-y-2 rounded-xl bg-white/5 p-3 text-xs">
              <p>الدخول للمقابلة وقراءة القضايا يتطلب حسابًا موثقًا ويتحقق منه الخادم مباشرة.</p>
              <a href="/auth" className="inline-flex min-h-10 items-center rounded-lg bg-amber-300 px-3 font-black text-slate-950">تسجيل الدخول</a>
            </div>
          ) : data.role === "ADMIN" ? (
            <div className="mb-3 space-y-2 rounded-xl bg-white/5 p-3 text-xs">
              <p>بصفتك إدارة، يمكنك مراجعة التوصيات المرفوعة واعتمادها (دون تنفيذ تلقائي) أو معاينة خيارات العرض الرقمي/Anam.</p>
              <div className="flex flex-wrap gap-2">
                <a href="/admin?tab=director-recommendations" className="inline-flex min-h-10 items-center rounded-lg bg-teal-700 px-3 font-bold text-white">مراجعة واعتماد التوصيات</a>
                <a href="/campus/director/preview" className="inline-flex min-h-10 items-center rounded-lg bg-amber-300 px-3 font-black text-slate-950">معاينة الإدارة وخيارات العرض</a>
              </div>
            </div>
          ) : data.role === "SUPERVISOR" ? (
            <div className="mb-3 space-y-2 rounded-xl bg-white/5 p-3 text-xs">
              {directorCheck.status === "loading" && <p role="status">جارٍ التحقق من صلاحية المكتب لهذا الحساب…</p>}
              {directorCheck.status === "ready" && (directorCheck.eligible || directorCheck.hasBooking) && (
                <p>توجد حالة مؤهلة أو موعد مسجّل لهذا الحساب لدى الخادم. التحقق الكامل والمحادثة الكتابية مع المراجع البشري داخل الخدمة الرسمية.</p>
              )}
              {directorCheck.status === "ready" && !directorCheck.eligible && !directorCheck.hasBooking && !data.supervisorDirectorAccess && (
                <p>لا توجد حاليًا حالة مقترح مرفوض مؤهلة أو تعيين مراجعة لهذا الحساب. تواصل مع الإدارة إذا كانت هناك حالة بحاجة للنظر.</p>
              )}
              <div className="flex flex-wrap gap-2">
                <a href="/campus/director" className="inline-flex min-h-10 items-center rounded-lg bg-teal-700 px-3 font-bold text-white">بوابة مكتب الدكتور محمد</a>
                <a href="/campus/director/recommendations" className="inline-flex min-h-10 items-center rounded-lg bg-white/15 px-3 font-bold text-white">واجهة المراجع البشري والتوصيات</a>
              </div>
            </div>
          ) : (
            <div className="mb-3 space-y-2 rounded-xl bg-white/5 p-3 text-xs">
              {directorCheck.status === "loading" && <p role="status">جارٍ التحقق من أهلية الحساب لدى الخادم…</p>}
              {directorCheck.status === "error" && <p role="alert">تعذّر التحقق الآن. أعد المحاولة من البوابة الرسمية.</p>}
              {directorCheck.status === "ready" && (directorCheck.eligible || directorCheck.hasBooking) ? (
                <>
                  <p className="font-bold text-emerald-200">
                    {directorCheck.hasBooking
                      ? "لديك موعد مسجّل لدى مكتب الدكتور محمد. افتح الخدمة الرسمية لمتابعة الانتظار أو المقابلة الكتابية مع المراجع البشري."
                      : "يوجد قرار رفض موثّق مؤهل للحجز. لا تُعرض تفاصيل القضية هنا حفاظًا على الخصوصية."}
                  </p>
                  <a href="/campus/director" className="inline-flex min-h-10 items-center rounded-lg bg-amber-300 px-3 font-black text-slate-950">فتح بوابة الحجز والمقابلة الرسمية</a>
                </>
              ) : directorCheck.status === "ready" ? (
                <>
                  <p>لا توجد حاليًا قضية رفض موثّقة مؤهلة لهذا الحساب. الخطوة التالية: راجع المكتب المختص بحالتك أو الاستقبال.</p>
                  <a href="/campus/director" className="inline-flex min-h-10 items-center rounded-lg bg-white/15 px-3 font-bold text-white">التحقق من البوابة الرسمية</a>
                </>
              ) : null}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {status === "ready" && directorZone === "door" && (
              <button type="button" onClick={() => walkToDirectorOffice()}
                className="min-h-10 rounded-lg bg-teal-700 px-3 text-xs font-bold text-white">
                ادخل المكتب (معاينة الغرفة)
              </button>
            )}
            {status === "ready" && directorZone === "inside" && (
              <button type="button" onClick={exitDirectorToDoor}
                className="min-h-10 rounded-lg bg-teal-700 px-3 text-xs font-bold text-white">
                الخروج إلى الممر
              </button>
            )}
            <button type="button" onClick={() => {
              cancelDirectorWalk();
              setDirectorPanelOpen(false);
              if (status === "ready") {
                apiRef.current?.teleport("lobby");
                setDirectorZone("outside");
              }
            }} className="min-h-10 rounded-lg border border-white/20 px-3 text-xs text-white/90">
              العودة إلى البهو
            </button>
          </div>
        </aside>
      )}
      {status==="ready" && !talkingTo && !showMap && <>
        {destination && <Navigator api={apiRef} stop={destination} open={openMap} arrived={arrived} goFloor={()=>goFloor(floorOf(destination.id))} cancel={stopTodayGuide}/>}
        {wing && !activity && !destination && hall==="lecture-hall" && data?.name && data.programs.some(p=>campusDoor(hall,data,p).access==="enter") && <LectureDoor enter={(id,matchedProgramId)=>{
          const target=data.programs.find(p=>(!matchedProgramId || p.id===matchedProgramId) && campusDoor("lecture-hall",data,p).access==="enter");
          if(!target)return;
          openStop(halls[0]);
          pickDoorProgram(target.id);
          selectProgram(target.id);
          enterSession(id);
          apiRef.current?.wing("lecture-hall");
        }}/>}
        {wing && <button type="button" className="absolute bottom-[22%] left-1/2 z-20 -translate-x-1/2 rounded-xl bg-teal-800 px-4 py-3 text-xs font-bold" onClick={()=>nearbyHall?openStop(nearbyHall):openMap()}>{nearbyHall?"دخول · "+nearbyHall.role:"دليل القاعات"}</button>}
      </>}
      {status === "loading" && (
        <div className="absolute inset-0 z-40 grid place-items-center bg-[#0c1424]">
          <div className="w-[min(320px,84vw)] text-center">
            <div className="mx-auto mb-5 grid h-20 w-20 place-items-center rounded-full border-2 border-[#c9a45c]/70 bg-[#13203c] text-sm font-black tracking-widest text-[#e8cd96] shadow-2xl">
              AACT
            </div>
            <p className="text-lg font-black">جارٍ تجهيز مقر الأكاديمية…</p>
            <p className="mt-1 text-sm text-white/60">الخامات والأشخاص والأثاث، ثم يفتح الباب</p>
            <div
              className="mt-5 h-2 overflow-hidden rounded-full bg-white/10"
              role="progressbar"
              aria-valuenow={Math.round(progress * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="تقدم تحميل المقر"
            >
              <div
                className="h-full rounded-full bg-[#c9a45c] transition-[width] duration-300"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </div>
            <p className="mt-2 text-xs font-bold text-[#e8cd96]">{Math.round(progress * 100)}%</p>
          </div>
        </div>
      )}

      {simpleView && !talkingTo && (
        <section className="absolute inset-0 z-40 overflow-y-auto bg-[#0c1424] p-4 pt-5">
          <div className="mx-auto max-w-xl">
            {/* Async reads must not insert rows between pointer down and click.
                Keep the badge alongside the existing exit/logo column. */}
            <div className="mb-2 flex min-h-32 items-start gap-2">
              <div className="shrink-0">
                <a href={exitHref} className="mb-3 inline-block rounded-full bg-white/10 px-4 py-2">خروج</a>
                <span aria-hidden="true" className="block h-12 w-12 bg-contain bg-center bg-no-repeat" style={{ backgroundImage: "url(/aact-logo.png)" }} />
              </div>
              <div className="flex min-w-0 flex-1 justify-center">{todayBadge}</div>
            </div>
            <h2 ref={fallbackTitleRef} tabIndex={-1} className="mb-1 text-lg font-black">{status === "simple" ? "دليل مكاتب الأكاديمية" : "تعذّر تشغيل العرض ثلاثي الأبعاد على هذا الجهاز"}</h2>
            <p className="mb-4 text-sm text-white/70">
              يمكنك استخدام الخدمات والحوار من دليل المكاتب.
              {status === "simple" ? "هذا العرض لا يحمّل الرسوميات الثلاثية. يمكنك تشغيل التجوّل إذا أردت." : "إذا عاد دعم الرسوميات، يمكنك إعادة تشغيل التجوّل الثلاثي الأبعاد."}
            </p>
            <div className="mb-3 grid grid-cols-2 gap-2">
              <button type="button" className="rounded-xl bg-teal-800 px-3 py-3 font-bold" onClick={openMap}>خريطة المقر والقاعات</button>
              {data?.name && (
                <button type="button" className="rounded-xl bg-teal-800 px-3 py-3 font-bold text-white"
                  onClick={() => window.dispatchEvent(new Event("campus-office"))}>
                  المكتب المباشر
                </button>
              )}
            </div>
            <button type="button" onClick={retryScene} className="mb-4 rounded-full bg-teal-800 px-4 py-2 font-bold">{status === "simple" ? "تشغيل التجوّل الثلاثي الأبعاد" : "إعادة تشغيل التجوّل"}</button>
            <button type="button" className="mb-4 block w-full rounded-xl border border-[#e8cd96]/60 bg-[#1a2c47] px-4 py-3 text-right font-bold text-amber-100"
              onClick={() => setDirectorPanelOpen(true)}>
              <b>مكتب الدكتور محمد — مدير الأكاديمية (الطابق الأول)</b>
              <span className="block text-xs font-normal text-sky-100">وصول عبر الدليل الخفيف (بلا عرض ثلاثي الأبعاد) — التحقق من الأهلية والموعد عبر الخدمة الرسمية</span>
            </button>
            <button ref={directoryLibrary} type="button" className="mb-4 block w-full rounded-xl bg-[#eed29a] px-4 py-3 font-bold text-slate-900" onClick={() => openLibrary("research")}>المكتبة العامة · الأبحاث والكتب وشروح الوحدات</button>
            {!hidden.includes("study-hall") && <button type="button" className="mb-4 block w-full rounded-xl bg-teal-800 px-4 py-3 font-bold text-white" onClick={() => openStop(studyStop)}>قاعة المذاكرة · من يذاكر الآن</button>}
            {[...CAMPUS_ROOMS, {id:"faculty", name:"الطابق الأول", tagline:"المشرفون والمحاضرون والامتحانات والبحوث"}].map((r) => (
              <div key={r.id} className="mb-3 rounded-2xl border border-white/12 bg-white/5 p-3">
                <h3 className="font-black">{r.name}</h3>
                <p className="mb-2 text-xs text-white/60">{r.tagline}</p>
                {directory.filter((p) => faculty.includes(p) ? r.id === "faculty" : p.room === r.id).map((p) => (
                  <button key={p.id} type="button" onClick={() => openDialogue(p)} className="mb-1.5 block w-full rounded-xl bg-[#16233d] px-3 py-2.5 text-right text-sm hover:bg-[#1d2f52]">
                    <b>{p.role}</b> <span className="text-white/60">— {p.specialty}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {status === "ready" && !talkingTo && (
        <>
          <p className="pointer-events-none absolute bottom-3 right-3 z-10 hidden max-w-[240px] rounded-xl bg-[#0d1628]/80 px-3 py-2 text-[11px] leading-5 text-white/75 sm:block">
            ركّز على المشهد بالنقر أو Tab · المشي: WASD أو الأسهم · التحدث: F أو Enter
          </p>
          <p className="pointer-events-none absolute bottom-3 right-3 z-10 rounded-xl bg-[#0d1628]/80 px-3 py-2 text-[11px] text-white/75 sm:hidden">
            العصا للمشي · اسحب للكاميرا
          </p>

          {near && !showMap && (
            <button
              type="button"
              onClick={() => openDialogue(near)}
              className="absolute bottom-28 [@media(max-height:420px)]:bottom-2 left-1/2 z-20 -translate-x-1/2 rounded-full border border-[#e8cd96] bg-[#1f6f8b] px-4 py-2.5 text-[13px] font-black shadow-2xl hover:bg-[#2787a8] sm:bottom-24"
            >
              <span className="block text-[11px] text-amber-100" aria-hidden="true">
                {near.id === "finance-scholarships" ? "مكتب الدفع والمنح" :
                  near.id === "admissions-officer" ? "مكتب القبول والتسجيل" : "المكتب الأقرب"}
              </span>
              تحدث مع {near.role}
            </button>
          )}

          {/* Touch joystick, physically bottom-left in both directions */}
          <div
            role="application"
            aria-label="عصا تحكم المشي"
            className="absolute bottom-4 left-4 z-20 h-24 w-24 touch-none rounded-full border border-white/25 bg-[#0d1628]/55 shadow-2xl sm:h-28 sm:w-28"
            onPointerDown={(e) => { joystickId.current = e.pointerId; e.currentTarget.setPointerCapture(e.pointerId); moveJoystick(e); }}
            onPointerMove={(e) => { if (joystickId.current === e.pointerId) moveJoystick(e); }}
            onPointerUp={endJoystick}
            onPointerCancel={endJoystick}
          >
            <div className="absolute inset-0 grid place-items-center text-[10px] font-bold text-white/45">امشِ</div>
            <div
              className="absolute left-1/2 top-1/2 h-11 w-11 rounded-full border border-[#e8cd96]/80 bg-[#24365c]/95 shadow-xl"
              style={{ transform: `translate(calc(-50% + ${knob.x * 26}px), calc(-50% + ${knob.y * 26}px))` }}
            />
          </div>
        </>
      )}

      {talkingTo && (
        <section
          className={`absolute inset-x-0 bottom-0 z-50 flex min-h-0 flex-col overflow-hidden rounded-t-3xl border-t border-[#c9a45c]/50 bg-[#0d1628]/98 shadow-2xl sm:inset-x-auto sm:bottom-4 sm:right-4 sm:w-[min(480px,calc(100vw-2rem))] sm:rounded-3xl sm:border ${collapsed?"":"max-h-[min(82dvh,740px)] sm:max-h-[min(88dvh,840px)]"}`}
          key={talkingTo.id}
          ref={dialogueRef}
          data-campus-conversation={collapsed?"closed":"open"}
          aria-label={`حوار ${talkingTo.role}`}
          onKeyDown={event => {
            if (event.key !== "Escape" || hasNativeKeyChord(event.nativeEvent)) return;
            event.preventDefault();
            closeDialogue();
          }}
        >
          <div className="campus-speaker-bar shrink-0 border-b border-white/10 bg-[#111e31] px-3 pt-3 sm:px-4">
          <div className="mb-2 flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-start gap-2.5">
              <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-teal-900 font-bold text-teal-100">{(profile?.name || talkingTo.role).trim().charAt(0)}</span>
              <div className="min-w-0">
              <h2 className="break-words text-base font-black sm:text-lg">{talkingTo.id === "advisor" && program?.supervisor ? program.supervisor : [profile?.name,talkingTo.role].filter(Boolean).join(" · ")}</h2>
              <p className="break-words text-xs text-sky-200/85">{talkingTo.specialty}</p>
              </div>
            </div>
            <button ref={closeButtonRef} type="button" onClick={() => closeDialogue()} className="min-h-10 max-w-[42%] shrink-0 rounded-full bg-white/10 px-3 text-xs font-bold hover:bg-white/20">
              {simpleView ? "العودة إلى الدليل" : "إغلاق والعودة للمشي"}
            </button>
          </div>
          <div className="mb-2 flex flex-wrap gap-2">
            <button type="button" aria-controls="campus-dialogue-content" aria-expanded={!collapsed}
              className="rounded-full bg-white/10 px-3 py-1.5 text-xs"
              onClick={() => setCollapsed(value => !value)}>{collapsed ? "إظهار بطاقة الحوار" : "طيّ بطاقة الحوار"}</button>
          </div>
          </div>
          <div id="campus-dialogue-content" className={collapsed?"hidden":"flex min-h-0 flex-1 flex-col"} hidden={collapsed}>
          {!data && <div className="min-h-0 overflow-y-auto px-3 py-2 sm:px-4">
            {officeLinkTools}
            <button type="button" onClick={openMap} className="mb-2 rounded-xl bg-white/10 p-2 text-xs">خريطة المقر والقاعات</button>
            {greeting && <p aria-live="polite" className="mb-3 text-sm leading-6">{greeting}</p>}
            {data === undefined && <p role="status" className="mb-2 text-xs">جارٍ قراءة الخدمات…</p>}
            {data === null && <ServiceFallback open={setService} />}
            {data === null && <button type="button" onClick={retry} className="mb-2 text-sm text-amber-100">تعذّر تحديث الخدمات · أعد المحاولة</button>}
            {dialogueShortcuts}
          </div>}
          {data && <CampusDesk checkingService={checkingService} today={localTasks(talkingTo.id,greetingProgram?.id)} greeting={greeting} context={<div className="py-2">
          {officeLinkTools}
          <button type="button" onClick={openMap} className="mb-2 rounded-xl bg-white/10 p-2 text-xs">خريطة المقر والقاعات</button>
          {hub?.news?.[talkingTo.id] && <p className="whitespace-pre-line rounded-lg bg-amber-100 p-2 text-slate-900">{hub.news[talkingTo.id]}</p>}
          {interestCard && <button type="button" className="mx-2 mb-2 rounded-xl border border-teal-400 p-2 text-xs" onClick={()=>{chooseInterest("");remember("");}}>اهتمام الزيارة · {interestCard.title} ×</button>}
          <p className="mb-2 text-xs leading-5 text-amber-200">
            {data?.name ? "أهلًا " + data.name + " · " : ""}{talkingTo.id === "advisor" && program?.supervisor ? "الرمز لا يمثّل هيئة مشرفك الحقيقي" : "دليل افتراضي"} · علامة ↗ تعني أن الوجهة تفتح في صفحة منفصلة.
          </p>
          {humanDesk&&data?.name&&<div className="mb-3 rounded-xl bg-teal-950 p-3 text-sm">
            <p>{staffMember?staffMember.name+' · '+modes[staffMember.mode]:'المكاتب البشرية'} · {staffMember?.mode==='offline'?'اترك رسالة أو اطلب موعدًا':'تواصل مع شخص'}</p>
            <button type="button" className="my-2 rounded-xl bg-white px-3 py-2 font-bold text-teal-950" onClick={()=>window.dispatchEvent(new Event('campus-office'))}>فتح المكتب المباشر</button>
            <p>الأسئلة والصوت في الدليل أدناه مع المساعد الذكي.</p>
          </div>}
          {data && data.programs.length > 1 && <select aria-label="اختر البرنامج" className="mb-2 w-full rounded-xl bg-[#24365c] p-2" value={program?.id ?? ""} onChange={e => selectProgram(e.target.value)}>
            <option value="">اختر برنامجك</option>
            {data.programs.map(p => <option key={p.id} value={p.id}>{campusProgramLabel(p)}</option>)}
          </select>}
          {talkingTo.id==="reception" && data && data.programs.length>1 && !program && <p role="status">اختر البرنامج أعلاه لأعرض مهامك وخطوتك التالية فيه.</p>}
          {directorEntry &&
            <button type="button" className="mb-2 min-h-11 rounded-xl border border-amber-200/50 px-3 text-sm" onClick={()=>setService({href:"/campus/director",label:"مكتب الدكتور محمد"})}>مكتب الدكتور محمد · {directorEntry}</button>}
          {talkingTo.id==="reception" && receptionData && (receptionData.programs.length<=1 || program) && <Reception enterLecture={id=>{
            const target=receptionData.programs[0];
            if(!data || !target || campusDoor("lecture-hall",data,target).access!=="enter")return;
            openStop(halls[0]);
            pickDoorProgram(target.id);
            enterSession(id);
            apiRef.current?.wing("lecture-hall");
          }} data={receptionData} openService={setService} choose={id=>move(id,false)} interest={chooseInterest}/>}
          {program && program.study && !applicant &&
            ["academic-supervisor", "advisor", "exams-appeals", "faculty-exams"].includes(talkingTo.id) &&
            <CampusAcademic key={program.id} programId={program.id} />}
          {data && !data.admin && data.role!=="UNVERIFIED" && <Review key={talkingTo.id} desk={talkingTo.id} tickets={hub?.tickets}/>}
          </div>} shortcuts={dialogueShortcuts} openHall={(room,walk)=>{
            openStop(room,walk,false,program?.id);
            if (!walk && program && !hidden.includes(room.id)) pickDoorProgram(program.id);
          }} profile={profile} key={JSON.stringify([dialogueGeneration, talkingTo.id, program?.id, program?.supervisor, topicId, greetingProgram?.id])} desk={talkingTo.id} data={data} program={program} openService={setService} openLibrary={openLibrary} verifyReplyAction={(href, proceed, denied, programId) => {
              account.verifyArrival(fresh => {
                if (campusReplyActionScopeUnchanged(href, data, fresh, programId)) proceed(); else denied();
              });
            }}
            interest={interestCard?.title} remember={remember} prior={prior} onInterest={chooseInterest} initialQuestion={topic?.question ?? forwarded} shortcutQuestion={shortcutQuestion} onShortcutConsumed={consumeShortcut} questions={talkingTo.topics.map(t => t.question)} move={move} canWalk={status === "ready"} />}
          </div>
        </section>
      )}
    </main>
  );
}
