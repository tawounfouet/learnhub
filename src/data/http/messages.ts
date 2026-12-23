import type {
  ConversationView,
  MessagePageView,
  MessageReportDetail,
  MessageReportView,
  MessageView,
  ReportState,
} from "@/data/api";
import type { MentoringSide } from "@/domain/types";
import { client, unwrap, type Schemas } from "./client";
import { toPublicUser } from "./mentoring";

// Messagerie avec l'API réelle (docs/API.md, section 6) : mêmes routes pour le tuteur
// (`/instructor/…`) et pour l'élève (`/me/…`). Signalements : section 5.

function toMessage(m: Schemas["MessageOut"]): MessageView {
  return {
    id: m.id,
    sender: m.sender,
    body: m.body,
    createdAt: m.createdAt,
    removedBy: m.removedBy ?? undefined,
    reported: m.reported,
  };
}

export async function listConversations(_userId: string, side: MentoringSide): Promise<ConversationView[]> {
  const rows: Schemas["ConversationOut"][] = await unwrap(
    side === "tutor"
      ? client.GET("/api/v1/instructor/conversations")
      : client.GET("/api/v1/me/conversations"),
  );
  return rows.map((c) => ({
    mentorshipId: c.mentorshipId,
    tutor: toPublicUser(c.tutor),
    learner: toPublicUser(c.learner),
    status: c.status,
    unreadCount: c.unreadCount,
    lastMessage: c.lastMessage ? toMessage(c.lastMessage) : undefined,
  }));
}

export async function listMessages(
  _userId: string,
  side: MentoringSide,
  mentorshipId: string,
  cursor?: string,
): Promise<MessagePageView> {
  const options = { params: { path: { mentorship_id: mentorshipId }, query: { cursor } } };
  const page: Schemas["MessagePage"] = await unwrap(
    side === "tutor"
      ? client.GET("/api/v1/instructor/conversations/{mentorship_id}/messages", options)
      : client.GET("/api/v1/me/conversations/{mentorship_id}/messages", options),
  );
  return { items: page.items.map(toMessage), nextCursor: page.nextCursor ?? undefined };
}

export async function sendMentoringMessage(
  _userId: string,
  side: MentoringSide,
  mentorshipId: string,
  body: string,
): Promise<MessageView> {
  const options = { params: { path: { mentorship_id: mentorshipId } }, body: { body } };
  return toMessage(
    await unwrap(
      side === "tutor"
        ? client.POST("/api/v1/instructor/conversations/{mentorship_id}/messages", options)
        : client.POST("/api/v1/me/conversations/{mentorship_id}/messages", options),
    ),
  );
}

export async function markConversationRead(
  _userId: string,
  side: MentoringSide,
  mentorshipId: string,
  messageId: string,
): Promise<void> {
  const options = { params: { path: { mentorship_id: mentorshipId } }, body: { messageId } };
  await unwrap(
    side === "tutor"
      ? client.PUT("/api/v1/instructor/conversations/{mentorship_id}/read", options)
      : client.PUT("/api/v1/me/conversations/{mentorship_id}/read", options),
  );
}

export async function deleteMessage(_userId: string, side: MentoringSide, messageId: string): Promise<void> {
  const options = { params: { path: { message_id: messageId } } };
  await unwrap(
    side === "tutor"
      ? client.DELETE("/api/v1/instructor/messages/{message_id}", options)
      : client.DELETE("/api/v1/me/messages/{message_id}", options),
  );
}

export async function reportMessage(
  _userId: string,
  side: MentoringSide,
  messageId: string,
  reason: string,
): Promise<void> {
  const options = { params: { path: { message_id: messageId } }, body: { reason } };
  await unwrap(
    side === "tutor"
      ? client.POST("/api/v1/instructor/messages/{message_id}/report", options)
      : client.POST("/api/v1/me/messages/{message_id}/report", options),
  );
}

// ---------- Administration ----------

function toReport(r: Schemas["MessageReportOut"]): MessageReportView {
  return {
    id: r.id,
    author: toPublicUser(r.author),
    reporter: toPublicUser(r.reporter),
    reason: r.reason,
    status: r.status,
    createdAt: r.createdAt,
    resolvedAt: r.resolvedAt ?? undefined,
  };
}

function toDetail(r: Schemas["MessageReportDetailOut"]): MessageReportDetail {
  return {
    ...toReport(r),
    messageBody: r.messageBody,
    messageSentAt: r.messageSentAt,
    messageRemovedBy: r.messageRemovedBy ?? undefined,
  };
}

export async function listMessageReports(state: ReportState): Promise<MessageReportView[]> {
  const rows: MessageReportView[] = [];
  let cursor: string | undefined;
  do {
    const page: Schemas["MessageReportPage"] = await unwrap(
      client.GET("/api/v1/admin/message-reports", { params: { query: { state, cursor } } }),
    );
    rows.push(...page.items.map(toReport));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return rows;
}

export async function openMessageReport(reportId: string): Promise<MessageReportDetail> {
  return toDetail(
    await unwrap(
      client.POST("/api/v1/admin/message-reports/{report_id}/open", {
        params: { path: { report_id: reportId } },
      }),
    ),
  );
}

export async function resolveMessageReport(
  reportId: string,
  decision: "removed" | "dismissed",
): Promise<MessageReportDetail> {
  return toDetail(
    await unwrap(
      client.POST("/api/v1/admin/message-reports/{report_id}/resolve", {
        params: { path: { report_id: reportId } },
        body: { decision },
      }),
    ),
  );
}
