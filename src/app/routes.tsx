import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, useLocation, useParams, type RouteObject } from "react-router";
import { AppShell } from "@/components/layout/AppShell";
import { RequireRole } from "@/components/layout/RequireRole";
import { RouteError } from "./RouteError";
import type { Role } from "@/domain/types";
import { isLiveApi } from "@/lib/runtime";
import { AuthGate, FullPageSpinner, GuestOnly, VisitorAllowed } from "@/session/LiveSession";

// Pages chargées à la demande : le bundle initial ne contient que la coquille.
const LearnerDashboard = lazy(() => import("@/pages/learner/Dashboard"));
const MyCourses = lazy(() => import("@/pages/learner/MyCourses"));
const Certificates = lazy(() => import("@/pages/learner/Certificates"));
const Mentoring = lazy(() => import("@/pages/learner/Mentoring"));
const MentoringAssignment = lazy(() => import("@/pages/learner/MentoringAssignment"));
const CertificateView = lazy(() => import("@/pages/learner/CertificateView"));
const Catalog = lazy(() => import("@/pages/Catalog"));
const CourseDetail = lazy(() => import("@/pages/CourseDetail"));
const LessonPlayer = lazy(() => import("@/pages/lesson/LessonPlayer"));
const ResumeCourse = lazy(() => import("@/pages/lesson/ResumeCourse"));
const Profile = lazy(() => import("@/pages/Profile"));
const Settings = lazy(() => import("@/pages/Settings"));
const Help = lazy(() => import("@/pages/Help"));
const NotFound = lazy(() => import("@/pages/NotFound"));
const StudioHome = lazy(() => import("@/pages/studio/StudioHome"));
const StudioCourses = lazy(() => import("@/pages/studio/StudioCourses"));
const StudioLessons = lazy(() => import("@/pages/studio/StudioLessons"));
const CourseEditor = lazy(() => import("@/pages/instructor/CourseEditor"));
const LessonEditor = lazy(() => import("@/pages/studio/LessonEditor"));
const LessonPreview = lazy(() => import("@/pages/studio/LessonPreview"));
const Students = lazy(() => import("@/pages/instructor/Students"));
const Mentees = lazy(() => import("@/pages/instructor/Mentees"));
const MenteeDetail = lazy(() => import("@/pages/instructor/MenteeDetail"));
const LearnerAgenda = lazy(() =>
  import("@/pages/mentoring/Agenda").then((m) => ({ default: m.LearnerAgenda })),
);
const TutorAgenda = lazy(() => import("@/pages/mentoring/Agenda").then((m) => ({ default: m.TutorAgenda })));
const AssignmentReview = lazy(() => import("@/pages/instructor/AssignmentReview"));
const Analytics = lazy(() => import("@/pages/instructor/Analytics"));
const AdminUsers = lazy(() => import("@/pages/admin/Users"));
const Moderation = lazy(() => import("@/pages/admin/Moderation"));
const Reports = lazy(() => import("@/pages/admin/Reports"));
const LearnerMessages = lazy(() =>
  import("@/pages/mentoring/Messages").then((m) => ({ default: m.LearnerMessages })),
);
const TutorMessages = lazy(() =>
  import("@/pages/mentoring/Messages").then((m) => ({ default: m.TutorMessages })),
);
const MessageReports = lazy(() => import("@/pages/admin/MessageReports"));
const AdminReviews = lazy(() => import("@/pages/admin/Reviews"));
const AdminPayments = lazy(() => import("@/pages/admin/Payments"));
const AuditLog = lazy(() => import("@/pages/admin/AuditLog"));
const Login = lazy(() => import("@/pages/auth/Login"));
const Register = lazy(() => import("@/pages/auth/Register"));
const ForgotPassword = lazy(() => import("@/pages/auth/ForgotPassword"));
const ResetPassword = lazy(() => import("@/pages/auth/ResetPassword"));
const VerifyEmail = lazy(() => import("@/pages/auth/VerifyEmail"));
const Mfa = lazy(() => import("@/pages/auth/Mfa"));
const VerifyCertificate = lazy(() => import("@/pages/VerifyCertificate"));

const guard = (role: Role | Role[], page: ReactNode) => <RequireRole role={role}>{page}</RequireRole>;
// Le Studio réunit les espaces formateur et administrateur.
const STUDIO: Role[] = ["instructor", "admin"];

/** Ancienne adresse déplacée dans le Studio : paramètres, requête et ancre conservés. */
function Moved({ to }: { to: string }) {
  const params = useParams();
  const { search, hash } = useLocation();
  const path = to.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name] ?? ""));
  return <Navigate to={path + search + hash} replace />;
}

const MOVED: [string, string][] = [
  ["instructor", "/studio"],
  ["instructor/courses", "/studio/courses"],
  ["instructor/courses/new", "/studio/courses/new"],
  ["instructor/courses/create", "/studio/courses/new"],
  ["instructor/courses/:courseId/edit", "/studio/courses/:courseId/edit"],
  ["instructor/students", "/studio/students"],
  ["instructor/analytics", "/studio/analytics"],
  ["admin", "/studio"],
  ["admin/users", "/studio/users"],
  ["admin/courses", "/studio/moderation"],
  ["admin/reports", "/studio/reports"],
  ["admin/reviews", "/studio/reviews"],
  ["admin/payments", "/studio/payments"],
  ["admin/audit", "/studio/audit"],
];

