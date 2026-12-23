import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import type { ConversationView, MessageView } from "@/data/api";
import { Conversation } from "./Conversation";

const markRead = vi.hoisted(() => vi.fn());
const thread = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock("@/hooks/queries", () => ({
  useMessages: () => ({ data: { pages: [{ items: thread.items }] }, isPending: false, isError: false }),
  useMarkConversationRead: () => ({ mutate: markRead }),
  useSendMentoringMessage: () => ({}),
  useDeleteMessage: () => ({}),
  useReportMessage: () => ({}),
}));

const person = (id: string) => ({ id, firstName: id, lastName: "", role: "learner" as const, bio: "" });
const conversation: ConversationView = {
  mentorshipId: "m1",
  tutor: person("t"),
  learner: person("l"),
  status: "active",
  unreadCount: 0,
};
const message = (id: string, sender: MessageView["sender"]): MessageView => ({
  id,
  sender,
  body: id,
  createdAt: "2026-12-23T10:00:00Z",
  reported: false,
});
const page = () => (
  <MemoryRouter>
    <Conversation conversation={{ ...conversation }} side="learner" backTo="/mentoring/messages" />
  </MemoryRouter>
);

beforeEach(() => markRead.mockReset());

it("marque comme lu un message reçu pendant la lecture, sans attendre le compteur", () => {
  thread.items = [message("a", "tutor")];
  const { rerender } = render(page());
  expect(markRead).toHaveBeenLastCalledWith({ mentorshipId: "m1", messageId: "a" });
  thread.items = [message("b", "learner"), ...thread.items];
  rerender(page());
  expect(markRead).toHaveBeenCalledTimes(1); // son propre message ne change rien
  thread.items = [message("c", "tutor"), ...thread.items];
  rerender(page());
  expect(markRead).toHaveBeenCalledTimes(2);
  expect(markRead).toHaveBeenLastCalledWith({ mentorshipId: "m1", messageId: "c" });
});
