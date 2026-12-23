import { isLiveApi } from "@/lib/runtime";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { api } from "@/data/backend";
import type {
  AppointmentInput,
  AssignmentInput,
  CourseBulkAction,
  LessonBulkAction,
  StudioCourseQuery,
  StudioLessonQuery,
  LessonSave,
  AuditFilter,
  CourseDraft,
  ModerationDecision,
  ReportState,
  NewUserInput,
  ProfileInput,
  ReviewInput,
} from "@/data/api";
import type {
  MentoringSide,
  NotificationPreferences,
  QuizAnswer,
  Role,
  SubmissionDecision,
  UserStatus,
} from "@/domain/types";
import { useDemoSession } from "@/session/DemoSession";

// Hooks React Query : seul point d'accès des pages aux données.
// Après chaque mutation, toutes les requêtes sont invalidées : avec une base locale,
// c'est simple et garantit des chiffres cohérents sur tous les écrans.

export const keys = {
  catalog: (userId: string) => ["catalog", userId] as QueryKey,
  course: (courseId: string, userId: string) => ["course", courseId, userId] as QueryKey,
  lesson: (courseId: string, lessonId: string, userId: string) =>
    ["lesson", courseId, lessonId, userId] as QueryKey,
  playback: (lessonId: string, userId: string) => ["playback", lessonId, userId] as QueryKey,
  myCourses: (userId: string) => ["my-courses", userId] as QueryKey,
  certificates: (userId: string) => ["certificates", userId] as QueryKey,
  certificate: (id: string) => ["certificate", id] as QueryKey,
  certificateCheck: (code: string) => ["certificate-check", code] as QueryKey,
  comments: (lessonId: string) => ["comments", lessonId] as QueryKey,
  reviews: (courseId: string, userId: string) => ["reviews", courseId, userId] as QueryKey,
  notifications: (userId: string) => ["notifications", userId] as QueryKey,
  user: (id: string) => ["user", id] as QueryKey,
  learnerDashboard: (userId: string) => ["learner-dashboard", userId] as QueryKey,
  instructorCourses: (id: string) => ["instructor-courses", id] as QueryKey,
  instructorDashboard: (id: string) => ["instructor-dashboard", id] as QueryKey,
  instructorAnalytics: (id: string, months: number) => ["instructor-analytics", id, months] as QueryKey,
  instructorStudents: (id: string) => ["instructor-students", id] as QueryKey,
  courseDraft: (courseId: string) => ["course-draft", courseId] as QueryKey,
  studioLesson: (lessonId: string) => ["studio-lesson", lessonId] as QueryKey,
  studioCourses: (userId: string, q: StudioCourseQuery) => ["studio-courses", userId, q] as QueryKey,
  studioLessons: (userId: string, q: StudioLessonQuery) => ["studio-lessons", userId, q] as QueryKey,
  studioSearch: (userId: string, term: string) => ["studio-search", userId, term] as QueryKey,
  mentorships: (userId: string) => ["mentorships", userId] as QueryKey,
  myAssignments: (userId: string) => ["my-assignments", userId] as QueryKey,
  myAssignment: (userId: string, id: string) => ["my-assignment", userId, id] as QueryKey,
  appointments: (userId: string, side: MentoringSide) => ["appointments", userId, side] as QueryKey,
  conversations: (userId: string, side: MentoringSide) => ["conversations", userId, side] as QueryKey,
  messages: (userId: string, side: MentoringSide, mentorshipId: string) =>
    ["messages", userId, side, mentorshipId] as QueryKey,
  messageReports: (state: ReportState) => ["message-reports", state] as QueryKey,
  mentees: (userId: string) => ["mentees", userId] as QueryKey,
  givenAssignments: (userId: string, mentorshipId?: string) =>
    ["given-assignments", userId, mentorshipId ?? "all"] as QueryKey,
  givenAssignment: (userId: string, id: string) => ["given-assignment", userId, id] as QueryKey,
  adminDashboard: ["admin-dashboard"] as QueryKey,
  adminUsers: ["admin-users"] as QueryKey,
  moderation: ["moderation"] as QueryKey,
  adminReviews: ["admin-reviews"] as QueryKey,
  adminPayments: ["admin-payments"] as QueryKey,
  auditLog: (filter: AuditFilter) => ["audit-log", filter.action ?? "", filter.targetType ?? ""] as QueryKey,
  adminReports: (months: number) => ["admin-reports", months] as QueryKey,
};

