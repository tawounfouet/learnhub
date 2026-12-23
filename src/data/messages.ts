import type {
  Db,
  MentoringSide,
  Mentorship,
  MentorshipMessage,
  MentorshipStatus,
  MessageRemoval,
  MessageReport,
  ReportStatus,
} from "@/domain/types";
import { fullName } from "@/domain/selectors";
import { mutate, newId, query } from "./mockDb";
import { logAudit, NotFoundError, notify, publicUser, ValidationError, type PublicUser } from "./mockHelpers";

// Messagerie de la démo : mêmes règles que l'API (docs/API.md, section 6).

export interface MessageView {
  id: string;
  sender: MentoringSide;
  /** Vide si le message a été retiré. */
  body: string;
  createdAt: string;
  removedBy?: MessageRemoval;
  /** Signalé par la personne qui lit. */
  reported: boolean;
}

export interface MessagePageView {
  /** Les plus récents d'abord. */
  items: MessageView[];
  nextCursor?: string;
}

export interface ConversationView {
  mentorshipId: string;
  tutor: PublicUser;
  learner: PublicUser;
  /** `ended` : lecture seule. */
  status: MentorshipStatus;
  unreadCount: number;
  lastMessage?: MessageView;
}

export type ReportState = "open" | "resolved";

export interface MessageReportView {
  id: string;
  author: PublicUser;
  reporter: PublicUser;
  reason: string;
  status: ReportStatus;
  createdAt: string;
  resolvedAt?: string;
}

export interface MessageReportDetail extends MessageReportView {
  messageBody: string;
  messageSentAt: string;
  messageRemovedBy?: MessageRemoval;
}

// ---------- Aides ----------

const NEW_MESSAGE = "Nouveau message";

const path = (side: MentoringSide, id: string) =>
  `${side === "tutor" ? "/studio/mentoring" : "/mentoring"}/messages/${id}`;
const otherSide = (side: MentoringSide): MentoringSide => (side === "tutor" ? "learner" : "tutor");
const memberId = (link: Mentorship, side: MentoringSide) =>
  side === "tutor" ? link.tutorId : link.learnerId;

/** Le tuteur perd l'accès à la fin du lien ; l'élève garde la conversation en lecture. */
function canRead(link: Mentorship, side: MentoringSide, userId: string): boolean {
  return (
    memberId(link, side) === userId &&
    Boolean(link.acceptedAt) &&
    (side === "learner" || link.status === "active")
  );
}

function conversation(db: Db, mentorshipId: string, side: MentoringSide, userId: string): Mentorship {
  const link = db.mentorships.find((m) => m.id === mentorshipId);
  if (!link || !canRead(link, side, userId)) throw new NotFoundError("Conversation");
  return link;
}

function findMessage(db: Db, messageId: string, side: MentoringSide, userId: string): MentorshipMessage {
  const message = db.messages.find((m) => m.id === messageId);
  const link = db.mentorships.find((m) => m.id === message?.mentorshipId);
  if (!message || !link || !canRead(link, side, userId)) throw new NotFoundError("Message");
  return message;
}

