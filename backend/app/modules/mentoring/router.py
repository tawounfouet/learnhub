"""Routes de l'accompagnement (docs/API.md, section 6)."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Query, status
from pydantic import AwareDatetime

from app.core.db import DbSession
from app.core.rate_limit import limiter
from app.modules.identity.deps import CurrentAuth, InstructorAuth
from app.modules.mentoring import appointments, assignments, links, messages
from app.modules.mentoring.models import AssignmentStatus, MentoringSide
from app.modules.mentoring.schemas import (
    AcceptIn,
    AppointmentAnswerIn,
    AppointmentIn,
    AppointmentOut,
    AppointmentPage,
    AssignmentDetailOut,
    AssignmentIn,
    AssignmentPage,
    AssignmentPatch,
    AssignmentReviewIn,
    CheckIn,
    ConversationOut,
    MeetingUrlIn,
    MenteeIn,
    MenteeOut,
    MentorshipOut,
    MessageIn,
    MessageOut,
    MessagePage,
    ReadIn,
    ReportIn,
    SubmissionIn,
)
from app.modules.notifications.service import NotifierDep

router = APIRouter(tags=["Accompagnement"])

StatusFilter = Annotated[list[AssignmentStatus] | None, Query(alias="status")]
Since = Annotated[AwareDatetime | None, Query(alias="from")]
Cursor = Annotated[str | None, Query(max_length=200)]


# ---------- Tuteur ----------


@router.get("/instructor/mentees", response_model=list[MenteeOut])
async def list_mentees(auth: InstructorAuth, db: DbSession) -> list[MenteeOut]:
    return await links.list_mentees(db, auth.user)


@router.post("/instructor/mentees", response_model=MenteeOut, status_code=status.HTTP_201_CREATED)
async def propose_mentorship(
    body: MenteeIn, auth: InstructorAuth, db: DbSession, notifier: NotifierDep
) -> MenteeOut:
    """Propose un accompagnement à un apprenant inscrit à l'un des cours du formateur."""
    await limiter.hit(f"mentorship:{auth.user.id}", limit=20, window_s=3600)
    return await links.propose(db, auth.user, body, notifier)


@router.post("/instructor/mentees/{mentorship_id}/end", status_code=status.HTTP_204_NO_CONTENT)
async def end_mentorship_as_tutor(
    mentorship_id: uuid.UUID, auth: InstructorAuth, db: DbSession, notifier: NotifierDep
) -> None:
    await links.end_as_tutor(db, auth.user, mentorship_id, notifier)