function useInvalidateAll() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries();
}

/** Mutation qui rafraîchit toutes les données une fois terminée. */
function useAppMutation<TVars, TResult>(fn: (vars: TVars) => Promise<TResult>) {
  const invalidate = useInvalidateAll();
  return useMutation({ mutationFn: fn, onSuccess: () => invalidate() });
}

// ---------- Session ----------

export function useCurrentUser() {
  const { userId } = useDemoSession();
  return useQuery({ queryKey: keys.user(userId), queryFn: () => api.getUser(userId) });
}

// ---------- Apprenant ----------

export function useCatalog(enabled = true) {
  const { userId } = useDemoSession();
  return useQuery({ queryKey: keys.catalog(userId), queryFn: () => api.listCatalog(userId), enabled });
}

export function useCourse(courseId: string) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.course(courseId, userId),
    queryFn: () => api.getCourseDetail(courseId, userId),
  });
}

/** Contenu complet d'une leçon : contenu, quiz (sans les réponses avec l'API réelle), ressources. */
export function useLesson(courseId: string, lessonId: string, enabled = true) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.lesson(courseId, lessonId, userId),
    queryFn: () => api.getLesson(courseId, lessonId, userId),
    enabled,
  });
}

/** Source de la vidéo d'une leçon. Les URL signées expirent : pas de cache au-delà d'une heure. */
export function usePlayback(lessonId: string, enabled = true) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.playback(lessonId, userId),
    queryFn: () => api.getPlayback(lessonId),
    enabled,
    staleTime: 60 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
  });
}

/** Correction d'un quiz (côté serveur avec l'API réelle). Ne modifie aucune donnée : pas d'invalidation. */
export function useSubmitQuiz() {
  return useMutation({
    mutationFn: (v: { lessonId: string; answers: QuizAnswer[] }) =>
      api.submitQuizAttempt(v.lessonId, v.answers),
  });
}

export function useMyCourses() {
  const { userId } = useDemoSession();
  return useQuery({ queryKey: keys.myCourses(userId), queryFn: () => api.listMyCourses(userId) });
}

export function useLearnerDashboard() {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.learnerDashboard(userId),
    queryFn: () => api.getLearnerDashboard(userId),
  });
}

export function useCertificates() {
  const { userId } = useDemoSession();
  return useQuery({ queryKey: keys.certificates(userId), queryFn: () => api.listCertificates(userId) });
}

export function useCertificate(id: string) {
  return useQuery({ queryKey: keys.certificate(id), queryFn: () => api.getCertificate(id) });
}

export function useEnroll() {
  const { userId } = useDemoSession();
  return useAppMutation((courseId: string) => api.enroll(userId, courseId));
}

export function useStartCheckout() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { courseId: string; withdrawalWaiver: boolean }) =>
    api.startCheckout(userId, v.courseId, v.withdrawalWaiver),
  );
}

export function useSetLessonCompleted() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { courseId: string; lessonId: string; completed: boolean }) =>
    api.setLessonCompleted(userId, v.courseId, v.lessonId, v.completed),
  );
}

export function useSetLastLesson() {
  const { userId } = useDemoSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { courseId: string; lessonId: string }) =>
      api.setLastLesson(userId, v.courseId, v.lessonId),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.myCourses(userId) }),
  });
}

