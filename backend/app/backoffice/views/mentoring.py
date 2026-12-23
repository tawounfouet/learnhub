"""Accompagnement (8.8) : états et dates seulement. Les échanges entre un tuteur et son élève (objectif,
consignes, rendus, retours, objet et lien des rendez-vous) ne s'affichent jamais."""

from app.backoffice.views.base import ReadOnlyView, details_link, enum_filter, null_filter
from app.modules.mentoring.models import (
    Appointment,
    AppointmentStatus,
    Assignment,
    AssignmentKind,
    AssignmentStatus,
    AssignmentSubmission,
    MentoringSide,
    Mentorship,
    MentorshipMessage,
    MentorshipStatus,
    MessageRemoval,
    MessageReport,
    ReportStatus,
    SubmissionDecision,
)


class MentorshipAdmin(ReadOnlyView, model=Mentorship):
    name = "Accompagnement"
    name_plural = "Accompagnements"
    icon = "fa-solid fa-handshake"
    category = "Accompagnement"
    secret_columns = ("goal",)
    column_list = [
        Mentorship.tutor_id,
        Mentorship.learner_id,
        Mentorship.status,
        Mentorship.created_at,
        Mentorship.accepted_at,
        Mentorship.ended_at,
    ]
    column_labels = {
        Mentorship.tutor_id: "Tuteur",
        Mentorship.learner_id: "Élève",
        Mentorship.status: "Statut",
        Mentorship.created_at: "Proposé le",
        Mentorship.accepted_at: "Accepté le",
        Mentorship.ended_at: "Terminé le",
        Mentorship.ended_by: "Terminé par",
    }
    column_formatters = {
        Mentorship.tutor_id: details_link("user", "tutor_id"),
        Mentorship.learner_id: details_link("user", "learner_id"),
    }
    column_formatters_detail = {
        Mentorship.tutor_id: details_link("user", "tutor_id", full=True),
        Mentorship.learner_id: details_link("user", "learner_id", full=True),
        Mentorship.ended_by: details_link("user", "ended_by", full=True),
    }
    link_params = {"tutor_id": Mentorship.tutor_id, "learner_id": Mentorship.learner_id}
    column_sortable_list = [Mentorship.created_at]
    column_default_sort = (Mentorship.created_at, True)
    column_filters = [
        enum_filter(
            Mentorship.status,
            "Statut",
            {
                MentorshipStatus.PENDING: "Proposé",
                MentorshipStatus.ACTIVE: "Actif",
                MentorshipStatus.ENDED: "Terminé",
            },
        )
    ]


class AssignmentAdmin(ReadOnlyView, model=Assignment):
    name = "Devoir"
    name_plural = "Devoirs"
    icon = "fa-solid fa-list-check"
    category = "Accompagnement"
    secret_columns = ("title", "instructions")
    column_list = [
        Assignment.mentorship_id,
        Assignment.course_id,
        Assignment.kind,
        Assignment.status,
        Assignment.due_on,
        Assignment.created_at,
        Assignment.done_at,
    ]
    column_labels = {
        Assignment.mentorship_id: "Accompagnement",
        Assignment.course_id: "Cours",
        Assignment.lesson_id: "Leçon",
        Assignment.kind: "Type",
        Assignment.status: "Statut",
        Assignment.due_on: "Échéance",
        Assignment.created_at: "Créé le",
        Assignment.updated_at: "Modifié le",
        Assignment.done_at: "Terminé le",
    }
    column_formatters = {
        Assignment.mentorship_id: details_link("mentorship", "mentorship_id"),
        Assignment.course_id: details_link("course", "course_id"),
    }
    column_formatters_detail = {
        Assignment.mentorship_id: details_link("mentorship", "mentorship_id", full=True),
        Assignment.course_id: details_link("course", "course_id", full=True),
        Assignment.lesson_id: details_link("lesson", "lesson_id", full=True),
    }
    link_params = {"mentorship_id": Assignment.mentorship_id}
    column_sortable_list = [Assignment.created_at, Assignment.due_on]
    column_default_sort = (Assignment.created_at, True)
    column_filters = [
        enum_filter(
            Assignment.status,
            "Statut",
            {
                AssignmentStatus.TODO: "À faire",
                AssignmentStatus.SUBMITTED: "Rendu",
                AssignmentStatus.CHANGES_REQUESTED: "À reprendre",
                AssignmentStatus.DONE: "Terminé",
            },
        ),
        enum_filter(
            Assignment.kind, "Type", {AssignmentKind.WORK: "Travail", AssignmentKind.CHECK: "Case à cocher"}
        ),
    ]


class AssignmentSubmissionAdmin(ReadOnlyView, model=AssignmentSubmission):
    name = "Rendu"
    name_plural = "Rendus"
    icon = "fa-solid fa-file-lines"
    category = "Accompagnement"
    secret_columns = ("body", "link", "feedback")
    column_list = [
        AssignmentSubmission.assignment_id,
        AssignmentSubmission.created_at,
        AssignmentSubmission.decision,
        AssignmentSubmission.reviewed_at,
    ]
    column_labels = {
        AssignmentSubmission.assignment_id: "Devoir",
        AssignmentSubmission.created_at: "Rendu le",
        AssignmentSubmission.decision: "Décision",
        AssignmentSubmission.reviewed_at: "Corrigé le",
    }
    column_formatters = {AssignmentSubmission.assignment_id: details_link("assignment", "assignment_id")}
    column_formatters_detail = {
        AssignmentSubmission.assignment_id: details_link("assignment", "assignment_id", full=True)
    }
    link_params = {"assignment_id": AssignmentSubmission.assignment_id}
    column_sortable_list = [AssignmentSubmission.created_at]
    column_default_sort = (AssignmentSubmission.created_at, True)
    column_filters = [
        enum_filter(
            AssignmentSubmission.decision,
            "Décision",
            {
                SubmissionDecision.APPROVED: "Validé",
                SubmissionDecision.CHANGES_REQUESTED: "À reprendre",
            },
        ),
        null_filter(AssignmentSubmission.reviewed_at, "Corrigé", "Corrigé", "En attente"),
    ]