@router.post(
    "/instructor/mentees/{mentorship_id}/assignments",
    response_model=AssignmentDetailOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_assignment(
    mentorship_id: uuid.UUID, body: AssignmentIn, auth: InstructorAuth, db: DbSession, notifier: NotifierDep
) -> AssignmentDetailOut:
    await limiter.hit(f"assignment:{auth.user.id}", limit=60, window_s=3600)
    return await assignments.create(db, auth.user, mentorship_id, body, notifier)


@router.get("/instructor/assignments", response_model=AssignmentPage)
async def list_given_assignments(
    auth: InstructorAuth,
    db: DbSession,
    statuses: StatusFilter = None,
    mentorship_id: Annotated[uuid.UUID | None, Query(alias="mentorshipId")] = None,
    cursor: Cursor = None,
) -> AssignmentPage:
    return await assignments.list_assignments(
        db, auth.user, "tutor", statuses=statuses, mentorship_id=mentorship_id, cursor=cursor
    )


@router.get("/instructor/assignments/{assignment_id}", response_model=AssignmentDetailOut)
async def get_given_assignment(
    assignment_id: uuid.UUID, auth: InstructorAuth, db: DbSession
) -> AssignmentDetailOut:
    return await assignments.get_assignment(db, auth.user, "tutor", assignment_id)


@router.patch("/instructor/assignments/{assignment_id}", response_model=AssignmentDetailOut)
async def update_assignment(
    assignment_id: uuid.UUID, body: AssignmentPatch, auth: InstructorAuth, db: DbSession
) -> AssignmentDetailOut:
    return await assignments.update(db, auth.user, assignment_id, body)


@router.delete("/instructor/assignments/{assignment_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_assignment(assignment_id: uuid.UUID, auth: InstructorAuth, db: DbSession) -> None:
    await assignments.remove(db, auth.user, assignment_id)


@router.post("/instructor/assignments/{assignment_id}/review", response_model=AssignmentDetailOut)
async def review_assignment(
    assignment_id: uuid.UUID,
    body: AssignmentReviewIn,
    auth: InstructorAuth,
    db: DbSession,
    notifier: NotifierDep,
) -> AssignmentDetailOut:
    return await assignments.review(db, auth.user, assignment_id, body, notifier)


@router.get("/instructor/appointments", response_model=AppointmentPage)
async def list_appointments_as_tutor(
    auth: InstructorAuth, db: DbSession, since: Since = None, cursor: Cursor = None
) -> AppointmentPage:
    """Rendez-vous dans l'ordre chronologique, à partir de `from`."""
    return await appointments.list_appointments(
        db, auth.user, MentoringSide.TUTOR, since=since, cursor=cursor
    )


@router.post(
    "/instructor/mentees/{mentorship_id}/appointments",
    response_model=AppointmentOut,
    status_code=status.HTTP_201_CREATED,
)
async def propose_appointment_as_tutor(
    mentorship_id: uuid.UUID, body: AppointmentIn, auth: InstructorAuth, db: DbSession, notifier: NotifierDep
) -> AppointmentOut:
    await limiter.hit(f"appointment:{auth.user.id}", limit=30, window_s=3600)
    return await appointments.propose(db, auth.user, MentoringSide.TUTOR, mentorship_id, body, notifier)


@router.post("/instructor/appointments/{appointment_id}/answer", response_model=AppointmentOut)
async def answer_appointment_as_tutor(
    appointment_id: uuid.UUID,
    body: AppointmentAnswerIn,
    auth: InstructorAuth,
    db: DbSession,
    notifier: NotifierDep,
) -> AppointmentOut:
    return await appointments.answer(
        db, auth.user, MentoringSide.TUTOR, appointment_id, body.accepted, notifier
    )


@router.post("/instructor/appointments/{appointment_id}/cancel", response_model=AppointmentOut)
async def cancel_appointment_as_tutor(
    appointment_id: uuid.UUID, auth: InstructorAuth, db: DbSession, notifier: NotifierDep
) -> AppointmentOut:
    return await appointments.cancel(db, auth.user, MentoringSide.TUTOR, appointment_id, notifier)


@router.put("/instructor/appointments/{appointment_id}/meeting-url", response_model=AppointmentOut)
async def set_meeting_url_as_tutor(
    appointment_id: uuid.UUID, body: MeetingUrlIn, auth: InstructorAuth, db: DbSession, notifier: NotifierDep
) -> AppointmentOut:
    await limiter.hit(f"appointment:{auth.user.id}", limit=30, window_s=3600)
    return await appointments.set_meeting_url(
        db, auth.user, MentoringSide.TUTOR, appointment_id, body.meeting_url, notifier
    )


@router.get("/instructor/conversations", response_model=list[ConversationOut])
async def list_conversations_as_tutor(auth: InstructorAuth, db: DbSession) -> list[ConversationOut]:
    return await messages.list_conversations(db, auth.user, MentoringSide.TUTOR)


@router.get("/instructor/conversations/{mentorship_id}/messages", response_model=MessagePage)
async def list_messages_as_tutor(
    mentorship_id: uuid.UUID, auth: InstructorAuth, db: DbSession, cursor: Cursor = None
) -> MessagePage:
    """Messages de la conversation, les plus récents d'abord."""
    return await messages.list_messages(db, auth.user, MentoringSide.TUTOR, mentorship_id, cursor)


@router.post(
    "/instructor/conversations/{mentorship_id}/messages",
    response_model=MessageOut,
    status_code=status.HTTP_201_CREATED,
)
async def send_message_as_tutor(
    mentorship_id: uuid.UUID, body: MessageIn, auth: InstructorAuth, db: DbSession, notifier: NotifierDep
) -> MessageOut:
    await limiter.hit(f"mentoring-message:{auth.user.id}", limit=120, window_s=3600)
    return await messages.send(db, auth.user, MentoringSide.TUTOR, mentorship_id, body.body, notifier)


@router.put("/instructor/conversations/{mentorship_id}/read", status_code=status.HTTP_204_NO_CONTENT)
async def mark_conversation_read_as_tutor(
    mentorship_id: uuid.UUID, body: ReadIn, auth: InstructorAuth, db: DbSession
) -> None:
    await messages.mark_read(db, auth.user, MentoringSide.TUTOR, mentorship_id, body.message_id)


@router.delete("/instructor/messages/{message_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_message_as_tutor(message_id: uuid.UUID, auth: InstructorAuth, db: DbSession) -> None:
    await messages.remove(db, auth.user, MentoringSide.TUTOR, message_id)


@router.post("/instructor/messages/{message_id}/report", status_code=status.HTTP_204_NO_CONTENT)
async def report_message_as_tutor(
    message_id: uuid.UUID, body: ReportIn, auth: InstructorAuth, db: DbSession, notifier: NotifierDep
) -> None:
    await limiter.hit(f"message-report:{auth.user.id}", limit=20, window_s=3600)
    await messages.report(db, auth.user, MentoringSide.TUTOR, message_id, body.reason, notifier)


# ---------- Élève ----------


@router.get("/me/mentorships", response_model=list[MentorshipOut])
async def list_mentorships(auth: CurrentAuth, db: DbSession) -> list[MentorshipOut]:
    return await links.list_mentorships(db, auth.user)


@router.post("/me/mentorships/{mentorship_id}/accept", response_model=MentorshipOut)
async def accept_mentorship(
    mentorship_id: uuid.UUID, body: AcceptIn, auth: CurrentAuth, db: DbSession, notifier: NotifierDep
) -> MentorshipOut:
    return await links.accept(db, auth.user, mentorship_id, body.adult_confirmed, notifier)


@router.post("/me/mentorships/{mentorship_id}/end", status_code=status.HTTP_204_NO_CONTENT)
async def end_mentorship_as_learner(
    mentorship_id: uuid.UUID, auth: CurrentAuth, db: DbSession, notifier: NotifierDep
) -> None:
    """Refuse une proposition ou met fin à l'accompagnement."""
    await links.end_as_learner(db, auth.user, mentorship_id, notifier)


@router.get("/me/assignments", response_model=AssignmentPage)
async def list_my_assignments(
    auth: CurrentAuth, db: DbSession, statuses: StatusFilter = None, cursor: Cursor = None
) -> AssignmentPage:
    return await assignments.list_assignments(db, auth.user, "learner", statuses=statuses, cursor=cursor)


@router.get("/me/assignments/{assignment_id}", response_model=AssignmentDetailOut)
async def get_my_assignment(
    assignment_id: uuid.UUID, auth: CurrentAuth, db: DbSession
) -> AssignmentDetailOut:
    return await assignments.get_assignment(db, auth.user, "learner", assignment_id)


@router.post(
    "/me/assignments/{assignment_id}/submissions",
    response_model=AssignmentDetailOut,
    status_code=status.HTTP_201_CREATED,
)
async def submit_assignment(
    assignment_id: uuid.UUID, body: SubmissionIn, auth: CurrentAuth, db: DbSession, notifier: NotifierDep
) -> AssignmentDetailOut:
    await limiter.hit(f"submission:{auth.user.id}", limit=30, window_s=3600)
    return await assignments.submit(db, auth.user, assignment_id, body, notifier)


@router.put("/me/assignments/{assignment_id}/completion", response_model=AssignmentDetailOut)
async def check_assignment(
    assignment_id: uuid.UUID, body: CheckIn, auth: CurrentAuth, db: DbSession
) -> AssignmentDetailOut:
    return await assignments.set_checked(db, auth.user, assignment_id, body.completed)


@router.get("/me/appointments", response_model=AppointmentPage)
async def list_appointments_as_learner(
    auth: CurrentAuth, db: DbSession, since: Since = None, cursor: Cursor = None
) -> AppointmentPage:
    """Rendez-vous dans l'ordre chronologique, à partir de `from`."""
    return await appointments.list_appointments(
        db, auth.user, MentoringSide.LEARNER, since=since, cursor=cursor
    )


@router.post(
    "/me/mentorships/{mentorship_id}/appointments",
    response_model=AppointmentOut,
    status_code=status.HTTP_201_CREATED,
)
async def propose_appointment_as_learner(
    mentorship_id: uuid.UUID, body: AppointmentIn, auth: CurrentAuth, db: DbSession, notifier: NotifierDep
) -> AppointmentOut:
    await limiter.hit(f"appointment:{auth.user.id}", limit=30, window_s=3600)
    return await appointments.propose(db, auth.user, MentoringSide.LEARNER, mentorship_id, body, notifier)


@router.post("/me/appointments/{appointment_id}/answer", response_model=AppointmentOut)
async def answer_appointment_as_learner(
    appointment_id: uuid.UUID,
    body: AppointmentAnswerIn,
    auth: CurrentAuth,
    db: DbSession,
    notifier: NotifierDep,
) -> AppointmentOut:
    return await appointments.answer(
        db, auth.user, MentoringSide.LEARNER, appointment_id, body.accepted, notifier
    )


@router.post("/me/appointments/{appointment_id}/cancel", response_model=AppointmentOut)
async def cancel_appointment_as_learner(
    appointment_id: uuid.UUID, auth: CurrentAuth, db: DbSession, notifier: NotifierDep
) -> AppointmentOut:
    return await appointments.cancel(db, auth.user, MentoringSide.LEARNER, appointment_id, notifier)


@router.put("/me/appointments/{appointment_id}/meeting-url", response_model=AppointmentOut)
async def set_meeting_url_as_learner(
    appointment_id: uuid.UUID, body: MeetingUrlIn, auth: CurrentAuth, db: DbSession, notifier: NotifierDep
) -> AppointmentOut:
    await limiter.hit(f"appointment:{auth.user.id}", limit=30, window_s=3600)
    return await appointments.set_meeting_url(
        db, auth.user, MentoringSide.LEARNER, appointment_id, body.meeting_url, notifier
    )


@router.get("/me/conversations", response_model=list[ConversationOut])
async def list_conversations_as_learner(auth: CurrentAuth, db: DbSession) -> list[ConversationOut]:
    return await messages.list_conversations(db, auth.user, MentoringSide.LEARNER)


@router.get("/me/conversations/{mentorship_id}/messages", response_model=MessagePage)
async def list_messages_as_learner(
    mentorship_id: uuid.UUID, auth: CurrentAuth, db: DbSession, cursor: Cursor = None
) -> MessagePage:
    """Messages de la conversation, les plus récents d'abord."""
    return await messages.list_messages(db, auth.user, MentoringSide.LEARNER, mentorship_id, cursor)


@router.post(
    "/me/conversations/{mentorship_id}/messages",
    response_model=MessageOut,
    status_code=status.HTTP_201_CREATED,
)
async def send_message_as_learner(
    mentorship_id: uuid.UUID, body: MessageIn, auth: CurrentAuth, db: DbSession, notifier: NotifierDep
) -> MessageOut:
    await limiter.hit(f"mentoring-message:{auth.user.id}", limit=120, window_s=3600)
    return await messages.send(db, auth.user, MentoringSide.LEARNER, mentorship_id, body.body, notifier)


@router.put("/me/conversations/{mentorship_id}/read", status_code=status.HTTP_204_NO_CONTENT)
async def mark_conversation_read_as_learner(
    mentorship_id: uuid.UUID, body: ReadIn, auth: CurrentAuth, db: DbSession
) -> None:
    await messages.mark_read(db, auth.user, MentoringSide.LEARNER, mentorship_id, body.message_id)


@router.delete("/me/messages/{message_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_message_as_learner(message_id: uuid.UUID, auth: CurrentAuth, db: DbSession) -> None:
    await messages.remove(db, auth.user, MentoringSide.LEARNER, message_id)


@router.post("/me/messages/{message_id}/report", status_code=status.HTTP_204_NO_CONTENT)
async def report_message_as_learner(
    message_id: uuid.UUID, body: ReportIn, auth: CurrentAuth, db: DbSession, notifier: NotifierDep
) -> None:
    await limiter.hit(f"message-report:{auth.user.id}", limit=20, window_s=3600)
    await messages.report(db, auth.user, MentoringSide.LEARNER, message_id, body.reason, notifier)