/** Vérification publique d'un certificat : utilisable sans session. */
export function useCertificateVerification(code: string) {
  return useQuery({
    queryKey: keys.certificateCheck(code),
    queryFn: () => api.verifyCertificate(code),
    retry: false,
  });
}

export function useDeleteComment() {
  const { userId } = useDemoSession();
  return useAppMutation((commentId: string) => api.deleteComment(userId, commentId));
}

export function useReviews(courseId: string) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.reviews(courseId, userId),
    queryFn: () => api.listReviews(courseId, userId),
  });
}

export function useSaveReview() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { courseId: string } & ReviewInput) =>
    api.saveMyReview(userId, v.courseId, { rating: v.rating, body: v.body }),
  );
}

export function useDeleteReview() {
  const { userId } = useDemoSession();
  return useAppMutation((courseId: string) => api.deleteMyReview(userId, courseId));
}

export function useComments(lessonId: string) {
  return useQuery({ queryKey: keys.comments(lessonId), queryFn: () => api.listComments(lessonId) });
}

export function useAddComment() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { lessonId: string; body: string; parentId?: string }) =>
    api.addComment(userId, v.lessonId, v.body, v.parentId),
  );
}

// ---------- Notifications et profil ----------

export function useNotifications() {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.notifications(userId),
    queryFn: () => api.listNotifications(userId),
    // Mode réel : les notifications créées par d'autres (réponses, avis) arrivent sans rechargement.
    refetchInterval: isLiveApi ? 60_000 : false,
  });
}

export function useMarkNotificationRead() {
  return useAppMutation((id: string) => api.markNotificationRead(id));
}

export function useMarkAllNotificationsRead() {
  const { userId } = useDemoSession();
  return useAppMutation(() => api.markAllNotificationsRead(userId));
}

export function useUpdateProfile() {
  const { userId } = useDemoSession();
  return useAppMutation((input: ProfileInput) => api.updateProfile(userId, input));
}

export function useUpdatePreferences() {
  const { userId } = useDemoSession();
  return useAppMutation((prefs: NotificationPreferences) => api.updatePreferences(userId, prefs));
}

// ---------- Formateur ----------

export function useInstructorCourses() {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.instructorCourses(userId),
    queryFn: () => api.listInstructorCourses(userId),
  });
}

export function useInstructorDashboard() {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.instructorDashboard(userId),
    queryFn: () => api.getInstructorDashboard(userId),
  });
}

export function useInstructorAnalytics(months: number) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.instructorAnalytics(userId, months),
    queryFn: () => api.getInstructorAnalytics(userId, months),
    placeholderData: (prev) => prev,
  });
}

export function useInstructorStudents() {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.instructorStudents(userId),
    queryFn: () => api.listInstructorStudents(userId),
  });
}

export function useSendMessage() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { toId: string; body: string }) =>
    api.sendMessageToLearner(userId, v.toId, v.body),
  );
}

export function useCourseDraft(courseId: string | undefined) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.courseDraft(courseId ?? "new"),
    queryFn: () => api.getCourseDraft(courseId as string, userId),
    enabled: Boolean(courseId),
    staleTime: Infinity,
  });
}

export function useSaveCourse() {
  const { userId } = useDemoSession();
  return useAppMutation((draft: CourseDraft) => api.saveCourse(userId, draft));
}

export function useStudioLesson(lessonId: string | undefined) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.studioLesson(lessonId ?? ""),
    queryFn: () => api.getStudioLesson(lessonId as string, userId),
    enabled: Boolean(lessonId),
    staleTime: Infinity,
  });
}

export function useSaveStudioLesson() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { lessonId: string; data: LessonSave }) =>
    api.saveStudioLesson(v.lessonId, userId, v.data),
  );
}

// ---------- Studio : listes ----------

export function useStudioCourses(q: StudioCourseQuery) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.studioCourses(userId, q),
    queryFn: () => api.listStudioCourses(userId, q),
    // Changer d'onglet ou de page garde l'ancienne liste affichée le temps du chargement.
    placeholderData: (prev) => prev,
  });
}