// Redirections des anciennes URL de la maquette.
function LegacyCourseRedirect() {
  const { id } = useParams();
  return <Navigate to={`/courses/${id}`} replace />;
}
function LegacyLessonRedirect() {
  const { id } = useParams();
  return <Navigate to={`/courses/${id}/learn`} replace />;
}

// Avec l'API réelle, l'application exige une session ; la démo n'a pas d'écran de connexion.
// Pages hors de la coquille : leur propre Suspense (chargement à la demande).
const standalone = (page: ReactNode) => <Suspense fallback={<FullPageSpinner />}>{page}</Suspense>;
const signedIn = (page: ReactNode) => (isLiveApi ? <AuthGate>{page}</AuthGate> : page);
const guest = (page: ReactNode) => standalone(<GuestOnly>{page}</GuestOnly>);
// Leçons publiques : consultables sans compte avec l'API réelle (aperçu).
const visitorAllowed = (page: ReactNode) => (isLiveApi ? <VisitorAllowed>{page}</VisitorAllowed> : page);

const authRoutes: RouteObject[] = isLiveApi
  ? [
      { path: "/login", element: guest(<Login />) },
      { path: "/register", element: guest(<Register />) },
      { path: "/forgot-password", element: guest(<ForgotPassword />) },
      { path: "/reset-password", element: standalone(<ResetPassword />) },
      { path: "/verify-email", element: standalone(<VerifyEmail />) },
      { path: "/mfa", element: standalone(<Mfa />) },
    ]
  : [];

const pageRoutes: RouteObject[] = [
  ...authRoutes,
  // Vérification publique d'un certificat : sans compte, dans les deux modes.
  { path: "/verify/:code", element: standalone(<VerifyCertificate />) },
  {
    // Aperçu d'une leçon du Studio : pleine page, réservé au formateur.
    path: "/studio/lessons/:lessonId/preview",
    element: standalone(signedIn(guard(STUDIO, <LessonPreview />))),
  },
  {
    // Le lecteur de leçon a sa propre mise en page plein écran ; ouvert aux visiteurs.
    path: "/courses/:courseId/learn/:lessonId",
    element: standalone(visitorAllowed(<LessonPlayer />)),
  },
  {
    element: signedIn(<AppShell />),
    children: [
      { index: true, element: guard("learner", <LearnerDashboard />) },
      { path: "my-courses", element: guard("learner", <MyCourses />) },
      { path: "certificates", element: guard("learner", <Certificates />) },
      { path: "certificates/:certificateId", element: <CertificateView /> },
      { path: "mentoring", element: guard("learner", <Mentoring />) },
      { path: "mentoring/agenda", element: guard("learner", <LearnerAgenda />) },
      { path: "mentoring/messages/:mentorshipId?", element: guard("learner", <LearnerMessages />) },
      { path: "mentoring/:assignmentId", element: guard("learner", <MentoringAssignment />) },
      { path: "catalog", element: <Catalog /> },
      { path: "courses/:courseId", element: <CourseDetail /> },
      { path: "courses/:courseId/learn", element: <ResumeCourse /> },
      { path: "profile", element: <Profile /> },
      { path: "settings", element: <Settings /> },
      { path: "help", element: <Help /> },

      { path: "studio", element: guard(STUDIO, <StudioHome />) },
      { path: "studio/courses", element: guard(STUDIO, <StudioCourses />) },
      { path: "studio/courses/new", element: guard(STUDIO, <CourseEditor />) },
      { path: "studio/courses/:courseId/edit", element: guard(STUDIO, <CourseEditor />) },
      { path: "studio/lessons", element: guard(STUDIO, <StudioLessons />) },
      { path: "studio/lessons/:lessonId", element: guard(STUDIO, <LessonEditor />) },
      { path: "studio/students", element: guard("instructor", <Students />) },
      // Un administrateur qui enseigne peut aussi accompagner (docs/adr/0011-tuteur-formateur-existant.md).
      { path: "studio/mentoring", element: guard(STUDIO, <Mentees />) },
      { path: "studio/mentoring/agenda", element: guard(STUDIO, <TutorAgenda />) },
      { path: "studio/mentoring/messages/:mentorshipId?", element: guard(STUDIO, <TutorMessages />) },
      { path: "studio/mentoring/:mentorshipId", element: guard(STUDIO, <MenteeDetail />) },
      {
        path: "studio/mentoring/:mentorshipId/assignments/:assignmentId",
        element: guard(STUDIO, <AssignmentReview />),
      },
      { path: "studio/analytics", element: guard("instructor", <Analytics />) },
      { path: "studio/moderation", element: guard("admin", <Moderation />) },
      { path: "studio/users", element: guard("admin", <AdminUsers />) },
      { path: "studio/reviews", element: guard("admin", <AdminReviews />) },
      { path: "studio/message-reports", element: guard("admin", <MessageReports />) },
      { path: "studio/payments", element: guard("admin", <AdminPayments />) },
      { path: "studio/reports", element: guard("admin", <Reports />) },
      { path: "studio/audit", element: guard("admin", <AuditLog />) },
      ...MOVED.map(([path, to]) => ({ path, element: <Moved to={to} /> })),

      { path: "course/:id", element: <LegacyCourseRedirect /> },
      { path: "lesson/:id", element: <LegacyLessonRedirect /> },

      { path: "*", element: <NotFound /> },
    ],
  },
];

// Page d'erreur commune : une erreur de rendu ou de chargement d'une page n'affiche plus l'écran
// anglais par défaut de React Router.
export const routes: RouteObject[] = pageRoutes.map((route) => ({ ...route, errorElement: <RouteError /> }));