function messagesOf(db: Db, mentorshipId: string): MentorshipMessage[] {
  return db.messages
    .filter((m) => m.mentorshipId === mentorshipId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function unreadFor(db: Db, link: Mentorship, side: MentoringSide): MentorshipMessage[] {
  const readAt = (side === "tutor" ? link.tutorReadAt : link.learnerReadAt) ?? "";
  return messagesOf(db, link.id).filter((m) => m.sender !== side && !m.removedBy && m.createdAt > readAt);
}

function view(db: Db, m: MentorshipMessage, side: MentoringSide): MessageView {
  return {
    id: m.id,
    sender: m.sender,
    body: m.body,
    createdAt: m.createdAt,
    removedBy: m.removedBy,
    reported: m.sender !== side && db.messageReports.some((r) => r.messageId === m.id),
  };
}

// ---------- Tuteur et élève ----------

/** Les accompagnements en cours d'abord, puis les échanges les plus récents. */
export function listConversations(userId: string, side: MentoringSide): Promise<ConversationView[]> {
  return query((db) =>
    db.mentorships
      .filter((link) => canRead(link, side, userId))
      .map((link) => ({ link, last: messagesOf(db, link.id).at(0) }))
      .filter(({ link, last }) => link.status === "active" || last)
      .sort(
        (a, b) =>
          a.link.status.localeCompare(b.link.status) ||
          (b.last?.createdAt ?? b.link.acceptedAt ?? "").localeCompare(
            a.last?.createdAt ?? a.link.acceptedAt ?? "",
          ),
      )
      .map(({ link, last }) => ({
        mentorshipId: link.id,
        tutor: publicUser(db, link.tutorId),
        learner: publicUser(db, link.learnerId),
        status: link.status,
        unreadCount: unreadFor(db, link, side).length,
        lastMessage: last && view(db, last, side),
      })),
  );
}

/** La démo renvoie toute la conversation ; l'API la découpe en pages de 50 messages. */
export function listMessages(
  userId: string,
  side: MentoringSide,
  mentorshipId: string,
  _cursor?: string,
): Promise<MessagePageView> {
  return query((db) => {
    const link = conversation(db, mentorshipId, side, userId);
    return { items: messagesOf(db, link.id).map((m) => view(db, m, side)) };
  });
}

export function sendMentoringMessage(
  userId: string,
  side: MentoringSide,
  mentorshipId: string,
  body: string,
): Promise<MessageView> {
  return mutate((db) => {
    const link = conversation(db, mentorshipId, side, userId);
    if (link.status !== "active") throw new ValidationError("Cet accompagnement est terminé.");
    const text = body.trim();
    if (!text || text.length > 2000)
      throw new ValidationError("Le message doit compter entre 1 et 2 000 caractères.");
    const other = otherSide(side);
    // Un seul avis tant que l'autre n'a pas lu, sans le texte du message.
    if (unreadFor(db, link, other).length === 0)
      notify(
        db,
        memberId(link, other),
        NEW_MESSAGE,
        `${fullName(publicUser(db, userId))} vous a écrit.`,
        path(other, link.id),
      );
    const message: MentorshipMessage = {
      id: newId("ms"),
      mentorshipId: link.id,
      sender: side,
      body: text,
      createdAt: new Date().toISOString(),
    };
    db.messages.push(message);
    return view(db, message, side);
  });
}

/** `messageId` : dernier message affiché. */
export function markConversationRead(
  userId: string,
  side: MentoringSide,
  mentorshipId: string,
  messageId: string,
): Promise<void> {
  return mutate((db) => {
    const link = conversation(db, mentorshipId, side, userId);
    const message = db.messages.find((m) => m.id === messageId && m.mentorshipId === link.id);
    if (!message) throw new NotFoundError("Message");
    const field = side === "tutor" ? "tutorReadAt" : "learnerReadAt";
    if (message.createdAt > (link[field] ?? "")) link[field] = message.createdAt;
    if (unreadFor(db, link, side).length === 0)
      db.notifications = db.notifications.filter(
        (n) => !(n.userId === userId && n.title === NEW_MESSAGE && n.link === path(side, link.id)),
      );
  });
}

export function deleteMessage(userId: string, side: MentoringSide, messageId: string): Promise<void> {
  return mutate((db) => {
    const message = findMessage(db, messageId, side, userId);
    if (message.sender !== side)
      throw new ValidationError("Vous ne pouvez supprimer que vos propres messages.");
    if (message.removedBy) return;
    message.body = "";
    message.removedBy = "author";
  });
}

export function reportMessage(
  userId: string,
  side: MentoringSide,
  messageId: string,
  reason: string,
): Promise<void> {
  return mutate((db) => {
    const message = findMessage(db, messageId, side, userId);
    if (message.sender === side)
      throw new ValidationError("Vous ne pouvez pas signaler votre propre message.");
    if (message.removedBy) throw new ValidationError("Ce message a déjà été retiré.");
    if (db.messageReports.some((r) => r.messageId === message.id))
      throw new ValidationError("Vous avez déjà signalé ce message.");
    const text = reason.trim();
    if (text.length < 5 || text.length > 500)
      throw new ValidationError("Le motif doit compter entre 5 et 500 caractères.");
    db.messageReports.push({
      id: newId("rp"),
      messageId: message.id,
      reason: text,
      messageBody: message.body,
      createdAt: new Date().toISOString(),
      status: "open",
    });
    for (const admin of db.users.filter((u) => u.role === "admin" && u.status === "active"))
      notify(
        db,
        admin.id,
        "Message signalé",
        "Un message de l'accompagnement a été signalé. Il attend votre décision.",
        "/studio/message-reports",
      );
  });
}

// ---------- Administration ----------

function reportContext(db: Db, report: MessageReport) {
  const message = db.messages.find((m) => m.id === report.messageId) as MentorshipMessage;
  const link = db.mentorships.find((m) => m.id === message.mentorshipId) as Mentorship;
  return { message, link };
}

function reportView(db: Db, report: MessageReport): MessageReportView {
  const { message, link } = reportContext(db, report);
  return {
    id: report.id,
    author: publicUser(db, memberId(link, message.sender)),
    reporter: publicUser(db, memberId(link, otherSide(message.sender))),
    reason: report.reason,
    status: report.status,
    createdAt: report.createdAt,
    resolvedAt: report.resolvedAt,
  };
}

function reportDetail(db: Db, report: MessageReport): MessageReportDetail {
  const { message } = reportContext(db, report);
  return {
    ...reportView(db, report),
    messageBody: report.messageBody,
    messageSentAt: message.createdAt,
    messageRemovedBy: message.removedBy,
  };
}

function findReport(db: Db, reportId: string): MessageReport {
  const report = db.messageReports.find((r) => r.id === reportId);
  if (!report) throw new NotFoundError("Signalement");
  return report;
}

/** Sans le texte des messages. À traiter : les plus anciens d'abord ; traités : les plus récents. */
export function listMessageReports(state: ReportState): Promise<MessageReportView[]> {
  return query((db) => {
    const rows = db.messageReports
      .filter((r) => (r.status === "open") === (state === "open"))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((r) => reportView(db, r));
    return state === "open" ? rows : rows.reverse();
  });
}

/** Affiche le message signalé ; chaque lecture est inscrite au journal d'audit. */
export function openMessageReport(reportId: string): Promise<MessageReportDetail> {
  return mutate((db) => {
    const report = findReport(db, reportId);
    logAudit(db, "message.view", "message_report", report.id);
    return reportDetail(db, report);
  });
}

export function resolveMessageReport(
  reportId: string,
  decision: "removed" | "dismissed",
): Promise<MessageReportDetail> {
  return mutate((db) => {
    const report = findReport(db, reportId);
    if (report.status !== "open") throw new ValidationError("Ce signalement est déjà traité.");
    const { message, link } = reportContext(db, report);
    report.status = decision;
    report.resolvedAt = new Date().toISOString();
    const reporterSide = otherSide(message.sender);
    if (decision === "removed" && !message.removedBy) {
      message.body = "";
      message.removedBy = "moderation";
      notify(
        db,
        memberId(link, message.sender),
        "Message retiré",
        "Un de vos messages a été retiré par la modération.",
        path(message.sender, link.id),
      );
    }
    notify(
      db,
      memberId(link, reporterSide),
      "Signalement traité",
      decision === "removed"
        ? "Le message que vous avez signalé a été retiré."
        : "Après examen, votre signalement a été classé sans suite.",
      path(reporterSide, link.id),
    );
    logAudit(db, decision === "removed" ? "message.remove" : "message.dismiss", "message_report", report.id);
    return reportDetail(db, report);
  });
}