export function useStudioLessons(q: StudioLessonQuery) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.studioLessons(userId, q),
    queryFn: () => api.listStudioLessons(userId, q),
    placeholderData: (prev) => prev,
  });
}

export function useBulkStudioCourses() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { ids: string[]; action: CourseBulkAction }) =>
    api.bulkStudioCourses(userId, v.ids, v.action),
  );
}

export function useBulkStudioLessons() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { ids: string[]; action: LessonBulkAction }) =>
    api.bulkStudioLessons(userId, v.ids, v.action),
  );
}

export function useStudioSearch(term: string, enabled: boolean) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.studioSearch(userId, term),
    queryFn: () => api.studioSearch(userId, term),
    enabled: enabled && term.trim().length >= 2,
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
}

// ---------- Studio : planification et corbeille ----------

export type CourseAction = "publishNow" | "unschedule" | "trash" | "restore" | "delete";

const COURSE_ACTIONS = {
  publishNow: api.publishCourseNow,
  unschedule: api.unscheduleCourse,
  trash: api.trashCourse,
  restore: api.restoreCourse,
  delete: api.deleteCourse,
} satisfies Record<CourseAction, (userId: string, courseId: string) => Promise<unknown>>;

export function useCourseAction() {
  const { userId } = useDemoSession();
  return useAppMutation(async (v: { courseId: string; action: CourseAction }): Promise<void> => {
    await COURSE_ACTIONS[v.action](userId, v.courseId);
  });
}

export function useDuplicateCourse() {
  const { userId } = useDemoSession();
  return useAppMutation((courseId: string) => api.duplicateCourse(userId, courseId));
}

export function useArchiveCourse() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { courseId: string; archived: boolean }) =>
    api.setCourseArchived(userId, v.courseId, v.archived),
  );
}

// ---------- Accompagnement ----------

export function useMentorships() {
  const { userId } = useDemoSession();
  return useQuery({ queryKey: keys.mentorships(userId), queryFn: () => api.listMentorships(userId) });
}

export function useMyAssignments() {
  const { userId } = useDemoSession();
  return useQuery({ queryKey: keys.myAssignments(userId), queryFn: () => api.listMyAssignments(userId) });
}

export function useMyAssignment(assignmentId: string) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.myAssignment(userId, assignmentId),
    queryFn: () => api.getMyAssignment(userId, assignmentId),
  });
}

export function useAcceptMentorship() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { mentorshipId: string; adultConfirmed: boolean }) =>
    api.acceptMentorship(userId, v.mentorshipId, v.adultConfirmed),
  );
}

/** Refus d'une proposition ou fin de l'accompagnement, par l'élève ou par le tuteur. */
export function useEndMentorship(side: "tutor" | "learner") {
  const { userId } = useDemoSession();
  return useAppMutation((mentorshipId: string) =>
    side === "tutor"
      ? api.endMentorshipAsTutor(userId, mentorshipId)
      : api.endMentorshipAsLearner(userId, mentorshipId),
  );
}

export function useSubmitAssignment() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { assignmentId: string; body: string; link: string }) =>
    api.submitAssignment(userId, v.assignmentId, v.body, v.link),
  );
}

export function useCheckAssignment() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { assignmentId: string; completed: boolean }) =>
    api.checkAssignment(userId, v.assignmentId, v.completed),
  );
}

export function useMentees() {
  const { userId } = useDemoSession();
  return useQuery({ queryKey: keys.mentees(userId), queryFn: () => api.listMentees(userId) });
}

export function useProposeMentorship() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { learnerId: string; goal: string }) =>
    api.proposeMentorship(userId, v.learnerId, v.goal),
  );
}

/** Rendez-vous des 30 derniers jours et à venir. */
export function useAppointments(side: MentoringSide) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.appointments(userId, side),
    queryFn: () => {
      const from = new Date();
      from.setHours(0, 0, 0, 0);
      from.setDate(from.getDate() - 30);
      return api.listAppointments(userId, side, from.toISOString());
    },
  });
}