class AppointmentAdmin(ReadOnlyView, model=Appointment):
    name = "Rendez-vous"
    name_plural = "Rendez-vous"
    icon = "fa-solid fa-calendar-check"
    category = "Accompagnement"
    secret_columns = ("title", "meeting_url")
    column_list = [
        Appointment.mentorship_id,
        Appointment.proposed_by,
        Appointment.status,
        Appointment.starts_at,
        Appointment.duration_minutes,
        Appointment.created_at,
    ]
    column_labels = {
        Appointment.mentorship_id: "Accompagnement",
        Appointment.proposed_by: "Proposé par",
        Appointment.status: "Statut",
        Appointment.starts_at: "Début",
        Appointment.duration_minutes: "Durée (min)",
        Appointment.created_at: "Créé le",
        Appointment.updated_at: "Modifié le",
    }
    column_formatters = {Appointment.mentorship_id: details_link("mentorship", "mentorship_id")}
    column_formatters_detail = {
        Appointment.mentorship_id: details_link("mentorship", "mentorship_id", full=True)
    }
    link_params = {"mentorship_id": Appointment.mentorship_id}
    column_sortable_list = [Appointment.created_at, Appointment.starts_at]
    column_default_sort = (Appointment.created_at, True)
    column_filters = [
        enum_filter(
            Appointment.status,
            "Statut",
            {
                AppointmentStatus.PROPOSED: "Proposé",
                AppointmentStatus.CONFIRMED: "Confirmé",
                AppointmentStatus.DECLINED: "Décliné",
                AppointmentStatus.CANCELLED: "Annulé",
            },
        ),
        enum_filter(
            Appointment.proposed_by,
            "Proposé par",
            {MentoringSide.TUTOR: "Tuteur", MentoringSide.LEARNER: "Élève"},
        ),
    ]


class MentorshipMessageAdmin(ReadOnlyView, model=MentorshipMessage):
    name = "Message"
    name_plural = "Messages"
    icon = "fa-solid fa-comments"
    category = "Accompagnement"
    secret_columns = ("body",)
    column_list = [
        MentorshipMessage.mentorship_id,
        MentorshipMessage.sender,
        MentorshipMessage.created_at,
        MentorshipMessage.removed_by,
    ]
    column_labels = {
        MentorshipMessage.mentorship_id: "Accompagnement",
        MentorshipMessage.sender: "Écrit par",
        MentorshipMessage.created_at: "Envoyé le",
        MentorshipMessage.removed_by: "Retiré par",
    }
    column_formatters = {MentorshipMessage.mentorship_id: details_link("mentorship", "mentorship_id")}
    column_formatters_detail = {
        MentorshipMessage.mentorship_id: details_link("mentorship", "mentorship_id", full=True)
    }
    link_params = {"mentorship_id": MentorshipMessage.mentorship_id}
    column_sortable_list = [MentorshipMessage.created_at]
    column_default_sort = (MentorshipMessage.created_at, True)
    column_filters = [
        enum_filter(
            MentorshipMessage.sender,
            "Écrit par",
            {MentoringSide.TUTOR: "Tuteur", MentoringSide.LEARNER: "Élève"},
        ),
        enum_filter(
            MentorshipMessage.removed_by,
            "Retiré par",
            {MessageRemoval.AUTHOR: "Son auteur", MessageRemoval.MODERATION: "La modération"},
        ),
    ]


class MessageReportAdmin(ReadOnlyView, model=MessageReport):
    name = "Signalement"
    name_plural = "Signalements"
    icon = "fa-solid fa-flag"
    category = "Accompagnement"
    secret_columns = ("reason", "message_body")
    column_list = [
        MessageReport.message_id,
        MessageReport.status,
        MessageReport.created_at,
        MessageReport.resolved_at,
        MessageReport.resolved_by,
    ]
    column_labels = {
        MessageReport.message_id: "Message",
        MessageReport.status: "Statut",
        MessageReport.created_at: "Signalé le",
        MessageReport.resolved_at: "Traité le",
        MessageReport.resolved_by: "Traité par",
    }
    column_formatters = {
        MessageReport.message_id: details_link("mentorship-message", "message_id"),
        MessageReport.resolved_by: details_link("user", "resolved_by"),
    }
    column_formatters_detail = {
        MessageReport.message_id: details_link("mentorship-message", "message_id", full=True),
        MessageReport.resolved_by: details_link("user", "resolved_by", full=True),
    }
    column_sortable_list = [MessageReport.created_at]
    column_default_sort = (MessageReport.created_at, True)
    column_filters = [
        enum_filter(
            MessageReport.status,
            "Statut",
            {
                ReportStatus.OPEN: "À traiter",
                ReportStatus.REMOVED: "Message retiré",
                ReportStatus.DISMISSED: "Classé sans suite",
            },
        )
    ]