export function useProposeAppointment(side: MentoringSide) {
  const { userId } = useDemoSession();
  return useAppMutation((v: { mentorshipId: string; input: AppointmentInput }) =>
    api.proposeAppointment(userId, side, v.mentorshipId, v.input),
  );
}

export function useAnswerAppointment(side: MentoringSide) {
  const { userId } = useDemoSession();
  return useAppMutation((v: { appointmentId: string; accepted: boolean }) =>
    api.answerAppointment(userId, side, v.appointmentId, v.accepted),
  );
}

export function useCancelAppointment(side: MentoringSide) {
  const { userId } = useDemoSession();
  return useAppMutation((appointmentId: string) => api.cancelAppointment(userId, side, appointmentId));
}

export function useSetMeetingUrl(side: MentoringSide) {
  const { userId } = useDemoSession();
  return useAppMutation((v: { appointmentId: string; meetingUrl: string }) =>
    api.setMeetingUrl(userId, side, v.appointmentId, v.meetingUrl),
  );
}

/** Conversations, relues chaque minute avec l'API réelle. */
export function useConversations(side: MentoringSide) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.conversations(userId, side),
    queryFn: () => api.listConversations(userId, side),
    refetchInterval: isLiveApi ? 60_000 : false,
  });
}

/** Messages d'une conversation, relus toutes les 10 secondes tant qu'elle est ouverte à l'écran. */
export function useMessages(side: MentoringSide, mentorshipId: string) {
  const { userId } = useDemoSession();
  return useInfiniteQuery({
    queryKey: keys.messages(userId, side, mentorshipId),
    queryFn: ({ pageParam }) => api.listMessages(userId, side, mentorshipId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
    refetchInterval: isLiveApi ? 10_000 : false,
  });
}

/** Mutation de la messagerie : seules les conversations et les notifications sont relues. */
function useMessageMutation<TVars>(fn: (vars: TVars) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () =>
      Promise.all(
        ["conversations", "messages", "notifications"].map((key) =>
          qc.invalidateQueries({ queryKey: [key] }),
        ),
      ),
  });
}

export function useSendMentoringMessage(side: MentoringSide) {
  const { userId } = useDemoSession();
  return useMessageMutation((v: { mentorshipId: string; body: string }) =>
    api.sendMentoringMessage(userId, side, v.mentorshipId, v.body),
  );
}

export function useMarkConversationRead(side: MentoringSide) {
  const { userId } = useDemoSession();
  return useMessageMutation((v: { mentorshipId: string; messageId: string }) =>
    api.markConversationRead(userId, side, v.mentorshipId, v.messageId),
  );
}

export function useDeleteMessage(side: MentoringSide) {
  const { userId } = useDemoSession();
  return useMessageMutation((messageId: string) => api.deleteMessage(userId, side, messageId));
}

export function useReportMessage(side: MentoringSide) {
  const { userId } = useDemoSession();
  return useMessageMutation((v: { messageId: string; reason: string }) =>
    api.reportMessage(userId, side, v.messageId, v.reason),
  );
}

export function useMessageReports(state: ReportState) {
  return useQuery({ queryKey: keys.messageReports(state), queryFn: () => api.listMessageReports(state) });
}

/** Mutation et non requête : chaque lecture est inscrite au journal d'audit, donc jamais relancée seule. */
export function useOpenMessageReport() {
  return useAppMutation((reportId: string) => api.openMessageReport(reportId));
}

export function useResolveMessageReport() {
  return useAppMutation((v: { reportId: string; decision: "removed" | "dismissed" }) =>
    api.resolveMessageReport(v.reportId, v.decision),
  );
}

/** Sans `mentorshipId` : devoirs de tous les élèves suivis. */
export function useGivenAssignments(mentorshipId?: string) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.givenAssignments(userId, mentorshipId),
    queryFn: () => api.listGivenAssignments(userId, mentorshipId),
  });
}

export function useGivenAssignment(assignmentId: string) {
  const { userId } = useDemoSession();
  return useQuery({
    queryKey: keys.givenAssignment(userId, assignmentId),
    queryFn: () => api.getGivenAssignment(userId, assignmentId),
  });
}

/** Crée un devoir, ou modifie celui dont l'identifiant est donné. */
export function useSaveAssignment(mentorshipId: string) {
  const { userId } = useDemoSession();
  return useAppMutation((v: { assignmentId?: string; input: AssignmentInput }) =>
    v.assignmentId
      ? api.updateAssignment(userId, v.assignmentId, v.input)
      : api.createAssignment(userId, mentorshipId, v.input),
  );
}

/** Tout est rafraîchi sauf le devoir supprimé, qui répondrait « introuvable » avant le changement de page. */
export function useDeleteAssignment() {
  const { userId } = useDemoSession();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (assignmentId: string) => api.deleteAssignment(userId, assignmentId),
    onSuccess: (_, assignmentId) =>
      qc.invalidateQueries({
        predicate: (q) => !(q.queryKey[0] === "given-assignment" && q.queryKey[2] === assignmentId),
      }),
  });
}

export function useReviewAssignment() {
  const { userId } = useDemoSession();
  return useAppMutation((v: { assignmentId: string; decision: SubmissionDecision; feedback: string }) =>
    api.reviewAssignment(userId, v.assignmentId, v.decision, v.feedback),
  );
}

// ---------- Administration ----------

export function useAdminDashboard() {
  return useQuery({ queryKey: keys.adminDashboard, queryFn: api.getAdminDashboard });
}

export function useAdminUsers() {
  return useQuery({ queryKey: keys.adminUsers, queryFn: api.listUsers });
}

export function useCreateUser() {
  return useAppMutation((input: NewUserInput) => api.createUser(input));
}

export function useSetUserRole() {
  return useAppMutation((v: { userId: string; role: Role }) => api.setUserRole(v.userId, v.role));
}

export function useSetUserStatus() {
  return useAppMutation((v: { userId: string; status: UserStatus }) => api.setUserStatus(v.userId, v.status));
}

export function useModerationCourses() {
  return useQuery({ queryKey: keys.moderation, queryFn: api.listModerationCourses });
}

export function useModerateCourse() {
  return useAppMutation(
    (v: {
      courseId: string;
      decision: ModerationDecision;
      note?: string;
      youtubeIds?: { videoId: string; youtubeId: string }[];
    }) => api.moderateCourse(v.courseId, v.decision, v.note, v.youtubeIds),
  );
}

export function useAdminReviews() {
  return useQuery({ queryKey: keys.adminReviews, queryFn: () => api.listAdminReviews("all") });
}

export function useAdminPayments() {
  return useQuery({ queryKey: keys.adminPayments, queryFn: () => api.listAdminPayments() });
}

export function useRefundPayment() {
  return useAppMutation((v: { paymentId: string; reason: string }) =>
    api.refundPayment(v.paymentId, v.reason),
  );
}

export function useSetReviewHidden() {
  return useAppMutation((v: { reviewId: string; hidden: boolean; reason?: string }) =>
    api.setReviewHidden(v.reviewId, v.hidden, v.reason),
  );
}

export function useAuditLog(filter: AuditFilter) {
  return useQuery({ queryKey: keys.auditLog(filter), queryFn: () => api.listAuditLog(filter) });
}

export function useRequestCourseReview() {
  const { userId } = useDemoSession();
  return useAppMutation((courseId: string) => api.requestCourseReview(userId, courseId));
}

export function useAdminReports(months: number) {
  return useQuery({
    queryKey: keys.adminReports(months),
    queryFn: () => api.getAdminReports(months),
    placeholderData: (prev) => prev,
  });
}
